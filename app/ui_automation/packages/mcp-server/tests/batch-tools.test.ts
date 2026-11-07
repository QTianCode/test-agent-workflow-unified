import { describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { handleGetBatchReport, handleStartBatch, type HandlerContext } from "../src/handlers.js";

describe("MCP batch adapter", () => {
  it("returns the same report model and forwards batch safety options", async () => {
    const report = { schemaVersion: "batch-report.v2", batchRunId: "batch-1", total: 3, passed: 2, failed: 1, blocked: 0, skipped: 0 };
    const harness = {
      listCases: vi.fn(), validateCase: vi.fn(), createCase: vi.fn(), runFlow: vi.fn(), getFlowReport: vi.fn(),
      runBatch: vi.fn().mockResolvedValue(report), getBatchReport: vi.fn().mockResolvedValue(report),
    };
    const context = { harness, workspaceRoot: process.cwd() } as unknown as HandlerContext;

    await expect(handleStartBatch(context, { case_name: "csv-login", source: "example", csv_text: "name\na", csv_path: "data/users.csv", row_numbers: [2, 4], stop_on_error: true, reject_secrets_in_csv: true, copy_input_artifact: true })).resolves.toEqual({ ok: true, data: report });
    await expect(handleGetBatchReport(context, { batch_run_id: "batch-1" })).resolves.toEqual({ ok: true, data: report });
    expect(harness.runBatch).toHaveBeenCalledWith({ caseName: "csv-login", source: "example", csvText: "name\na", csvPath: resolve(process.cwd(), "data", "users.csv"), rowNumbers: [2, 4], stopOnError: true, rejectSecretsInCsv: true, copyInputArtifact: true });
  });

  it("rejects csv_path outside workspace data and controlled temp roots", async () => {
    const harness = { runBatch: vi.fn() };
    const context = { harness, workspaceRoot: process.cwd() } as unknown as HandlerContext;
    await expect(handleStartBatch(context, { case_name: "csv-login", csv_text: "name\na", csv_path: "../secret.csv" })).resolves.toMatchObject({ ok: false, error: { code: "UNAUTHORIZED" } });
    expect(harness.runBatch).not.toHaveBeenCalled();
  });
});
