import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { StorageState } from "./driver-port.js";

/**
 * AuthStore — 登录态（storageState 快照）的本地持久化。
 *
 * 设计约定（生效范围限定）：
 * - 一个 profile = 一个「站点 × 账号」的登录态。key 与 case 名同规则（小写字母数字连字符），
 *   建议命名 `<环境>-<站点>@<账号标识>`（如 `test34-admin@13535333555`）。
 * - `origins` 是该登录态允许生效的 origin 白名单（含协议，如 `https://test34-admin.rrzuji.com`）；
 *   跨 origin 注入属于调用方使用错误，由 flow-executor 在注入前校验。
 * - 文件只落在 `<workspaceRoot>/.auth/` 内（已加入 .gitignore），不进报告与证据产物；
 *   cookie/token 值任何情况下不得渲染进人读产物。
 * - 并发保护是进程内串行（同一 MCP 进程是唯一写入方）；跨进程共享不在本地单用户交付范围。
 */

export interface AuthProfileMeta {
  /** profile key，同 case 命名规则。 */
  profile: string;
  /** 登录态允许生效的 origin 白名单（含协议）。 */
  origins: string[];
  /** 登录身份标识（如账号名），用于区分同站点多账号。 */
  account?: string;
  /** 捕获时间（ISO 8601）。 */
  capturedAt: string;
  /** 过期时间（ISO 8601）。过期不代表文件被删除，加载方按 fresh 处理。 */
  expiresAt: string;
  /** 捕获该登录态的 case 名（可审计来源）。 */
  capturedBy?: string;
}

export interface AuthProfileRecord extends AuthProfileMeta {
  state: StorageState;
}

export interface AuthStoreOptions {
  /** 覆盖默认目录名（默认 `.auth`），测试用。 */
  dirName?: string;
  /** 覆盖时钟，测试用。 */
  now?: () => Date;
}

const PROFILE_KEY_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** storageState 的最小结构校验：拒绝把任意 JSON 当作登录态落盘。 */
function assertStorageState(value: unknown): asserts value is StorageState {
  if (typeof value !== "object" || value === null) throw new Error("INVALID_AUTH_STATE: storageState must be an object");
  const state = value as Partial<StorageState>;
  if (!Array.isArray(state.cookies) || !Array.isArray(state.origins)) {
    throw new Error("INVALID_AUTH_STATE: storageState must contain cookies[] and origins[]");
  }
  for (const cookie of state.cookies) {
    if (typeof cookie !== "object" || cookie === null || typeof cookie.name !== "string" || typeof cookie.value !== "string" || typeof cookie.domain !== "string") {
      throw new Error("INVALID_AUTH_STATE: malformed cookie entry");
    }
  }
  for (const origin of state.origins) {
    if (typeof origin !== "object" || origin === null || typeof origin.origin !== "string" || !Array.isArray(origin.localStorage)) {
      throw new Error("INVALID_AUTH_STATE: malformed origin entry");
    }
  }
}

export class AuthStore {
  readonly authDir: string;
  private readonly now: () => Date;
  /** 进程内按 key 串行化写入/删除，避免并发覆盖。 */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(workspaceRoot: string, options: AuthStoreOptions = {}) {
    this.authDir = resolve(join(workspaceRoot, options.dirName ?? ".auth"));
    this.now = options.now ?? (() => new Date());
  }

  /** 校验 profile key；非法 key 直接拒绝，杜绝路径逃逸。 */
  private profilePath(profile: string): string {
    if (!PROFILE_KEY_PATTERN.test(profile)) throw new Error(`INVALID_AUTH_PROFILE: '${profile}' must match ${PROFILE_KEY_PATTERN}`);
    const target = resolve(join(this.authDir, `${profile}.json`));
    if (isAbsolute(target) === false || !target.startsWith(this.authDir)) throw new Error("INVALID_AUTH_PROFILE: path escapes auth directory");
    return target;
  }

