import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { BatchResult } from "./batch-run.js";
import type { FlowReport } from "./flow-report.js";
import type { RunArchive } from "./run-archive.js";

export type BatchReport = BatchResult & { schemaVersion: "batch-report.v2"; source: { kind: "csv"; path: string; rows: number[] }; warnings?: string[] };
export function toBatchReport(result: BatchResult, source: BatchReport["source"]): BatchReport { return { schemaVersion: "batch-report.v2", ...result, source }; }
export function renderBatchReport(report: BatchReport): string { return [`# Batch ${report.batchRunId}`, ``, `- Status: ${report.passed}/${report.total} passed`, `- Failed: ${report.failed}`, `- Blocked: ${report.blocked}`, `- Skipped: ${report.skipped}`].join("\n"); }

/** batch 行产物的归档内路径。统一前缀,与 attempt 证据对称落在 evidence/ 下。 */
function rowArtifactPath(rowNumber: number, fileName: string): string {
  return `evidence/row-${String(rowNumber).padStart(3, "0")}/${fileName}`;
}

export class BatchReportStore {
  readonly root: string;
  /** Archives are keyed by batchRunId so concurrent batches cannot overwrite one another. */
  private readonly archives = new Map<string, RunArchive>();
  private readonly completedArchives = new Map<string, RunArchive>();
  private legacyDefaultArchive: RunArchive | undefined;
  constructor(root: string, archive?: RunArchive) { this.root = resolve(root); this.legacyDefaultArchive = archive; }
  attachArchive(batchRunId: string, archive: RunArchive): void { this.archives.set(batchRunId, archive); }
  /** @deprecated Use attachArchive(batchRunId, archive); retained for compatibility with older callers. */
  attachLegacyArchive(archive: RunArchive): void { this.legacyDefaultArchive = archive; }
  detachArchive(batchRunId: string): void {
    const archive = this.archives.get(batchRunId);
    if (archive !== undefined) this.completedArchives.set(batchRunId, archive);
    this.archives.delete(batchRunId);
  }
  private archiveFor(batchRunId: string): RunArchive | undefined { return this.archives.get(batchRunId) ?? this.completedArchives.get(batchRunId) ?? this.legacyDefaultArchive; }
  async write(report: BatchReport): Promise<{ jsonPath: string; markdownPath: string }> {
    const safeId = report.batchRunId.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const directory = join(this.root, safeId);
    const archive = this.archiveFor(report.batchRunId);
    if (archive !== undefined) {
      await archive.replaceArtifact("evidence", "batch-report.json", JSON.stringify(report, null, 2) + "\n", { source: "batch-report", batchRunId: report.batchRunId });
      await archive.replaceArtifact("evidence", "batch-report.md", renderBatchReport(report) + "\n", { source: "batch-report", batchRunId: report.batchRunId });
      // 行产物统一到 evidence/row-NNN/,不再有 execution/batch/flows 与 execution/flows 双前缀。
      for (const row of report.rows) {
        await archive.replaceArtifact("evidence", rowArtifactPath(row.rowNumber, "row-report.json"), JSON.stringify(row, null, 2) + "\n", { source: "batch-report", batchRunId: report.batchRunId, rowNumber: row.rowNumber });
      }
      return { jsonPath: join(archive.root, "evidence", "batch-report.json"), markdownPath: join(archive.root, "evidence", "batch-report.md") };
    }
    const jsonPath = join(directory, `${safeId}_batch-report.json`);
    const markdownPath = join(directory, `${safeId}_batch-report.md`);
    await mkdir(directory, { recursive: true });
    for (const row of report.rows) {
      const rowDirectory = join(directory, "flows", `row-${String(row.rowNumber).padStart(3, "0")}`);
      await mkdir(rowDirectory, { recursive: true });
      await writeFile(join(rowDirectory, "row-report.json"), JSON.stringify(row, null, 2) + "\n", "utf8");
    }
    await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    await writeFile(markdownPath, renderBatchReport(report) + "\n", "utf8");
    return { jsonPath, markdownPath };
  }
  async writeInputArtifact(batchRunId: string, csvText: string): Promise<string> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(batchRunId)) throw new Error("INVALID_BATCH_RUN_ID");
    const path = join(this.root, batchRunId, "input.csv");
    const archive = this.archiveFor(batchRunId);
    if (archive === undefined) { await mkdir(join(this.root, batchRunId), { recursive: true }); await writeFile(path, csvText, "utf8"); return path; }
    await archive.replaceArtifact("request", "batch-input.csv", csvText, { source: "batch-input", batchRunId });
    return join(archive.root, "request", "batch-input.csv");
  }
  async writeRowFlowReport(batchRunId: string, rowNumber: number, report: FlowReport): Promise<string> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(batchRunId)) throw new Error("INVALID_BATCH_RUN_ID");
    const archive = this.archiveFor(batchRunId);
    const relativePath = rowArtifactPath(rowNumber, "report.json");
    if (archive === undefined) {
      const legacyPath = join("flows", `row-${String(rowNumber).padStart(3, "0")}`, "report.json");
      await mkdir(join(this.root, batchRunId, "flows", `row-${String(rowNumber).padStart(3, "0")}`), { recursive: true });
      await writeFile(join(this.root, batchRunId, legacyPath), JSON.stringify(report, null, 2) + "\n", "utf8");
      return legacyPath.replaceAll("\\", "/");
    }
    await archive.replaceArtifact("evidence", relativePath, JSON.stringify(report, null, 2) + "\n", { source: "flow-report", batchRunId, rowNumber });
    return relativePath;
  }
  async read(batchRunId: string): Promise<BatchReport> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(batchRunId)) throw new Error("INVALID_BATCH_RUN_ID");
    const path = join(this.root, batchRunId, `${batchRunId}_batch-report.json`);
    try { return JSON.parse(await readFile(path, "utf8")) as BatchReport; } catch (error) {
      const archive = this.archiveFor(batchRunId);
      if (archive === undefined) throw error;
      try {
        return JSON.parse(await readFile(join(archive.root, "evidence", "batch-report.json"), "utf8")) as BatchReport;
      } catch (fallbackError) {
        if ((fallbackError as NodeJS.ErrnoException)?.code !== "ENOENT") throw fallbackError;
        // 存量旧目录回落 execution/batch-report.json。
        return JSON.parse(await readFile(join(archive.root, "execution", "batch-report.json"), "utf8")) as BatchReport;
      }
    }
  }
}
