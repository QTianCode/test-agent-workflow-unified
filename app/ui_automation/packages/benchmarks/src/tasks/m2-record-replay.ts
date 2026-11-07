import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import {
  callTool,
  createContext,
  isScreenshotResponse,
  type HandlerContext,
  type ToolName,
  type ToolResponse,
} from "@ui-auto-agent/mcp-server";
import type { AutomationScript, ScriptStep } from "@ui-auto-agent/automation-script";

/**
 * M2 基准 — 录制 / AI 优化 / 隔离回放（设计文档 M2 §测试与验收）
 *
 * 链路：人工原始事件（recorder）→ canonical manual-recording 脚本
 *       → AI 优化版本（save_script，保留 parentScriptId + diff）→ 隔离 session 回放。
 *
 * 正式验收默认 3 次 fresh-session 回放；更高次数只用于临时诊断。
 */

export interface M2ReplayReport {
  replay_session_id: string;
  report: { ok: boolean; steps: Array<{ stepId: string; ok: boolean; action: string; semanticContext?: { page?: { urlPattern?: string; title?: string }; frame?: { name?: string; urlPattern?: string } } }> };
}

export interface M2RecordReplayResult {
  successRate: number;
  runs: number;
  script: AutomationScript;
  optimized: AutomationScript;
  reports: M2ReplayReport[];
  traces: unknown[];
  recordingSessionId: string;
}

export interface M2RecordReplayOptions {
  /** 回放次数（默认 N=3；复杂或发布级场景可显式提高） */
  runs?: number;
  /** fixtures 端口 */
  port?: number;
}

function sanitizeTrace(value: unknown): unknown {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    if (typeof entry !== "object" || entry === null) return {};
    const item = entry as Record<string, unknown>;
    return {
      tool: item.tool,
      ok: item.ok,
      errorCode: item.errorCode,
      semanticContext: item.semanticContext,
    };
  });
}

async function call(ctx: HandlerContext, name: Exclude<ToolName, "get_visual_request">, args: Record<string, unknown>): Promise<ToolResponse> {
  const result = await callTool(ctx, name, args);
  if (isScreenshotResponse(result)) {
    throw new Error(`unexpected screenshot response from ${name}`);
  }
  if (!result.ok) {
    throw new Error(`${name} failed: ${JSON.stringify(result.error)}`);
  }
  return result;
}

/** 通过 MCP 工具驱动一次真实的人工录制（type/click 触发 DOM 事件被 recorder 捕获） */
async function recordComplexFlow(ctx: HandlerContext, startUrl: string): Promise<{ script: AutomationScript; sessionId: string }> {
  const created = await call(ctx, "create_session", {});
  const sessionId = (created.data as { session_id: string }).session_id;
  try {
    await call(ctx, "navigate", { session_id: sessionId, url: startUrl });
    await call(ctx, "start_recording", { session_id: sessionId, name: "m2 complex recording contexts" });
    await ctx.driver.action(sessionId, undefined, { kind: "role", role: "textbox", name: "Keyboard target" }, { kind: "key_sequence", keys: [{ key: "Control", event: "down" }, "a", { key: "Control", event: "up" }] });
    await ctx.driver.action(sessionId, undefined, { kind: "coord", x: 0, y: 0 }, { kind: "scroll", target: { kind: "coord", x: 0, y: 0 }, dx: 0, dy: 500 });
    await ctx.driver.action(sessionId, undefined, { kind: "role", role: "button", name: "Open popup" }, { kind: "click", locator: { kind: "role", role: "button", name: "Open popup" } });
    await new Promise<void>((resolve, reject) => { const deadline = Date.now() + 5000; const poll = async () => { if ((await ctx.driver.listPages(sessionId)).length > 1) resolve(); else if (Date.now() >= deadline) reject(new Error("popup timeout")); else setTimeout(poll, 25); }; void poll(); });
    const popup = (await ctx.driver.listPages(sessionId)).find((page) => page.url.includes("popup-login-form"));
    if (popup === undefined) throw new Error("popup not found");
    await ctx.driver.switchPage(sessionId, popup.pageId);
    await ctx.driver.closePage(sessionId, popup.pageId);
    const frameLocator = { kind: "frame" as const, selector: "iframe[title='embedded']", locator: { kind: "css" as const, selector: "#frame-action" } };
    await ctx.driver.action(sessionId, undefined, frameLocator, { kind: "click", locator: frameLocator });

    const stopped = await call(ctx, "stop_recording", { session_id: sessionId });
    return { script: (stopped.data as { script: AutomationScript }).script, sessionId };
  } finally {
    await call(ctx, "close_session", { session_id: sessionId });
  }
}