  private async withLock<T>(profile: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(profile) ?? Promise.resolve();
    const run = previous.then(operation, operation);
    const settled = run.then(() => undefined, () => undefined);
    this.locks.set(profile, settled);
    try {
      return await run;
    } finally {
      // 仅当 map 中仍是本次的 settled 句柄时才清理，避免误删后续排队者的条目。
      if (this.locks.get(profile) === settled) this.locks.delete(profile);
    }
  }

  /** 写入（覆盖）一个 profile。返回元数据（不含 state）。 */
  async save(record: AuthProfileRecord): Promise<AuthProfileMeta> {
    assertStorageState(record.state);
    if (record.origins.length === 0) throw new Error("INVALID_AUTH_PROFILE: origins must not be empty");
    for (const origin of record.origins) {
      try {
        const parsed = new URL(origin);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("origin must be http(s)");
      } catch {
        throw new Error(`INVALID_AUTH_PROFILE: origin '${origin}' is not a valid http(s) origin`);
      }
    }
    const path = this.profilePath(record.profile);
    return this.withLock(record.profile, async () => {
      await mkdir(this.authDir, { recursive: true });
      const serialized = `${JSON.stringify(record, null, 2)}\n`;
      // 先写临时文件再原子替换，避免半截文件被后续加载误读。
      const tempPath = `${path}.tmp-${process.pid}-${Date.now()}`;
      await writeFile(tempPath, serialized, "utf8");
      // POSIX 上收紧权限；Windows 忽略失败（ACL 由文件系统管理）。
      await chmod(tempPath, 0o600).catch(() => undefined);
      await rename(tempPath, path);
      const { state: _state, ...meta } = record;
      return meta;
    });
  }

  /**
   * 读取 profile 完整记录。文件不存在返回 undefined。
   * 是否过期由调用方用 isExpired() 判断——报告需要区分「未命中」与「过期作废」。
   */
  async load(profile: string): Promise<AuthProfileRecord | undefined> {
    const path = this.profilePath(profile);
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
    const parsed = JSON.parse(raw) as AuthProfileRecord;
    assertStorageState(parsed.state);
    return parsed;
  }

  /** 是否已过有效期。 */
  isExpired(record: AuthProfileMeta, at: Date = this.now()): boolean {
    const expiresAt = Date.parse(record.expiresAt);
    return !Number.isFinite(expiresAt) || at.getTime() >= expiresAt;
  }

  /** 删除 profile。返回是否真的删除了一个已存在的文件。 */
  async invalidate(profile: string): Promise<boolean> {
    const path = this.profilePath(profile);
    return this.withLock(profile, async () => {
      try {
        await rm(path);
        return true;
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return false;
        throw error;
      }
    });
  }

  /** 列出所有 profile 的元数据（不含 state），附当前视角下的过期标记。 */
  async list(): Promise<Array<AuthProfileMeta & { expired: boolean }>> {
    let entries: string[];
    try {
      entries = await readdir(this.authDir);
    } catch {
      return [];
    }
    const result: Array<AuthProfileMeta & { expired: boolean }> = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json") || entry.endsWith(".tmp")) continue;
      const profile = entry.slice(0, -".json".length);
      if (!PROFILE_KEY_PATTERN.test(profile)) continue;
      const record = await this.load(profile).catch(() => undefined);
      if (record === undefined) continue;
      const { state: _state, ...meta } = record;
      result.push({ ...meta, expired: this.isExpired(meta) });
    }
    return result;
  }
}

/**
 * 判断某个 URL 的 origin 是否在登录态白名单内。
 * 白名单匹配的是精确 origin（协议 + 主机 + 端口），不做子域名放宽——
 * 登录态外溢到非声明站点属于作用域越界，宁可回退全量登录。
 */
export function originAllowed(record: Pick<AuthProfileMeta, "origins">, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const origin = parsed.origin;
  return record.origins.some((allowed) => {
    try {
      return new URL(allowed).origin === origin;
    } catch {
      return false;
    }
  });
}
