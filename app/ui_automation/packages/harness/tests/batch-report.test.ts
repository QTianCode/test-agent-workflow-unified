import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BatchReportStore, toBatchReport, type BatchResult } from "../src/index.js";
import { RunArchiveStore } from "../src/index.js";

describe("BatchReportStore", () => {
  it("writes JSON and Markdown reports under a stable batch directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "batch-report-"));
    const result: BatchResult = { batchRunId: "login-v001-2026-08-20_01-02-03", total: 1, passed: 1, failed: 0, blocked: 0, skipped: 0, rows: [{ rowNumber: 2, status: "passed", flowRunId: "row-002", reportPath: "flows/row-002/report.json" }], startedAt: "2026-08-20T01:02:03.000Z", finishedAt: "2026-08-20T01:02:04.000Z" };
    const report = toBatchReport(result, { kind: "csv", path: "users.csv", rows: [2] });
    const store = new BatchReportStore(root);
    const paths = await store.write(report);
    expect(paths.jsonPath).toContain("login-v001-2026-08-20_01-02-03_batch-report.json");
    await expect(readFile(paths.markdownPath, "utf8")).resolves.toContain("# Batch");
    await expect(store.read(report.batchRunId)).resolves.toMatchObject({ schemaVersion: "batch-report.v2", source: { path: "users.csv" } });
    await expect(stat(join(root, report.batchRunId, "flows", "row-002"))).resolves.toMatchObject({});
  });

  it("can mirror batch artifacts into a run archive", async () => {
    const root = await mkdtemp(join(tmpdir(), "batch-archive-"));
    const result: BatchResult = { batchRunId: "batch-1", total: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, rows: [], startedAt: "2026-08-20T01:02:03.000Z", finishedAt: "2026-08-20T01:02:04.000Z" };
    const report = toBatchReport(result, { kind: "csv", path: "users.csv", rows: [] });
    const archive = await new RunArchiveStore(join(root, "reports"), { runIdFactory: () => "batch-1" }).begin({ caseName: "demo", kind: "batch" });
    await new BatchReportStore(join(root, "legacy"), archive).write(report);
    await expect(readFile(join(archive.root, "evidence", "batch-report.json"), "utf8")).resolves.toContain("batch-report.v2");
    await archive.finish("passed");
  });

  it("keeps concurrent batch archives isolated by batchRunId", async () => {
    const root = await mkdtemp(join(tmpdir(), "batch-concurrent-"));
    const reports = (id: string) => toBatchReport({ batchRunId: id, total: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, rows: [], startedAt: "2026-08-20T01:02:03.000Z", finishedAt: "2026-08-20T01:02:04.000Z" }, { kind: "csv", path: `${id}.csv`, rows: [] });
    const store = new BatchReportStore(join(root, "legacy"));
    const a = await new RunArchiveStore(join(root, "reports"), { runIdFactory: () => "a" }).begin({ caseName: "demo", kind: "batch" });
    const b = await new RunArchiveStore(join(root, "reports"), { runIdFactory: () => "b" }).begin({ caseName: "demo", kind: "batch" });
    store.attachArchive("a", a); store.attachArchive("b", b);
    await Promise.all([store.write(reports("a")), store.write(reports("b"))]);
    await expect(readFile(join(a.root, "evidence", "batch-report.json"), "utf8")).resolves.toContain('"batchRunId": "a"');
    await expect(readFile(join(b.root, "evidence", "batch-report.json"), "utf8")).resolves.toContain('"batchRunId": "b"');
    await a.finish("passed"); await b.finish("passed");
  });

  it("reads the canonical archive after detaching the active batch", async () => {
    const root = await mkdtemp(join(tmpdir(), "batch-detach-"));
    const store = new BatchReportStore(join(root, "legacy"));
    const archive = await new RunArchiveStore(join(root, "reports"), { runIdFactory: () => "batch-detach" }).begin({ caseName: "demo", kind: "batch" });
    const report = toBatchReport({ batchRunId: "batch-detach", total: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, rows: [], startedAt: "2026-08-20T01:02:03.000Z", finishedAt: "2026-08-20T01:02:04.000Z" }, { kind: "csv", path: "inline.csv", rows: [] });
    store.attachArchive("batch-detach", archive);
    await store.write(report);
    store.detachArchive("batch-detach");
    await expect(store.read("batch-detach")).resolves.toMatchObject({ batchRunId: "batch-detach" });
  });
});
