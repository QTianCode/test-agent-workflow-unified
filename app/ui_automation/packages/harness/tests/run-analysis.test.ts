import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildExplorationRecord,
  buildRunAnalysis,
  classifyFailure,
  describeLocator,
  readRunHistory,
  renderAnalysisMarkdown,
  summarizeAction,
  type FlowReport,
  type RequestSummary,
} from "../src/index.js";

function summary(overrides: Partial<RequestSummary> = {}): RequestSummary {
  return {
    schemaVersion: "request-summary.v2",
    requestRunId: "20260828-1200-agent-aaaaaa",
    caseName: "demo-case",
    kind: "agent-workflow",
    status: "passed",
    startedAt: "2026-08-28T12:00:00.000Z",
    finishedAt: "2026-08-28T12:00:10.000Z",
    durationMs: 10_000,
    attemptCount: 1,
    attempts: [{ attempt: 1, flowRunId: "flow-1", status: "passed" }],
    ...overrides,
  };
}

function report(overrides: Partial<FlowReport> = {}): FlowReport {
  return {
    schemaVersion: "flow-report.v2",
    flowRunId: "flow-1",
    caseName: "demo-case",
    scriptVersion: "v001",
    status: "passed",
    platform: "web",
    driver: { kind: "playwright", browser: "chromium" },
    artifacts: { files: [] },
    startedAt: "2026-08-28T12:00:00.000Z",
    finishedAt: "2026-08-28T12:00:10.000Z",
    durationMs: 10_000,
    inputs: {},
    steps: [],
    assertions: [],
    outputs: {},
    ...overrides,
  } as FlowReport;
}

describe("failure attribution", () => {
  it("groups error codes by who has to fix them", () => {
    expect(classifyFailure("NOT_FOUND")).toBe("locator");
    expect(classifyFailure("AMBIGUOUS_LOCATOR")).toBe("locator");
    expect(classifyFailure("FRAME_CONTENT_UNAVAILABLE")).toBe("locator");
    expect(classifyFailure("ASSERTION_FAILED")).toBe("assertion");
    expect(classifyFailure("TIMEOUT")).toBe("site");
    expect(classifyFailure("DRIVER_CRASH")).toBe("harness");
    expect(classifyFailure("CANCELLED")).toBe("cancelled");
  });

  it("does not guess at unregistered or missing codes", () => {
    expect(classifyFailure("SOMETHING_NEW")).toBe("unknown");
    expect(classifyFailure(undefined)).toBe("unknown");
  });
});

describe("action summaries", () => {
  it("renders each locator kind as readable text", () => {
    expect(describeLocator({ kind: "role", role: "button", name: "查询" })).toEqual({ locatorKind: "role", target: "role=button name=查询" });
    expect(describeLocator({ kind: "css", selector: "#id" })).toEqual({ locatorKind: "css", target: "css=#id" });
    expect(describeLocator({ kind: "coord", x: 10, y: 20 })).toEqual({ locatorKind: "coord", target: "coord=(10, 20)" });
    expect(describeLocator({ kind: "frame", selector: "#f", locator: { kind: "text", text: "OK" } }))
      .toEqual({ locatorKind: "frame", target: "frame=#f → text=OK" });
  });

  it("keeps navigate URLs and omits a default side effect", () => {
    expect(summarizeAction({ kind: "navigate", url: "http://localhost/a" })).toEqual({ kind: "navigate", target: "http://localhost/a" });
    expect(summarizeAction({ kind: "click", target: { kind: "css", selector: "#x" } }, "none")).toEqual({ kind: "click", locatorKind: "css", target: "css=#x" });
    expect(summarizeAction({ kind: "click", target: { kind: "css", selector: "#x" } }, "write")).toMatchObject({ sideEffect: "write" });
  });

  it("tolerates a missing target rather than throwing", () => {
    expect(summarizeAction({ kind: "press_key", key: "Enter" })).toEqual({ kind: "press_key" });
    expect(describeLocator(undefined)).toEqual({});
  });
});

