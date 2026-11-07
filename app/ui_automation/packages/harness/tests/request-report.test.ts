import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FlowReportStore, RequestArchiveStore, RunArchiveStore, renderRequestHtml, renderRequestMarkdown, escapeHtml, pickPrimaryAttempt, type FlowReport, type RequestSummary } from "../src/index.js";

function flowReport(overrides: Partial<FlowReport> = {}): FlowReport {
  return {
    schemaVersion: "flow-report.v2",
    flowRunId: "flow-1",
    caseName: "rrzuji-v4flash",
    scriptVersion: "v001",
    status: "failed",
    platform: "web",
    driver: { browser: "chromium" },
    models: { agent: "claude-haiku-4-5", vision: "glm-4v-flash" },
    artifacts: { files: [] },
    startedAt: "2026-08-26T14:32:07.000Z",
    finishedAt: "2026-08-26T14:32:52.000Z",
    durationMs: 45_000,
    inputs: {},
    outputs: {},
    assertions: [],
    steps: [
      { id: "open", title: "打开后台登录页", annotation: "a", status: "passed", evidence: [], durationMs: 1_200 },
      {
        id: "wait-url-v4",
        title: "等待 v4 页面 URL 就位",
        annotation: "b",
        status: "failed",
        evidence: [{ kind: "screenshot", path: "evidence/wait-url-v4-screenshot.png" }],
        durationMs: 30_000,
        error: { code: "WAIT_TIMEOUT", message: "url did not settle" },
        attempts: [{ attempt: 1, code: "WAIT_TIMEOUT", message: "m", outcome: "retried", reason: "backoff" }],
      },
    ],
    ...overrides,
  } as FlowReport;
}

/** 未结束的请求：finishedAt / durationMs 缺席,而非置为 undefined。 */
function startedSummary(): RequestSummary {
  const { finishedAt: _f, durationMs: _d, ...rest } = summary();
  return { ...rest, status: "started", attemptCount: 0, attempts: [] };
}

/** 未记录任何模型的请求。 */
function modellessSummary(): RequestSummary {
  const { models: _m, ...rest } = summary();
  return rest;
}

function summary(overrides: Partial<RequestSummary> = {}): RequestSummary {
  return {
    schemaVersion: "request-summary.v2",
    requestRunId: "20260826-1432-glm4v-flash-a3f19c",
    caseName: "rrzuji-v4flash",
    kind: "agent-workflow",
    status: "failed",
    models: { agent: "claude-haiku-4-5", vision: "glm-4v-flash" },
    startedAt: "2026-08-26T14:32:07.000Z",
    finishedAt: "2026-08-26T14:33:41.000Z",
    durationMs: 94_000,
    attemptCount: 2,
    attempts: [
      { attempt: 1, flowRunId: "flow-1", status: "failed", failedStepTitle: "等待 v4 页面 URL 就位", errorCode: "WAIT_TIMEOUT", durationMs: 45_000 },
      { attempt: 2, flowRunId: "flow-2", status: "failed", failedStepTitle: "等待 v4 页面 URL 就位", errorCode: "WAIT_TIMEOUT", durationMs: 49_000 },
    ],
    ...overrides,
  };
}

