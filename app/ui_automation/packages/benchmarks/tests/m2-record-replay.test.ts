import { describe, expect, it } from "vitest";
import { runM2RecordReplayBenchmark } from "../src/tasks/m2-record-replay.js";

describe("M2 record and replay benchmark", () => {
  it("replays the optimized fixture script over 3 runs without secret leakage", async () => {
    const result = await runM2RecordReplayBenchmark({ port: 3011 });

    expect(result.runs).toBe(3);
    expect(result.successRate).toBeGreaterThanOrEqual(0.95);
    expect(result.script.source).toBe("manual-recording");
    expect(result.optimized.source).toBe("ai-optimized");
    expect(result.optimized.metadata.parentScriptId).toBe(result.script.id);
    expect(JSON.stringify(result.script)).not.toMatch(/demopass|password|token/iu);
    expect(JSON.stringify(result.optimized)).not.toMatch(/demopass|password|token/iu);
    expect(new Set(result.reports.map((report) => report.replay_session_id)).size).toBe(3);
    expect(result.reports.every((report) => report.replay_session_id !== result.recordingSessionId)).toBe(true);
    const actionKinds = result.reports.map((report) => report.report.steps.map((step) => step.action));
    expect(actionKinds[1]).toEqual(actionKinds[0]);
    expect(actionKinds[2]).toEqual(actionKinds[0]);
    expect(actionKinds[0]).toEqual(expect.arrayContaining(["key_sequence", "scroll", "wait_page", "switch_page", "close_page", "click"]));
    const stableSteps = (report: typeof result.reports[number]) => report.report.steps.map(({ stepId, action, ok, semanticContext }) => ({ stepId, action, ok, semanticContext }));
    expect(stableSteps(result.reports[1]!)).toEqual(stableSteps(result.reports[0]!));
    expect(stableSteps(result.reports[2]!)).toEqual(stableSteps(result.reports[0]!));
    expect(result.reports.every((report) => report.report.steps.at(-2)?.stepId === "opt-assert-scroll" && report.report.steps.at(-1)?.stepId === "opt-assert-frame")).toBe(true);
    const securityScan = JSON.stringify({ script: result.script, optimized: result.optimized, reports: result.reports, traces: result.traces });
    expect(securityScan).not.toMatch(/password|token|snapshotId|frameHandle|pageId|page-\d+/iu);
    const evidenceScan = JSON.stringify({ reports: result.reports, traces: result.traces });
    expect(evidenceScan).not.toMatch(/"(?:ref|locator|selector|frameHandle|pageId)"\s*:/iu);
    for (const [run, report] of result.reports.entries()) {
      const trace = result.traces[run] as Array<Record<string, unknown>>;
      expect(trace.map((step) => step.semanticContext)).toEqual(report.report.steps.map((step) => step.semanticContext));
    }
  }, 120_000);
});
