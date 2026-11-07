import { lstat, mkdir, rename, unlink, writeFile, readdir, readFile, stat, copyFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import {
  RunArchiveSchemaVersion,
  type RunArchiveArtifact,
  type RunArchiveManifest,
  type RunArchiveKind,
} from "./run-archive-schema.js";

/**
 * 新目录结构（v2）下的分类：
 * - `report`：人读报告（report/summary.md|html、report/detail.md|html）
 * - `evidence`：机读产物与证据（evidence/summary.json、evidence/attempt-NNN/...）
 * - `case` / `request`：case-authoring 与请求元信息
 */
const CATEGORIES = ["report", "evidence", "case", "request"] as const;
type RunArchiveCategory = (typeof CATEGORIES)[number];

/** 旧结构（v1）下存在、v2 已不写入的分类。仅用于审计存量目录时的兼容校验。 */
const LEGACY_CATEGORIES = ["exploration", "analysis", "execution"] as const;

export interface RunArchiveBeginInput { caseName: string; kind: RunArchiveKind; [key: string]: unknown }
export interface RunArchiveStoreOptions {
  runIdFactory?: () => string;
  now?: () => Date;
  scriptVersion?: string;
}
export interface WriteArtifactResult extends RunArchiveArtifact {}
export interface RunArchiveEvidenceMetadata { stepId: string; source: string; category: string; redacted: boolean }

const TRANSIENT_RENAME_ERRORS = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Windows file scanners can briefly hold the destination manifest while an
 * atomic replacement is in progress. Retry only those transient filesystem
 * errors; all other failures are surfaced immediately.
 */
export async function renameWithRetry(
  from: string,
  to: string,
  renameOperation: (from: string, to: string) => Promise<void> = rename,
  maxAttempts = 5,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await renameOperation(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (!TRANSIENT_RENAME_ERRORS.has(code ?? "") || attempt >= maxAttempts) throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.min(10 * 2 ** (attempt - 1), 100)));
    }
  }
}

function containsSecret(value: unknown, path = ""): string | undefined {
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (/(?:secret|password|token|authorization|cookie|api[_-]?key)/i.test(key)) return path ? `${path}.${key}` : key;
      const found = containsSecret(child, path ? `${path}.${key}` : key);
      if (found) return found;
    }
  }
  return undefined;
}