/** 期望的本地时钟串,与 formatClock 的时区口径一致（独立推导,不复用被测实现）。 */
function localClock(iso: string): string {
  const at = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

describe("request report rendering", () => {
  it("aggregates every attempt into one human-readable markdown report", () => {
    const markdown = renderRequestMarkdown({
      summary: summary(),
      attempts: [
        { attempt: 1, directory: "evidence/attempt-001", report: flowReport() },
        { attempt: 2, directory: "evidence/attempt-002", report: flowReport({ flowRunId: "flow-2" }) },
      ],
    });

    expect(markdown).toContain("# rrzuji-v4flash — ❌ 失败");
    expect(markdown).toContain("| 总耗时 | 1m34s |");
    // 报告时钟与目录名同为本地时区,断言按本地时区推导,避免钉死在运行机的 TZ 上。
    expect(markdown).toContain(`| 执行时间 | ${localClock("2026-08-26T14:32:07.000Z")} → ${localClock("2026-08-26T14:33:41.000Z")} |`);
    expect(markdown).toContain("agent: claude-haiku-4-5 · vision: glm-4v-flash");
    expect(markdown).toContain("尝试 2 次");
    // 失败定位取最后一轮；证据路径已含 evidence/attempt-NNN/ 前缀,相对请求根直接可点开。
    expect(markdown).toContain("第 2/2 步「等待 v4 页面 URL 就位」：`WAIT_TIMEOUT`");
    expect(markdown).toContain("`evidence/wait-url-v4-screenshot.png`");
    expect(markdown).toContain("## 尝试历史");
    expect(markdown).toContain("| 001 | ❌ | 45s |");
    expect(markdown).toContain("| 002 | ❌ | 49s |");
    // 重试标记与耗时列。
    expect(markdown).toContain("❌ `WAIT_TIMEOUT` ↻1");
    expect(markdown).toContain("| 30s |");
  });

  it("prefers the passing attempt as the report subject", () => {
    const passed = flowReport({ flowRunId: "flow-2", status: "passed", steps: [{ id: "open", title: "打开后台登录页", annotation: "a", status: "passed", evidence: [], durationMs: 900 }] });
    const attempts = [
      { attempt: 1, directory: "evidence/attempt-001", report: flowReport() },
      { attempt: 2, directory: "evidence/attempt-002", report: passed },
    ];

    expect(pickPrimaryAttempt(attempts)?.attempt).toBe(2);
    const markdown = renderRequestMarkdown({ summary: summary({ status: "passed", finalFlowRunId: "flow-2" }), attempts });
    expect(markdown).toContain("✅ 通过");
    expect(markdown).not.toContain("## 失败原因");
  });

  it("renders without attempt reports when nothing has been recorded yet", () => {
    const markdown = renderRequestMarkdown({ summary: startedSummary(), attempts: [] });
    expect(markdown).toContain("⏳ 执行中");
    expect(markdown).toContain("| 总耗时 | — |");
    expect(markdown).toContain("进行中");
  });

  it("reports 未记录 when no model is available", () => {
    const markdown = renderRequestMarkdown({ summary: modellessSummary(), attempts: [] });
    expect(markdown).toContain("agent: 未记录 · vision: 未记录");
  });

  it("annotates the agent model source so reports can show where the name came from", () => {
    // 环境变量探测：agent 值带来源变量,可自证「为什么是这个名字」。
    const fromEnv = renderRequestMarkdown({
      summary: summary({ models: { agent: "deepseek-v4-flash", agentSource: "environment", agentVariable: "UI_AUTO_AGENT_AGENT_MODEL", vision: "qwen3-vl-flash" } }),
      attempts: [],
    });
    expect(fromEnv).toContain("agent: deepseek-v4-flash (env UI_AUTO_AGENT_AGENT_MODEL) · vision: qwen3-vl-flash");
    // 调用方显式传入：标注显式来源。
    const explicit = renderRequestMarkdown({
      summary: summary({ models: { agent: "qwen3.6plus", agentSource: "explicit", vision: "qwen3-vl-flash" } }),
      attempts: [],
    });
    expect(explicit).toContain("agent: qwen3.6plus (显式) · vision: qwen3-vl-flash");
  });

  it("escapes HTML entities so hostile step titles cannot break the document", () => {
    const hostile = flowReport({
      steps: [
        {
          id: "x",
          title: '<script>alert("xss")</script>',
          annotation: "a",
          status: "failed",
          evidence: [],
          error: { code: "BOOM", message: "<img src=x onerror=alert(1)>" },
        },
      ],
    });
    const html = renderRequestHtml({ summary: summary(), attempts: [{ attempt: 1, directory: "evidence/attempt-001", report: hostile }] });

    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("produces a self-contained HTML document with inline styles and no framework", () => {
    const html = renderRequestHtml({
      summary: summary(),
      attempts: [{ attempt: 1, directory: "evidence/attempt-001", report: flowReport() }],
    });

    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<style>");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("data:image");
    // 截图以相对路径引用,不内联 base64,避免报告膨胀；路径相对请求根。
    expect(html).toContain('src="evidence/wait-url-v4-screenshot.png"');
    expect(html).toContain("1m34s");
    expect(html).toContain("glm-4v-flash");
  });

  it("escapeHtml covers all five entity characters", () => {
    expect(escapeHtml(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;");
  });
});

describe("RequestArchive human-readable report", () => {
  it("reads an attempt artifact through the request-root manifest", async () => {
    const reportsRoot = await mkdtemp(join(tmpdir(), "request-scope-"));
    const store = new RequestArchiveStore(reportsRoot, { requestIdFactory: () => "20260826-1432-na-abc123" });
    const request = await store.begin({ caseName: "scoped", kind: "agent-workflow" });
    const attempt = await request.beginAttempt({ flowRunId: "flow-1", scriptVersion: "v001" });

    // attempt 是子视图：产物落在 evidence/attempt-001/ 下,manifest 仍归请求根。
    await attempt.archive.writeArtifact("evidence", "step-screenshot.png", "png-bytes");
    await expect(stat(join(attempt.root, "manifest.json"))).rejects.toThrow();
    const manifest = JSON.parse(await readFile(join(request.root, "manifest.json"), "utf8"));
    expect(manifest.artifacts.map((item: { path: string }) => item.path)).toContain("evidence/attempt-001/step-screenshot.png");

    const reports = new FlowReportStore(reportsRoot);
    reports.attachArchive("flow-1", attempt.archive);
    // 调用方持有的是 report 里的相对路径：新结构下已含 evidence/attempt-NNN/ 前缀,
    // readArtifact 按请求根精确匹配 manifest;旧目录（attempts/attempt-NNN/）由 scope
    // 拼装兜底,这里只验证新结构的路径基准。
    expect(Buffer.from(await reports.readArtifact("flow-1", "evidence/attempt-001/step-screenshot.png")).toString()).toBe("png-bytes");
    await expect(reports.readArtifact("flow-1", "evidence/missing.png")).rejects.toThrow(/ARTIFACT_NOT_FOUND|ENOENT/);
  });

  it("passes archive self-check with attempt-scoped root artifacts", async () => {
    const reportsRoot = await mkdtemp(join(tmpdir(), "request-audit-"));
    const store = new RequestArchiveStore(reportsRoot, { requestIdFactory: () => "20260826-1432-na-audit1" });
    const request = await store.begin({ caseName: "audited", kind: "agent-workflow" });
    const attempt = await request.beginAttempt({ flowRunId: "flow-1", scriptVersion: "v001" });

    // attempt 的 report.json 以 evidence/attempt-001/ 前缀登记,归档自检必须认得这种形式,
    // 否则会误报 invalidPaths。
    await attempt.archive.replaceArtifact("evidence", "report.json", "{}\n");
    await request.recordAttempt({ flowRunId: "flow-1", status: "passed", report: flowReport({ status: "passed" }) });
    await request.finish("passed");

    const audit = await new RunArchiveStore(reportsRoot).checkArchive();
    expect(audit.invalidPaths).toEqual([]);
    expect(audit.looseFiles).toEqual([]);
    expect(audit.missingManifest).toEqual([]);
  });

  it("writes report.md and report.html at the request root with a consistent clock", async () => {
    const reportsRoot = await mkdtemp(join(tmpdir(), "request-report-"));
    let tick = 0;
    const store = new RequestArchiveStore(reportsRoot, {
      requestIdFactory: () => "20260826-1432-glm4v-flash-a3f19c",
      now: () => new Date(Date.parse("2026-08-26T14:32:07.000Z") + tick++ * 47_000),
    });
    const request = await store.begin({ caseName: "rrzuji-v4flash", kind: "agent-workflow", models: { vision: "glm-4v-flash" } });

    await request.beginAttempt({ flowRunId: "flow-1", scriptVersion: "v001" });
    await request.recordAttempt({ flowRunId: "flow-1", status: "failed", errorCode: "WAIT_TIMEOUT", durationMs: 45_000, report: flowReport() });
    await request.finish("failed");

    const markdown = await readFile(join(request.root, "report", "summary.md"), "utf8");
    const html = await readFile(join(request.root, "report", "summary.html"), "utf8");
    expect(markdown).toContain("# rrzuji-v4flash — ❌ 失败");
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);

    // 请求耗时来自注入时钟,不是真实墙钟,否则同一份数据每次渲染都会漂移。
    const summaryJson = JSON.parse(await readFile(join(request.root, "evidence", "summary.json"), "utf8")) as RequestSummary;
    expect(summaryJson.durationMs).toBe(94_000);
    expect(summaryJson.finishedAt).toBe("2026-08-26T14:33:41.000Z");
  });
});
