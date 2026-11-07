import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RequestArchiveStore, buildRequestRunId } from "../src/index.js";

async function makeRoot() {
  return mkdtemp(join(tmpdir(), "ui-auto-agent-request-archive-"));
}

describe("RequestArchiveStore", () => {
  it("groups multiple attempts and writes one request summary", async () => {
    const reportsRoot = await makeRoot();
    const store = new RequestArchiveStore(reportsRoot, {
      requestIdFactory: () => "request-001",
      now: () => new Date("2026-08-24T05:00:00.000Z"),
    });

    const request = await store.begin({ caseName: "checkout", kind: "agent-workflow" });
    const first = await request.beginAttempt({ flowRunId: "flow-failed", scriptVersion: "v001" });
    await first.archive.writeArtifact("evidence", "report.json", JSON.stringify({ status: "failed" }));
    await request.recordAttempt({ flowRunId: "flow-failed", status: "failed", failedStepId: "login", errorCode: "TIMEOUT" });
    const second = await request.beginAttempt({ flowRunId: "flow-passed", scriptVersion: "v002" });
    await second.archive.writeArtifact("evidence", "report.json", JSON.stringify({ status: "passed" }));
    await request.recordAttempt({ flowRunId: "flow-passed", status: "passed", outputs: { order: "order-1" } });
    await request.finish("passed");

    expect(await stat(join(request.root, "evidence", "attempt-001"))).toBeTruthy();
    expect(await stat(join(request.root, "evidence", "attempt-002"))).toBeTruthy();
    const summary = JSON.parse(await readFile(join(request.root, "evidence", "summary.json"), "utf8"));
    expect(summary).toMatchObject({ requestRunId: "request-001", status: "passed", attemptCount: 2, finalFlowRunId: "flow-passed" });
    expect(summary.attempts).toEqual([
      expect.objectContaining({ attempt: 1, flowRunId: "flow-failed", errorCode: "TIMEOUT" }),
      expect.objectContaining({ attempt: 2, flowRunId: "flow-passed", status: "passed" }),
    ]);
    expect(await readFile(join(request.root, "report", "summary.md"), "utf8")).toContain("尝试历史");
    const manifest = JSON.parse(await readFile(join(request.root, "manifest.json"), "utf8"));
    expect(manifest.artifacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "evidence", path: "evidence/summary.json" }),
      expect.objectContaining({ category: "report", path: "report/summary.md" }),
      expect.objectContaining({ category: "report", path: "report/summary.html" }),
    ]));
    expect(await readdir(reportsRoot)).toEqual(["checkout"]);
  });

  it("backfills the script version into the root manifest once an attempt begins", async () => {
    const reportsRoot = await makeRoot();
    const store = new RequestArchiveStore(reportsRoot, {
      requestIdFactory: () => "20260827-1104-na-abc123",
      now: () => new Date("2026-08-27T03:04:17.000Z"),
    });

    const request = await store.begin({ caseName: "checkout", kind: "agent-workflow" });
    // begin 时脚本版本还未知,manifest 先落 "unknown"。
    const initial = JSON.parse(await readFile(join(request.root, "manifest.json"), "utf8"));
    expect(initial.scriptVersion).toBe("unknown");

    const attempt = await request.beginAttempt({ flowRunId: "flow-1", scriptVersion: "v007" });
    const backfilled = JSON.parse(await readFile(join(request.root, "manifest.json"), "utf8"));
    expect(backfilled.scriptVersion).toBe("v007");

    // 回填走同一写队列,不得丢掉后续产物登记。
    await attempt.archive.writeArtifact("evidence", "report.json", JSON.stringify({ status: "passed" }));
    const afterWrite = JSON.parse(await readFile(join(request.root, "manifest.json"), "utf8"));
    expect(afterWrite.scriptVersion).toBe("v007");
    expect(afterWrite.artifacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "evidence/attempt-001/report.json" }),
    ]));
  });
});

describe("buildRequestRunId", () => {
  const now = new Date("2026-08-27T03:04:17.000Z");

  /** 目录名标识「谁在驱动执行」,内置视觉模型不得冒充主 agent。 */
  it("names the directory after the agent model, never the vision fallback", () => {
    expect(buildRequestRunId({ now, models: { agent: "minimax-m3", vision: "qwen3-vl-flash" }, entropy: "fixed" }))
      .toContain("-minimax-m3-");
  });

  it("falls back to na when the agent model is unrecorded, even if a vision model exists", () => {
    const runId = buildRequestRunId({ now, models: { vision: "qwen3-vl-flash" }, entropy: "fixed" });
    expect(runId).toContain("-na-");
    expect(runId).not.toContain("qwen3");
  });

  it("stamps the local clock so the directory name matches the report body", () => {
    const pad = (value: number) => String(value).padStart(2, "0");
    const expected = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    expect(buildRequestRunId({ now, entropy: "fixed" }).startsWith(expected)).toBe(true);
  });

  it("keeps concurrent same-minute requests from colliding", () => {
    const a = buildRequestRunId({ now, models: { agent: "m" }, entropy: "a" });
    const b = buildRequestRunId({ now, models: { agent: "m" }, entropy: "b" });
    expect(a).not.toBe(b);
  });
});
