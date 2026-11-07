import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

/**
 * 判定一个 reports 子目录是否「已完整、可安全删除」。
 *
 * 旧判据是存在 `*_batch-report.json`（legacy 扁平镜像的产物）。镜像移除后该文件
 * 不再生成,若继续沿用,清理会静默地不再删除任何目录。现以 manifest.json 的
 * status 为准：仍是 started 说明运行未结束,不能删。
 */
async function isComplete(path: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(await readFile(join(path, "manifest.json"), "utf8")) as { status?: string };
    return manifest.status !== undefined && manifest.status !== "started";
  } catch {
    // 无 manifest 时回退到 legacy 标记,让历史目录仍可被清理。
    const files = await readdir(path).catch(() => [] as string[]);
    return files.some((file) => file.endsWith("_batch-report.json"));
  }
}

export class ArtifactCleaner {
  readonly root: string;
  readonly activeBatchRunIds: () => Iterable<string>;
  readonly protectedRoots: Set<string>;
  readonly remove: (path: string) => Promise<void>;
  constructor(root: string, options?: { activeBatchRunIds?: () => Iterable<string>; protectedRoots?: string[]; remove?: (path: string) => Promise<void> }) { this.root = resolve(root); this.activeBatchRunIds = options?.activeBatchRunIds ?? (() => []); this.protectedRoots = new Set((options?.protectedRoots ?? []).map((path) => resolve(path))); this.remove = options?.remove ?? (async (path) => rm(path, { recursive: true, force: true })); }
  async clean(before: Date): Promise<{ removed: string[]; skipped: string[] }> {
    const removed: string[] = []; const skipped: string[] = [];
    const active = new Set(this.activeBatchRunIds());
    let names: string[];
    try { names = await readdir(this.root); }
    catch (error) { if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return { removed, skipped }; throw error; }
    for (const name of names) {
      const path = join(this.root, name); if (active.has(name) || this.protectedRoots.has(resolve(path)) || !(await stat(path)).isDirectory()) { skipped.push(name); continue; }
      if (!(await isComplete(path)) || (await stat(path)).mtime >= before) { skipped.push(name); continue; }
      await this.remove(path); removed.push(name);
    }
    return { removed, skipped };
  }
}