/**
 * 模拟外部 Agent 的优化：补齐前置 navigate 与最终 UI 断言。
 */
function buildOptimizedScript(script: AutomationScript): AutomationScript {
  const optimizedId = `${script.id}-opt`;
  const steps: ScriptStep[] = [
    { id: "opt-navigate", action: { kind: "navigate", url: script.startUrl, waitUntil: "domcontentloaded" } },
    ...script.steps.map((step, index) => ({ ...step, id: `opt-step-${index + 1}` })),
    { id: "opt-assert-scroll", action: { kind: "assert", assertion: { kind: "text", target: { candidates: [{ kind: "css", selector: "#scroll-status" }] }, expected: "scrolled" } } },
    { id: "opt-assert-frame", context: { frame: { urlPattern: "/fixtures/iframe-child.html" } }, action: { kind: "assert", assertion: { kind: "text", target: { candidates: [{ kind: "css", selector: "#frame-action-result" }] }, expected: "frame-action-complete" } } },
  ];
  return {
    schemaVersion: "m2.v1",
    id: optimizedId,
    name: `${script.name} (optimized)`,
    source: "ai-optimized",
    startUrl: script.startUrl,
    inputs: script.inputs,
    steps,
    metadata: {
      warnings: [],
      parentScriptId: script.id,
      createdAt: new Date().toISOString(),
      diff: {
        fromScriptId: script.id,
        toScriptId: optimizedId,
        summary: [
          "prepended explicit navigate to startUrl",
          "appended scroll and iframe final UI assertions",
        ],
      },
    },
  };
}

export async function runM2RecordReplayBenchmark(
  options: M2RecordReplayOptions = {},
): Promise<M2RecordReplayResult> {
  const runs = options.runs ?? 3;
  const port = options.port ?? 3011;

  // fixture 跑在 localhost，需显式放行（安全策略 §11）
  process.env.URL_ALLOWLIST = "localhost";

  let fixture: FixtureServerHandle | undefined;
  const createdCtx = createContext();
  const { ctx, driver } = createdCtx;

  try {
    fixture = await startFixtureServer(port);
    const startUrl = `http://localhost:${port}/recording-contexts`;

    // 1) 人工录制 → canonical script（password 已转 secret 输入变量）
    const recorded = await recordComplexFlow(ctx, startUrl);
    const script = recorded.script;
    if (script.source !== "manual-recording") {
      throw new Error(`expected manual-recording source, got ${script.source}`);
    }

    // 2) AI 优化版本 → save_script（校验 parentScriptId + diff）
    const optimized = buildOptimizedScript(script);
    const saved = await call(ctx, "save_script", { script: optimized });
    const savedId = (saved.data as { script_id: string }).script_id;
    if (savedId !== optimized.id) {
      throw new Error(`save_script returned unexpected id ${savedId}`);
    }

    // 3) 隔离回放 N 次，采集报告与 trace
    const reports: M2ReplayReport[] = [];
    const traces: unknown[] = [];
    let successes = 0;
    for (let i = 0; i < runs; i++) {
      const replayed = await call(ctx, "replay_script", {
        script_id: optimized.id,
        inputs: {},
      });
      const data = replayed.data as M2ReplayReport;
      reports.push(data);
      if (data.report.ok) successes += 1;
      traces.push(sanitizeTrace(ctx.traceStore.get(data.replay_session_id)));
    }

    return {
      successRate: successes / runs,
      runs,
      script,
      optimized,
      reports,
      traces,
      recordingSessionId: recorded.sessionId,
    };
  } finally {
    await driver.dispose();
    if (fixture !== undefined) await fixture.close();
  }
}