describe("run history ordering", () => {
  it("orders by startedAt, not by directory name", async () => {
    // 同一分钟内的 runId 只差随机 hash,字典序与时间序无关。
    const root = await mkdtemp(join(tmpdir(), "history-"));
    const caseDir = join(root, "demo-case");
    const write = async (runId: string, startedAt: string) => {
      // v2 起 summary 落 evidence/ 下。
      await mkdir(join(caseDir, runId, "evidence"), { recursive: true });
      await writeFile(join(caseDir, runId, "evidence", "summary.json"), JSON.stringify(summary({ requestRunId: runId, startedAt })));
    };
    // zzz 字典序最大但时间最早,aaa 字典序最小但时间最晚。
    await write("20260828-1200-agent-zzzzzz", "2026-08-28T12:00:01.000Z");
    await write("20260828-1200-agent-mmmmmm", "2026-08-28T12:00:02.000Z");
    await write("20260828-1200-agent-aaaaaa", "2026-08-28T12:00:03.000Z");

    const history = await readRunHistory({ reportsRoot: root, caseName: "demo-case", currentRunId: "current", before: "2026-08-28T12:00:04.000Z" });
    expect(history.map((item) => item.runId)).toEqual([
      "20260828-1200-agent-aaaaaa",
      "20260828-1200-agent-mmmmmm",
      "20260828-1200-agent-zzzzzz",
    ]);
  });

  it("falls back to the legacy execution/summary.json for archived history", async () => {
    // 存量旧目录的 summary 在 execution/ 下,readRunHistory 应回落读取,
    // 保证旧历史仍参与稳定性统计。
    const root = await mkdtemp(join(tmpdir(), "history-legacy-"));
    const caseDir = join(root, "demo-case");
    const write = async (runId: string, startedAt: string) => {
      await mkdir(join(caseDir, runId, "execution"), { recursive: true });
      await writeFile(join(caseDir, runId, "execution", "summary.json"), JSON.stringify(summary({ requestRunId: runId, startedAt })));
    };
    await write("older", "2026-08-28T11:00:00.000Z");

    const history = await readRunHistory({ reportsRoot: root, caseName: "demo-case", currentRunId: "current" });
    expect(history.map((item) => item.runId)).toEqual(["older"]);
  });

  it("excludes the current run and anything started at or after the cutoff", async () => {
    const root = await mkdtemp(join(tmpdir(), "history-cutoff-"));
    const caseDir = join(root, "demo-case");
    const write = async (runId: string, startedAt: string) => {
      await mkdir(join(caseDir, runId, "evidence"), { recursive: true });
      await writeFile(join(caseDir, runId, "evidence", "summary.json"), JSON.stringify(summary({ requestRunId: runId, startedAt })));
    };
    await write("older", "2026-08-28T11:00:00.000Z");
    await write("current", "2026-08-28T12:00:00.000Z");
    await write("newer", "2026-08-28T13:00:00.000Z");

    const history = await readRunHistory({ reportsRoot: root, caseName: "demo-case", currentRunId: "current", before: "2026-08-28T12:00:00.000Z" });
    expect(history.map((item) => item.runId)).toEqual(["older"]);
  });

  it("returns empty rather than throwing when the case has no archive", async () => {
    const root = await mkdtemp(join(tmpdir(), "history-empty-"));
    await expect(readRunHistory({ reportsRoot: root, caseName: "missing", currentRunId: "x" })).resolves.toEqual([]);
  });
});

describe("run analysis", () => {
  it("marks a first run and reports no comparison", () => {
    const analysis = buildRunAnalysis({ summary: summary(), report: report(), history: [] });
    expect(analysis.comparison.verdict).toBe("first-run");
    expect(analysis.comparison.previousRunId).toBeUndefined();
    expect(analysis.attribution).toBeUndefined();
  });

  it("detects a regression against the previous passing run", () => {
    const history = [{ runId: "prev", summary: summary({ requestRunId: "prev", status: "passed", durationMs: 5_000 }) }];
    const failing = summary({ status: "failed", durationMs: 10_000 });
    const failingReport = report({
      status: "failed",
      steps: [{ id: "s1", title: "点击查询", annotation: "a", status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "no element" } }],
      failureSummary: { stepIndex: 1, stepId: "s1", title: "点击查询", code: "NOT_FOUND", message: "no element", attemptCount: 1, diagnosticRefs: [], attribution: "locator" },
    });
    const analysis = buildRunAnalysis({ summary: failing, report: failingReport, history });
    expect(analysis.comparison).toMatchObject({ verdict: "regression", previousRunId: "prev" });
    expect(analysis.attribution).toBe("locator");
    expect(analysis.failedStep).toMatchObject({ index: 1, code: "NOT_FOUND" });
    // 5s -> 10s 是 +100%
    expect(analysis.comparison.durationDeltaPercent).toBe(100);
  });

  it("detects a fix and counts the current run in stability", () => {
    const history = [{ runId: "prev", summary: summary({ requestRunId: "prev", status: "failed" }) }];
    const analysis = buildRunAnalysis({ summary: summary(), report: report(), history });
    expect(analysis.comparison.verdict).toBe("fixed");
    expect(analysis.stability).toMatchObject({ sampleSize: 2, passed: 1, passRate: 0.5 });
  });

  it("does not blame retries for a run that never passed", () => {
    const failing = summary({ status: "failed" });
    const withRetry = report({
      status: "failed",
      steps: [{ id: "s1", title: "t", annotation: "a", status: "failed", evidence: [], attempts: [{ attempt: 1, code: "TIMEOUT", message: "m", outcome: "retried", reason: "backoff" }] }],
    });
    const markdown = renderAnalysisMarkdown(buildRunAnalysis({ summary: failing, report: withRetry, history: [] }));
    expect(markdown).not.toContain("依赖重试才能通过");
  });

  it("flags a passing case that only succeeds after retrying", () => {
    const retried = report({
      steps: [{ id: "s1", title: "t", annotation: "a", status: "passed", evidence: [], attempts: [{ attempt: 1, code: "STALE_REF", message: "m", outcome: "retried", reason: "backoff" }] }],
    });
    const markdown = renderAnalysisMarkdown(buildRunAnalysis({ summary: summary(), report: retried, history: [] }));
    expect(markdown).toContain("依赖重试才能通过");
  });

  it("records the environment fingerprint used to explain drift", () => {
    const analysis = buildRunAnalysis({ summary: summary(), report: report(), history: [], nodeVersion: "v24.0.0" });
    expect(analysis.environment).toMatchObject({ browser: "chromium", nodeVersion: "v24.0.0", scriptVersion: "v001" });
  });
});