function containsSensitiveText(value: Uint8Array | string): boolean {
  const text = typeof value === "string" ? value : Buffer.from(value).toString("utf8");
  if (text.includes("***REDACTED***")) return false;
  return /["']?\s*[^\s"']*(?:secret|password|token|authorization|cookie|api[_-]?key)[^\s"']*\s*["']?\s*[:=]/i.test(text) || /bearer\s+[a-z0-9._~+/=-]+/i.test(text);
}

function safeSegment(value: string, label: string): string {
  if (!value || isAbsolute(value) || /^[a-z]:/i.test(value) || /^(?:\\\\|\/\/)/.test(value) || /[\u0000:*?"<>|]/.test(value) || value.endsWith(".") || value.endsWith(" ") || value === "." || value === ".." || value.includes("/") || value.includes("\\") || value.includes("..")) {
    throw new Error(`${label} must be a safe relative path segment`);
  }
  return value;
}

function safeRelativePath(root: string, category: string, artifactPath: string): string {
  if (!CATEGORIES.includes(category as RunArchiveCategory) || !artifactPath || isAbsolute(artifactPath) || /^[a-z]:[\\/]/i.test(artifactPath) || /^(?:\\\\|\/\/)/.test(artifactPath) || artifactPath.includes("\u0000") || /(^|[\\/])[^\\/]+:[^\\/]*(?:$|[\\/])/.test(artifactPath)) throw new Error("artifact path is unsafe");
  if (artifactPath.split(/[\\/]+/).some((segment) => segment === "..")) throw new Error("artifact path is unsafe");
  const target = resolve(root, category, artifactPath);
  const rel = relative(root, target);
  if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw new Error("artifact path is outside run root");
  return rel.split(sep).join("/");
}

/**
 * 归档根目录下的人读/机读入口。这类文件不属于任何 category,但仍需登记进
 * manifest,因此只放行白名单内的单段文件名,不接受任何路径分隔符,
 * 避免绕过 safeRelativePath 的目录约束。
 *
 * v2 结构下根目录不再写入这类产物：manifest.json 由 begin() 直写,
 * 报告走 `report/` 分类,机读文件与证据走 `evidence/` 分类。
 * 保留旧白名单仅用于 checkArchive 审计存量目录时的兼容校验。
 */
const LEGACY_ROOT_ARTIFACTS = new Set(["report.md", "report.html", "report.json"]);

/**
 * 校验 manifest 里 `category: "root"` 条目的路径。仅存量旧目录会包含
 * `category: "root"` 条目；旧结构下 attempt 子视图写入的根产物带
 * `attempts/<id>/` 前缀（如 `attempts/attempt-001/report.json`）,
 * 因此除裸文件名外还需放行「已校验前缀 + 白名单文件名」这一种形式。
 */
function isValidRootArtifactPath(artifactPath: string): boolean {
  const segments = artifactPath.split("/");
  const fileName = segments.pop();
  if (fileName === undefined || !LEGACY_ROOT_ARTIFACTS.has(fileName)) return false;
  try { for (const segment of segments) safeSegment(segment, "scope prefix"); } catch { return false; }
  return true;
}

async function rejectSymlinkComponents(root: string, target: string): Promise<void> {
  let current = resolve(root);
  const rest = relative(current, target).split(/[\\/]+/).filter(Boolean);
  for (const component of rest) {
    current = resolve(current, component);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error("artifact path follows a symlink outside run root");
    } catch (error) {
      if (error instanceof Error && error.message === "reportsRoot cannot be a symlink") throw error;
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    }
  }
}

export class RunArchive {
  private writeChain: Promise<void> = Promise.resolve();
  constructor(
    readonly root: string,
    protected readonly manifest: RunArchiveManifest,
    /**
     * 相对请求根的 scope 前缀（如 `evidence/attempt-001`）。请求根自身为 ""。
     * 证据/报告等产物以它为基准拼「相对请求根」路径,保证 report.json 内
     * 记录的路径与磁盘一致,渲染报告时无需再拼接 attempt 目录。
     */
    readonly scopePrefix: string = "",
  ) {}

  /**
   * manifest.json 所在目录。scope 出来的 attempt 视图共用请求根的 manifest,
   * 因此不等于 `root`;读取产物时必须用它,不能假定 manifest 在 `root` 下。
   */
  get manifestRoot(): string { return this.root; }

  /** @internal 供 ScopedRunArchive 复用同一份 manifest,使 attempt 产物登记进请求根 manifest。 */
  get manifestRef(): RunArchiveManifest { return this.manifest; }

  /**
   * 回填脚本版本。请求归档在 begin 时还不知道会用哪个脚本版本（那要等
   * attempt 开始才确定）,否则 manifest 会永久停留在 "unknown"。
   */
  async recordScriptVersion(scriptVersion: string): Promise<void> {
    if (this.manifest.scriptVersion === scriptVersion) return;
    const operation = this.writeChain.then(async () => {
      const nextManifest = { ...this.manifest, scriptVersion };
      const manifestPath = resolve(this.manifestRoot, "manifest.json");
      const manifestTemp = `${manifestPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        await writeFile(manifestTemp, JSON.stringify(nextManifest, null, 2) + "\n", "utf8");
        await renameWithRetry(manifestTemp, manifestPath);
      } finally { await unlink(manifestTemp).catch(() => undefined); }
      Object.assign(this.manifest, nextManifest);
    });
    this.writeChain = operation.catch(() => undefined);
    await operation;
  }

  /**
   * 以 `prefix` 为根的子视图。写入仍经由本归档的 manifest 与写队列,
   * 因此 attempt 不再需要自己的 manifest.json,也不会跳过 secret 扫描。
   */
  scope(prefix: string): RunArchive {
    for (const segment of prefix.split("/")) safeSegment(segment, "scope prefix");
    return new ScopedRunArchive(resolve(this.root, prefix), this, prefix);
  }

  async writeEvidence(relativePath: string, data: Uint8Array | string, metadata: RunArchiveEvidenceMetadata): Promise<WriteArtifactResult> {
    return this.writeArtifact("evidence", relativePath, data, metadata as unknown as Record<string, unknown>);
  }

  async replaceArtifact(category: RunArchiveCategory, relativePath: string, data: Uint8Array | string, metadata?: Record<string, unknown>): Promise<WriteArtifactResult> {
    return this.replaceAt(category, safeRelativePath(this.root, category, relativePath), data, metadata);
  }

  /** @internal 已校验路径的替换入口,供 ScopedRunArchive 复用同一 manifest 与写队列。 */
  async replaceAt(category: string, path: string, data: Uint8Array | string, metadata?: Record<string, unknown>): Promise<WriteArtifactResult> {
    const target = resolve(this.root, path);
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    const secretPath = containsSecret(metadata);
    if (secretPath) throw new Error(`secret field is not allowed: ${secretPath}`);
    if (containsSensitiveText(data)) throw new Error("sensitive artifact content is not allowed");
    const artifact: WriteArtifactResult = { category, path, size: bytes.byteLength, ...(metadata === undefined ? {} : { metadata }) };
    const operation = this.writeChain.then(async () => {
      await rejectSymlinkComponents(this.root, target);
      await mkdir(dirname(target), { recursive: true });
      await rejectSymlinkComponents(this.root, target);
      try {
        if ((await lstat(target)).isSymbolicLink()) throw new Error("artifact path follows a symlink outside run root");
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      }
      const artifactTemp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        await writeFile(artifactTemp, bytes, { flag: "wx" });
        await rename(artifactTemp, target);
      } finally {
        await unlink(artifactTemp).catch(() => undefined);
      }
      const nextManifest = { ...this.manifest, artifacts: [...this.manifest.artifacts.filter((item) => !(item.category === category && item.path === path)), artifact] };
      const manifestPath = resolve(this.root, "manifest.json");
      const manifestTemp = `${manifestPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        await writeFile(manifestTemp, JSON.stringify(nextManifest, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
        await renameWithRetry(manifestTemp, manifestPath);
      } finally {
        await unlink(manifestTemp).catch(() => undefined);
      }
      this.manifest.artifacts = nextManifest.artifacts;
    });
    this.writeChain = operation.catch(() => undefined);
    await operation;
    return artifact;
  }

  async finish(status: "passed" | "failed" | "cancelled"): Promise<void> {
    const operation = this.writeChain.then(async () => {
      const nextManifest = { ...this.manifest, status, endedAt: new Date().toISOString() };
      const manifestPath = resolve(this.root, "manifest.json");
      const manifestTemp = `${manifestPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        await writeFile(manifestTemp, JSON.stringify(nextManifest, null, 2) + "\n", "utf8");
        await renameWithRetry(manifestTemp, manifestPath);
      } finally { await unlink(manifestTemp).catch(() => undefined); }
      Object.assign(this.manifest, nextManifest);
    });
    this.writeChain = operation.catch(() => undefined);
    await operation;
  }

  async writeArtifact(category: RunArchiveCategory, relativePath: string, data: Uint8Array | string, metadata?: Record<string, unknown>): Promise<WriteArtifactResult> {
    return this.writeAt(category, safeRelativePath(this.root, category, relativePath), data, metadata);
  }

  /** @internal 已校验路径的写入入口,供 ScopedRunArchive 复用同一 manifest 与写队列。 */
  async writeAt(category: string, path: string, data: Uint8Array | string, metadata?: Record<string, unknown>): Promise<WriteArtifactResult> {
    const secretPath = containsSecret(metadata);
    if (secretPath) throw new Error(`secret field is not allowed: ${secretPath}`);
    if (containsSensitiveText(data)) throw new Error("sensitive artifact content is not allowed");
    const target = resolve(this.root, path);
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    const artifact: WriteArtifactResult = { category, path, size: bytes.byteLength, ...(metadata === undefined ? {} : { metadata }) };
    const operation = this.writeChain.then(async () => {
      if (this.manifest.artifacts.some((existing) => existing.category === category && existing.path === path)) {
        throw new Error("duplicate artifact path already exists");
      }
      await rejectSymlinkComponents(this.root, target);
      await mkdir(dirname(target), { recursive: true });
      await rejectSymlinkComponents(this.root, target);
      try {
        if ((await lstat(target)).isSymbolicLink() || (await lstat(target)).isFile()) throw new Error("duplicate artifact path already exists");
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      }
      const artifactTemp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        await writeFile(artifactTemp, bytes, { flag: "wx" });
        await renameWithRetry(artifactTemp, target);
      } finally {
        await unlink(artifactTemp).catch(() => undefined);
      }
      const nextManifest = { ...this.manifest, artifacts: [...this.manifest.artifacts, artifact] };
      const manifestPath = resolve(this.root, "manifest.json");
      const manifestTemp = `${manifestPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        await writeFile(manifestTemp, JSON.stringify(nextManifest, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
        await renameWithRetry(manifestTemp, manifestPath);
      } finally {
        await unlink(manifestTemp).catch(() => undefined);
      }
      this.manifest.artifacts.push(artifact);
    });
    this.writeChain = operation.catch(() => undefined);
    await operation;
    return artifact;
  }
}

/**
 * 校验相对 root 的产物路径并确认结果仍在 root 之内。
 * 与 safeRelativePath 不同,这里不把 category 拼进路径：attempt 子视图
 * 的根本身就在 `evidence/attempt-NNN/` 下,证据按类型直接分目录
 * （screenshots/、snapshots/…）,不再重复 evidence 中间层。
 */
function safeScopePath(root: string, artifactPath: string): string {
  if (!artifactPath || isAbsolute(artifactPath) || /^[a-z]:[\\/]/i.test(artifactPath) || /^(?:\\\\|\/\/)/.test(artifactPath) || artifactPath.includes("\u0000") || /(^|[\\/])[^\\/]+:[^\\/]*(?:$|[\\/])/.test(artifactPath)) throw new Error("artifact path is unsafe");
  if (artifactPath.split(/[\\/]+/).some((segment) => segment === "..")) throw new Error("artifact path is unsafe");
  const target = resolve(root, artifactPath);
  const rel = relative(root, target);
  if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw new Error("artifact path is outside run root");
  return rel.split(sep).join("/");
}

/**
 * 请求归档下的一次 attempt。所有写入委派给父归档,路径带 `evidence/attempt-NNN/`
 * 前缀,因此整个请求只有一份 manifest.json,且 attempt 产物同样经过 secret 扫描。
 */
class ScopedRunArchive extends RunArchive {
  constructor(root: string, private readonly parent: RunArchive, private readonly prefix: string) {
    super(root, parent.manifestRef, prefix);
  }

  /** manifest 归请求根所有,attempt 目录下没有 manifest.json。 */
  override get manifestRoot(): string { return this.parent.manifestRoot; }

  private scoped(_category: string, relativePath: string): string {
    const local = safeScopePath(this.root, relativePath);
    return `${this.prefix}/${local}`;
  }

  override async writeArtifact(category: RunArchiveCategory, relativePath: string, data: Uint8Array | string, metadata?: Record<string, unknown>): Promise<WriteArtifactResult> {
    return this.parent.writeAt(category, this.scoped(category, relativePath), data, metadata);
  }

  override async replaceArtifact(category: RunArchiveCategory, relativePath: string, data: Uint8Array | string, metadata?: Record<string, unknown>): Promise<WriteArtifactResult> {
    return this.parent.replaceAt(category, this.scoped(category, relativePath), data, metadata);
  }

  /** manifest 归请求根所有,写入必须走父归档的写队列,否则与根 manifest 写入竞争。 */
  override async recordScriptVersion(scriptVersion: string): Promise<void> {
    return this.parent.recordScriptVersion(scriptVersion);
  }

  /** attempt 没有独立 manifest,状态由请求级 summary 记录,此处为无操作。 */
  override async finish(): Promise<void> {}
}

export class RunArchiveStore {
  readonly reportsRoot: string;
  constructor(reportsRoot: string, private readonly options: RunArchiveStoreOptions = {}) { this.reportsRoot = resolve(reportsRoot); }

  async begin(input: RunArchiveBeginInput): Promise<RunArchive> {
    const secretPath = containsSecret(input);
    if (secretPath) throw new Error(`secret field is not allowed: ${secretPath}`);
    const caseName = safeSegment(input.caseName, "caseName");
    const now = (this.options.now ?? (() => new Date()))();
    const runIdValue = this.options.runIdFactory?.() ?? `${now.toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}`;
    const runId = safeSegment(runIdValue, "runId");
    const root = resolve(this.reportsRoot, caseName, runId);
    try {
      if ((await lstat(this.reportsRoot)).isSymbolicLink()) throw new Error("reportsRoot cannot be a symlink");
    } catch (error) {
      if (error instanceof Error && error.message === "reportsRoot cannot be a symlink") throw error;
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    }
    const casePath = resolve(this.reportsRoot, caseName);
    try {
      if ((await lstat(casePath)).isSymbolicLink()) throw new Error("case directory cannot be a symlink");
    } catch (error) {
      if (error instanceof Error && error.message === "case directory cannot be a symlink") throw error;
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    }
    const manifest: RunArchiveManifest = {
      schemaVersion: RunArchiveSchemaVersion,
      runId,
      kind: input.kind,
      caseName,
      scriptVersion: this.options.scriptVersion ?? "unknown",
      status: "started",
      startedAt: now.toISOString(),
      artifacts: [],
      secretScan: { status: "clean" },
    };
    await mkdir(this.reportsRoot, { recursive: true });
    await mkdir(casePath, { recursive: true });
    try {
      await mkdir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw new Error(`run archive already exists: ${caseName}/${runId}`);
      throw error;
    }
    // 分类目录惰性创建：writeArtifact / replaceArtifact 会按需 mkdir 父目录,
    // 预建 6 个目录会在单次执行下留下 4 个恒空目录。
    await writeFile(resolve(root, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
    return new RunArchive(root, manifest);
  }

  /** Read-only audit of the reports root. Legacy loose files are reported, never changed. */
  async checkArchive(): Promise<{ root: string; looseFiles: string[]; invalidPaths: string[]; missingManifest: string[]; secretFindings: string[] }> {
    const looseFiles: string[] = [], invalidPaths: string[] = [], missingManifest: string[] = [], secretFindings: string[] = [];
    const walk = async (dir: string, rel = ""): Promise<void> => {
      let entries: any[];
      try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return; throw error; }
      for (const entry of entries) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        const child = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          if (!rel && entry.name === "legacy") continue;
          const nested = await readdir(child, { withFileTypes: true }).catch(() => [] as any);
          if (rel === "" && nested.some((item: any) => item.isFile())) looseFiles.push(...nested.filter((item: any) => item.isFile()).map((item: any) => `${childRel}/${item.name}`));
          await walk(child, childRel);
        } else if (!rel || !childRel.includes("/")) {
          if (childRel !== "README.md") {
            looseFiles.push(childRel);
            try { if (containsSensitiveText(await readFile(child))) secretFindings.push(childRel); } catch { /* ignore */ }
          }
        }
      }
    };
    await walk(this.reportsRoot);
    const cases = await readdir(this.reportsRoot, { withFileTypes: true }).catch(() => [] as any);
    for (const entry of cases) {
      if (!entry.isDirectory() || entry.name === "legacy") continue;
      const caseDir = resolve(this.reportsRoot, entry.name);
      const runs = await readdir(caseDir, { withFileTypes: true }).catch(() => [] as any);
      for (const run of runs) if (run.isDirectory()) {
        const root = resolve(caseDir, run.name);
        try { await stat(resolve(root, "manifest.json")); } catch { missingManifest.push(`${entry.name}/${run.name}`); }
        try {
          const manifest = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8")) as RunArchiveManifest;
          for (const artifact of manifest.artifacts ?? []) {
            try {
              // 新结构与存量旧目录混存：root/旧 category 条目按宽松路径校验,
              // 新 category 条目走完整安全校验。
              if (artifact.category === "root") { if (!isValidRootArtifactPath(artifact.path)) throw new Error("invalid root artifact path"); }
              else if (CATEGORIES.includes(artifact.category as RunArchiveCategory)) { safeRelativePath(root, artifact.category, artifact.path); }
              else if (LEGACY_CATEGORIES.includes(artifact.category as (typeof LEGACY_CATEGORIES)[number])) {
                const target = resolve(root, artifact.category, artifact.path);
                const rel = relative(root, target);
                if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw new Error("invalid legacy artifact path");
              } else throw new Error("unknown category");
            } catch { invalidPaths.push(`${entry.name}/${run.name}/${artifact.path}`); }
          }
        } catch { /* missing or invalid manifest covered above */ }
        const scan = async (dir: string, prefix: string): Promise<void> => {
          const children = await readdir(dir, { withFileTypes: true }).catch(() => [] as any[]);
          for (const child of children) {
            const childPath = resolve(dir, child.name);
            const childPrefix = `${prefix}/${child.name}`;
            if (child.isDirectory()) await scan(childPath, childPrefix);
            else if (child.isFile()) {
              try { if (containsSensitiveText(await readFile(childPath))) secretFindings.push(childPrefix); } catch { /* ignore unreadable */ }
            }
          }
        };
        await scan(root, `${entry.name}/${run.name}`);
      }
    }
    return { root: this.reportsRoot, looseFiles: [...new Set(looseFiles)].sort(), invalidPaths, missingManifest: [...new Set(missingManifest)].sort(), secretFindings: [...new Set(secretFindings)].sort() };
  }

  async migrateLegacy(options: { migrationRunId?: string; dryRun?: boolean } = {} ): Promise<{ migrationRunId: string; dryRun: boolean; files: Array<{ source: string; hash: string; suggestedCase: string; destination?: string }> }> {
    const audit = await this.checkArchive();
    const migrationRunId = options.migrationRunId ?? `migration-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    safeSegment(migrationRunId, "migrationRunId");
    const dryRun = options.dryRun !== false;
    const files = await Promise.all(audit.looseFiles.map(async (source) => {
      const sourcePath = resolve(this.reportsRoot, source);
      try { if ((await lstat(sourcePath)).isSymbolicLink()) throw new Error("legacy source is a symlink"); } catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error; }
      const bytes = await readFile(resolve(this.reportsRoot, source)).catch(() => Buffer.alloc(0));
      const suggestedCase = source.split(/[\\/]/)[0] ?? "legacy";
      const destination = `legacy/${migrationRunId}/${source.replace(/[\\/]/g, "_")}`;
      if (!dryRun) {
        const target = resolve(this.reportsRoot, destination);
        await rejectSymlinkComponents(this.reportsRoot, target);
        try { await mkdir(dirname(target), { recursive: true }); } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
        }
        await rejectSymlinkComponents(this.reportsRoot, target);
        try { await lstat(target); } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === "ENOENT") await copyFile(resolve(this.reportsRoot, source), target);
          else throw error;
        }
      }
      return { source, hash: createHash("sha256").update(bytes).digest("hex"), suggestedCase, destination };
    }));
    if (!dryRun) {
      const manifestRoot = resolve(this.reportsRoot, "legacy", migrationRunId);
      await rejectSymlinkComponents(this.reportsRoot, manifestRoot);
      await mkdir(manifestRoot, { recursive: true });
      await rejectSymlinkComponents(this.reportsRoot, manifestRoot);
      const manifest = {
        schemaVersion: "legacy-migration.v1",
        migrationRunId,
        createdAt: new Date().toISOString(),
        sourceRoot: this.reportsRoot,
        dryRun: false,
        files,
      };
      const manifestPath = resolve(manifestRoot, "manifest.json");
      try { await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", { encoding: "utf8", flag: "wx" }); }
      catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error; }
    }
    return { migrationRunId, dryRun, files };
  }
}
