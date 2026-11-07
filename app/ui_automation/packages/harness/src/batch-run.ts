import type { CsvRow } from "./csv-input.js";

export type BatchRowResult = { rowNumber: number; status: "passed" | "failed" | "blocked" | "skipped"; flowRunId?: string; reportPath?: string; error?: string };
export type BatchResult = { batchRunId: string; total: number; passed: number; failed: number; blocked: number; skipped: number; rows: BatchRowResult[]; startedAt: string; finishedAt: string };

export class BatchRunner {
  async run(options: { rows: CsvRow[]; execute: (row: CsvRow) => Promise<{ status: "passed" | "failed" | "blocked"; flowRunId: string; reportPath?: string }>; stopOnError?: boolean; batchRunId?: string }): Promise<BatchResult> {
    const startedAt = new Date().toISOString();
    const rows: BatchRowResult[] = [];
    let stopped = false;
    for (const row of options.rows) {
      if (stopped) { rows.push({ rowNumber: row.rowNumber, status: "skipped" }); continue; }
      try {
        const result = await options.execute(row);
        rows.push({ rowNumber: row.rowNumber, ...result });
        if (options.stopOnError === true && result.status !== "passed") stopped = true;
      } catch (error) {
        rows.push({ rowNumber: row.rowNumber, status: "failed", error: error instanceof Error ? error.message : String(error) });
        if (options.stopOnError === true) stopped = true;
      }
    }
    const count = (status: BatchRowResult["status"]) => rows.filter((row) => row.status === status).length;
    return { batchRunId: options.batchRunId ?? `batch-${crypto.randomUUID()}`, total: rows.length, passed: count("passed"), failed: count("failed"), blocked: count("blocked"), skipped: count("skipped"), rows, startedAt, finishedAt: new Date().toISOString() };
  }
}