describe("exploration record", () => {
  it("captures which locator struggled and whether retrying saved it", () => {
    const withStruggle = report({
      steps: [
        { id: "ok", title: "顺利的一步", annotation: "a", status: "passed", evidence: [], durationMs: 100 },
        {
          id: "flaky",
          title: "反复失败的一步",
          annotation: "a",
          status: "passed",
          evidence: [],
          durationMs: 900,
          action: { kind: "click", locatorKind: "css", target: "css=#submit" },
          attempts: [{ attempt: 1, code: "NOT_FOUND", message: "m", outcome: "retried", reason: "backoff" }],
        },
      ],
    });
    const record = buildExplorationRecord({ summary: summary(), report: withStruggle })!;
    expect(record.struggles).toHaveLength(1);
    expect(record.struggles[0]).toMatchObject({ stepId: "flaky", target: "css=#submit", attemptCount: 2, recovered: true });
    // 耗时最长的排在前面,作为优化入口。
    expect(record.slowestSteps[0]).toMatchObject({ stepId: "flaky", durationMs: 900 });
  });

  it("reports no struggles for a clean run", () => {
    const record = buildExplorationRecord({ summary: summary(), report: report({ steps: [{ id: "a", title: "t", annotation: "a", status: "passed", evidence: [] }] }) })!;
    expect(record.struggles).toEqual([]);
  });

  it("returns undefined without a flow report", () => {
    expect(buildExplorationRecord({ summary: summary(), report: undefined })).toBeUndefined();
  });
});

describe("archived analysis artifacts", () => {
  it("writes analysis and exploration into evidence with the request-root reports", async () => {
    const { RequestArchiveStore } = await import("../src/request-archive.js");
    const reportsRoot = await mkdtemp(join(tmpdir(), "analysis-archive-"));
    const store = new RequestArchiveStore(reportsRoot, { requestIdFactory: () => "20260828-1200-agent-aaaaaa" });
    const request = await store.begin({ caseName: "demo-case", kind: "agent-workflow" });
    await request.beginAttempt({ flowRunId: "flow-1", scriptVersion: "v001" });
    await request.recordAttempt({
      flowRunId: "flow-1",
      status: "failed",
      errorCode: "NOT_FOUND",
      report: report({
        status: "failed",
        steps: [{ id: "s1", title: "点击", annotation: "a", status: "failed", evidence: [], durationMs: 50, attempts: [{ attempt: 1, code: "NOT_FOUND", message: "m", outcome: "abandoned", reason: "no-retry" }] }],
        failureSummary: { stepIndex: 1, stepId: "s1", title: "点击", code: "NOT_FOUND", message: "m", attemptCount: 2, diagnosticRefs: [], attribution: "locator" },
      }),
    });
    await request.finish("failed");

    const analysis = JSON.parse(await readFile(join(request.root, "evidence", "analysis.json"), "utf8"));
    expect(analysis).toMatchObject({ schemaVersion: "run-analysis.v1", attribution: "locator" });
    const exploration = JSON.parse(await readFile(join(request.root, "evidence", "struggles.json"), "utf8"));
    expect(exploration.struggles[0]).toMatchObject({ stepId: "s1" });
    // 人读报告要能直接看到判定与归因,不必打开 evidence/analysis.json。
    const markdown = await readFile(join(request.root, "report", "summary.md"), "utf8");
    expect(markdown).toContain("定位失效");
  });
});
