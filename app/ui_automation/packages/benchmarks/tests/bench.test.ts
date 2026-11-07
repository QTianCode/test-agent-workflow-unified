import { describe, it, expect } from "vitest";
import { runBenchmarks } from "../src/runner.js";

/**
 * 基准回归测试 — 设计文档 §13
 * 7 个 M1 任务用 scripted agent 跑通（真实 Chromium + fixtures）。
 */

describe("M1.1 benchmarks (scripted)", () => {
  it("all 10 tasks pass in CI mode", async () => {
    const report = await runBenchmarks({ runs: 1 });
    expect(report.aggregates).toHaveLength(10);
    expect(report.allPassed).toBe(true);

    for (const a of report.aggregates) {
      expect(a.successRate).toBe(1);
      expect(a.traceCompleteness).toBe(1);
    }
  }, 120_000);

  it("tasks 4, 8, and 10 pass 3 local fixture runs", async () => {
    const report = await runBenchmarks({
      runs: 3,
      taskIds: ["04-popup-login", "08-error-recovery-stale-ref", "10-cross-page-switch"],
    });
    expect(report.aggregates.map((a) => a.taskId)).toEqual([
      "04-popup-login",
      "08-error-recovery-stale-ref",
      "10-cross-page-switch",
    ]);
    expect(report.allPassed).toBe(true);
    for (const aggregate of report.aggregates) expect(aggregate.successRate).toBe(1);
  }, 120_000);
});
