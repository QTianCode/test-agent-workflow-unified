import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createContext } from "../src/context.js";
import { buildServer } from "../src/server.js";
import type { HandlerContext } from "../src/handlers.js";
import { startFixtureServer, type FixtureServerHandle } from "../../fixtures/dist/src/index.js";
import type { AutomationScript, ScriptStep } from "@ui-auto-agent/automation-script";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

/**
 * M2 Task 6 e2e — 隔离回放与报告（设计文档 §回放）
 * 用录制生成脚本，在全新隔离 session 中回放 click/type/assert，
 * 验证逐步结果、失败 step ID 定位、输入变量注入和 trace 敏感值脱敏。
 */

const HTML = `<!DOCTYPE html>
<html><head><title>Replay Login</title></head><body>
  <input aria-label="Username" type="text">
  <input aria-label="Password" type="password">
  <button id="login">Login</button>
  <button id="open-duplicate" onclick="window.open('/', '_blank');window.open('/', '_blank')">Open duplicates</button>
  <button id="open-delayed" onclick="setTimeout(() => window.open('/delayed', '_blank'), 150)">Open delayed</button>
  <div id="status" role="status"></div>
  <iframe id="frame-a" name="alpha" data-group="duplicate" src="/frame-a"></iframe>
  <iframe id="frame-b" name="beta" data-group="duplicate" src="/frame-b"></iframe>
  <script>
    document.getElementById("login").addEventListener("click", () => {
      const u = document.querySelector('input[aria-label="Username"]').value;
      const p = document.querySelector('input[aria-label="Password"]').value;
      document.getElementById("status").textContent =
        u === "demouser" && p === "secretpass" ? "logged in" : "denied";
    });
</script>
</body></html>`;

interface ReplayStepReport {
  stepId: string;
  ok: boolean;
  action: string;
  semanticContext?: {
    page?: { urlPattern?: string; title?: string };
    frame?: { name?: string; urlPattern?: string };
  };
  error?: { code: string; message: string };
}

interface ReplayData {
  replay_session_id: string;
  report: { ok: boolean; steps: ReplayStepReport[] };
}

let server: Server;
let baseUrl = "";
let fixture: FixtureServerHandle;
let fixtureUrl = "";
let mcpServer: McpServer;
let client: Client;
let driver: { dispose(): Promise<void> };
let sessionStore: { dispose(): void };
let traceStore: { get(sessionId: string): unknown[] };
let handlerContext: HandlerContext;

beforeAll(async () => {
  process.env.URL_ALLOWLIST = "localhost";

  server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(req.url === "/frame-a" || req.url === "/frame-b"
      ? '<!doctype html><html><body><button id="frame-button">Frame button</button></body></html>'
      : HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/`;
  fixture = await startFixtureServer(0);
  fixtureUrl = `http://localhost:${fixture.port}`;

  const created = createContext();
  handlerContext = created.ctx;
  driver = created.driver;
  sessionStore = created.ctx.sessionStore;
  traceStore = created.ctx.traceStore;
  mcpServer = buildServer(created.ctx);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([
    client.connect(clientTransport),
    mcpServer.connect(serverTransport),
  ]);
});

afterAll(async () => {
  await client.close();
  await mcpServer.close();
  await driver.dispose();
  sessionStore.dispose();
  await fixture.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function tool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content.find((c) => c.type === "text");
  if (text === undefined || text.text === undefined) {
    throw new Error(`no text content from ${name}`);
  }
  return JSON.parse(text.text) as Record<string, unknown>;
}

function expectFailedReplayTrace(data: ReplayData, action: string, errorCode: string, secret?: string): void {
  const trace = traceStore.get(data.replay_session_id) as Array<Record<string, unknown>>;
  expect(trace.at(-1)).toMatchObject({
    sessionId: data.replay_session_id,
    tool: `replay.${action}`,
    ok: false,
    errorCode,
    semanticContext: expect.any(Object),
  });
  if (secret !== undefined) expect(JSON.stringify(trace)).not.toContain(secret);
}

function installReplayScript(id: string, startUrl: string, steps: ScriptStep[]): void {
  const script: AutomationScript = {
    schemaVersion: "m2.v1",
    id,
    name: id,
    source: "manual-recording",
    startUrl,
    inputs: [],
    steps,
    metadata: { warnings: [] },
  };
  handlerContext.scripts.set(id, script);
}

/** 录制一条登录流（可选输入密码），返回录制 session 与脚本 id */
async function recordLoginFlow(options: { withPassword: boolean }): Promise<{ sessionId: string; scriptId: string; script: Record<string, unknown> }> {
  const created = await tool("create_session", {});
  expect(created.ok).toBe(true);
  const sessionId = (created.data as { session_id: string }).session_id;

  await tool("navigate", { session_id: sessionId, url: baseUrl });
  const started = await tool("start_recording", { session_id: sessionId, name: "replay flow" });
  expect(started.ok).toBe(true);

  await tool("type", {
    session_id: sessionId,
    locator: { kind: "role", role: "textbox", name: "Username" },
    text: "demouser",
  });
  if (options.withPassword) {
    await tool("type", {
      session_id: sessionId,
      locator: { kind: "role", role: "textbox", name: "Password" },
      text: "secretpass",
    });
  }
  await tool("click", {
    session_id: sessionId,
    locator: { kind: "role", role: "button", name: "Login" },
  });

  const stopped = await tool("stop_recording", { session_id: sessionId });
  expect(stopped.ok).toBe(true);
  const data = stopped.data as { script_id: string; script: Record<string, unknown> };
  return { sessionId, scriptId: data.script_id, script: data.script };
}

describe("mcp-server replay e2e", () => {
  it("records a complex fixture flow through MCP lifecycle and replays it in fresh sessions", async () => {
    const created = await tool("create_session", {});
    const recordingSessionId = (created.data as { session_id: string }).session_id;
    const startUrl = `${fixtureUrl}/recording-contexts`;
    try {
      await tool("navigate", { session_id: recordingSessionId, url: startUrl });
      await tool("start_recording", { session_id: recordingSessionId, name: "complex fixture contexts" });
      const driver = handlerContext.driver;
      await driver.action(recordingSessionId, undefined, { kind: "role", role: "textbox", name: "Keyboard target" }, { kind: "key_sequence", keys: [{ key: "Control", event: "down" }, "a", { key: "Control", event: "up" }] });
      await driver.action(recordingSessionId, undefined, { kind: "coord", x: 0, y: 0 }, { kind: "scroll", target: { kind: "coord", x: 0, y: 0 }, dx: 0, dy: 500 });
      await driver.action(recordingSessionId, undefined, { kind: "role", role: "button", name: "Open popup" }, { kind: "click", locator: { kind: "role", role: "button", name: "Open popup" } });
      await expect.poll(async () => (await driver.listPages(recordingSessionId)).length).toBe(2);
      const pages = await driver.listPages(recordingSessionId);
      const popup = pages.find((page) => page.url.includes("popup-login-form"));
      expect(popup).toBeDefined();
      await driver.switchPage(recordingSessionId, popup!.pageId);
      await driver.closePage(recordingSessionId, popup!.pageId);
      const frameLocator = { kind: "frame" as const, selector: "iframe[title='embedded']", locator: { kind: "css" as const, selector: "#frame-action" } };
      await driver.action(recordingSessionId, undefined, frameLocator, { kind: "click", locator: frameLocator });
      const stopped = await tool("stop_recording", { session_id: recordingSessionId });
      const recorded = stopped.data as { script_id: string; script: AutomationScript };
      const fetched = await tool("get_script", { script_id: recorded.script_id });
      expect((fetched.data as { script: AutomationScript }).script.id).toBe(recorded.script_id);
      const kinds = recorded.script.steps.map((step) => step.action.kind);
      expect(kinds).toEqual(expect.arrayContaining(["key_sequence", "scroll", "wait_page", "switch_page", "close_page", "click"]));
      const serialized = JSON.stringify(recorded.script);
      expect(serialized).not.toMatch(/page-\d+|snapshotId|\bref\b|handle|demopass|password|token/iu);
      const auditId = `${recorded.script_id}-audit`;
      const auditScript: AutomationScript = {
        ...recorded.script,
        id: auditId,
        source: "ai-optimized",
        steps: [
          ...recorded.script.steps,
          { id: "assert-scroll", action: { kind: "assert", assertion: { kind: "text", target: { candidates: [{ kind: "css", selector: "#scroll-status" }] }, expected: "scrolled" } } },
          { id: "assert-frame", context: { frame: { urlPattern: "/fixtures/iframe-child.html" } }, action: { kind: "assert", assertion: { kind: "text", target: { candidates: [{ kind: "css", selector: "#frame-action-result" }] }, expected: "frame-action-complete" } } },
        ],
        metadata: { warnings: [], parentScriptId: recorded.script_id },
      };
      await tool("save_script", { script: auditScript });
      const replays: ReplayData[] = [];
      for (let run = 0; run < 3; run += 1) {
        const replayed = await tool("replay_script", { script_id: auditId });
        const replay = replayed.data as ReplayData;
        expect(replay.replay_session_id).not.toBe(recordingSessionId);
        expect(replay.report.ok, JSON.stringify(replay.report)).toBe(true);
        expect(replay.report.steps.every((step) => step.ok)).toBe(true);
        expect(replay.report.steps.slice(-2)).toMatchObject([
          { stepId: "assert-scroll", action: "assert", ok: true },
          { stepId: "assert-frame", action: "assert", ok: true, semanticContext: { frame: { urlPattern: "/fixtures/iframe-child.html" } } },
        ]);
        replays.push(replay);
      }
      expect(new Set(replays.map((replay) => replay.replay_session_id)).size).toBe(3);
      const stable = (replay: ReplayData) => replay.report.steps.map(({ action, ok, semanticContext }) => ({ action, ok, semanticContext }));
      expect(stable(replays[1]!)).toEqual(stable(replays[0]!));
      expect(stable(replays[2]!)).toEqual(stable(replays[0]!));
    } finally {
      await tool("close_session", { session_id: recordingSessionId }).catch(() => undefined);
    }
  }, 60_000);

  it("resolves semantic popup and frame contexts while replaying in a fresh session", async () => {
    const scriptId = `semantic-context-${Date.now()}`;
    const mainPage = { urlPattern: `${fixtureUrl}/recording-contexts`, title: "Recording Contexts" };
    const popupPage = {
      urlPattern: `${fixtureUrl}/popup-login-form.html`,
      opener: mainPage,
    };
    installReplayScript(scriptId, `${fixtureUrl}/recording-contexts`, [
      { id: "open-popup", context: { page: mainPage }, action: { kind: "click", target: { candidates: [{ kind: "role", role: "button", name: "Open popup" }] } } },
      { id: "wait-popup", action: { kind: "wait_page", target: popupPage, timeoutMs: 5_000 } },
      { id: "switch-popup", action: { kind: "switch_page", target: popupPage } },
      { id: "type-popup", context: { page: popupPage }, action: { kind: "type", target: { candidates: [{ kind: "label", label: "Username" }] }, value: { kind: "literal", value: "fresh-session-user" } } },
      { id: "close-popup", action: { kind: "close_page", target: popupPage } },
      { id: "switch-main", action: { kind: "switch_page", target: mainPage } },
      { id: "mixed-key-sequence", context: { page: mainPage }, action: { kind: "key_sequence", keys: [{ key: "Control", event: "down" }, "a", { key: "Control", event: "up" }] } },
      { id: "viewport-scroll", context: { page: mainPage }, action: { kind: "scroll", dx: 0, dy: 100 } },
      { id: "frame-action", context: { page: mainPage, frame: { element: { candidates: [{ kind: "css", selector: "iframe[title='embedded']" }] } } }, action: { kind: "click", target: { candidates: [{ kind: "role", role: "button", name: "Frame action" }] } } },
      { id: "frame-state", context: { page: mainPage, frame: { urlPattern: `${fixtureUrl}/fixtures/iframe-child.html` } }, action: { kind: "assert", assertion: { kind: "text", target: { candidates: [{ kind: "css", selector: "#frame-action-result" }] }, expected: "frame-action-complete" } } },
      { id: "scroll-state", context: { page: mainPage }, action: { kind: "assert", assertion: { kind: "text", target: { candidates: [{ kind: "css", selector: "#scroll-status" }] }, expected: "scrolled" } } },
    ]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    expect(replayed.ok).toBe(true);
    const data = replayed.data as ReplayData;
    expect(data.replay_session_id).not.toBe(scriptId);
    expect(data.report.ok, JSON.stringify(data.report)).toBe(true);
    expect(data.report.steps.every((step) => step.ok)).toBe(true);
    const frameStep = data.report.steps.find((step) => step.stepId === "frame-state");
    expect(frameStep?.semanticContext).toEqual({
      page: mainPage,
      frame: { urlPattern: `${fixtureUrl}/fixtures/iframe-child.html` },
    });
    const traceStep = (traceStore.get(data.replay_session_id) as Array<Record<string, unknown>>)
      .find((step) => step.tool === "replay.assert");
    expect(traceStep?.semanticContext).toEqual(frameStep?.semanticContext);
    expect(JSON.stringify(frameStep?.semanticContext)).not.toMatch(/pageId|selector|locator|element/u);
  }, 20_000);

  it("reports PAGE_NOT_FOUND before executing an action in a missing semantic page", async () => {
    const scriptId = `missing-page-${Date.now()}`;
    const secretTarget = "page-that-does-not-exist-secret-token";
    installReplayScript(scriptId, baseUrl, [{
      id: "missing-page-action",
      context: { page: { title: secretTarget } },
      action: { kind: "click", target: { candidates: [{ kind: "css", selector: "#login" }] } },
    }]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    const report = (replayed.data as ReplayData).report;
    expect(report.ok).toBe(false);
    expect(report.steps.at(-1)).toMatchObject({ stepId: "missing-page-action", error: { code: "PAGE_NOT_FOUND" } });
    expect(report.steps.at(-1)?.error).toMatchObject({ sessionId: (replayed.data as ReplayData).replay_session_id });
    expect(JSON.stringify(report)).not.toContain(secretTarget);
    expectFailedReplayTrace(replayed.data as ReplayData, "click", "PAGE_NOT_FOUND", secretTarget);
  });

  it("waits until a delayed semantic page appears", async () => {
    const scriptId = `delayed-page-${Date.now()}`;
    installReplayScript(scriptId, baseUrl, [
      { id: "schedule-popup", action: { kind: "click", target: { candidates: [{ kind: "css", selector: "#open-delayed" }] } } },
      { id: "wait-delayed-popup", action: { kind: "wait_page", target: { urlPattern: `${baseUrl}delayed` }, timeoutMs: 2_000 } },
      { id: "close-delayed-popup", action: { kind: "close_page", target: { urlPattern: `${baseUrl}delayed` } } },
    ]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    expect((replayed.data as ReplayData).report).toMatchObject({ ok: true });
  });

  it("reports TIMEOUT with the fresh session when wait_page reaches its deadline", async () => {
    const scriptId = `page-timeout-${Date.now()}`;
    const secretTarget = "never-open-secret-page";
    installReplayScript(scriptId, baseUrl, [{ id: "wait-timeout", action: { kind: "wait_page", target: { title: secretTarget }, timeoutMs: 80 } }]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    const data = replayed.data as ReplayData;
    expect(data.report.steps.at(-1)?.error).toMatchObject({ code: "TIMEOUT", sessionId: data.replay_session_id });
    expect(JSON.stringify(data.report)).not.toContain(secretTarget);
    expectFailedReplayTrace(data, "wait_page", "TIMEOUT", secretTarget);
  });

  it("enforces the wait_page deadline while one semantic resolution is still pending", async () => {
    const scriptId = `slow-page-timeout-${Date.now()}`;
    installReplayScript(scriptId, baseUrl, [{ id: "wait-slow", action: { kind: "wait_page", target: { urlPattern: baseUrl }, timeoutMs: 20 } }]);
    const originalResolvePageTarget = handlerContext.driver.resolvePageTarget.bind(handlerContext.driver);
    handlerContext.driver.resolvePageTarget = async (sessionId, target) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return originalResolvePageTarget(sessionId, target);
    };

    try {
      const replayed = await tool("replay_script", { script_id: scriptId });
      const data = replayed.data as ReplayData;
      expect(data.report.steps.at(-1)?.error).toMatchObject({ code: "TIMEOUT", sessionId: data.replay_session_id });
    } finally {
      handlerContext.driver.resolvePageTarget = originalResolvePageTarget;
    }
  });

  it("reports AMBIGUOUS_PAGE before executing an action when semantic pages are duplicated", async () => {
    const scriptId = `duplicate-page-${Date.now()}`;
    const duplicatePage = { urlPattern: baseUrl };
    installReplayScript(scriptId, baseUrl, [
      { id: "open-duplicates", action: { kind: "click", target: { candidates: [{ kind: "css", selector: "#open-duplicate" }] } } },
      { id: "wait-duplicates", action: { kind: "wait_page", target: duplicatePage, timeoutMs: 5_000 } },
      { id: "ambiguous-action", context: { page: duplicatePage }, action: { kind: "click", target: { candidates: [{ kind: "css", selector: "#login" }] } } },
    ]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    const report = (replayed.data as ReplayData).report;
    expect(report.ok).toBe(false);
    expect(report.steps.at(-1)).toMatchObject({ stepId: "wait-duplicates", error: { code: "AMBIGUOUS_PAGE" } });
  });

  it("reports FRAME_NOT_FOUND before executing an action in a missing semantic frame", async () => {
    const scriptId = `missing-frame-${Date.now()}`;
    installReplayScript(scriptId, baseUrl, [{
      id: "missing-frame-action",
      context: { frame: { element: { candidates: [{ kind: "css", selector: "iframe[title='missing']" }] } } },
      action: { kind: "key_sequence", keys: ["Enter"] },
    }]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    const report = (replayed.data as ReplayData).report;
    expect(report.ok).toBe(false);
    expect(report.steps.at(-1)).toMatchObject({ stepId: "missing-frame-action", error: { code: "FRAME_NOT_FOUND" } });
    expectFailedReplayTrace(replayed.data as ReplayData, "key_sequence", "FRAME_NOT_FOUND");
  });

  it.each([
    ["navigate", { kind: "navigate", url: "http://localhost:1/forbidden" }],
    ["assert", { kind: "assert", assertion: { kind: "url", expected: "http://localhost:1/forbidden" } }],
    ["wait_page", { kind: "wait_page", target: { urlPattern: "/never" }, timeoutMs: 10 }],
    ["switch_page", { kind: "switch_page", target: { urlPattern: baseUrl } }],
    ["close_page", { kind: "close_page", target: { urlPattern: baseUrl } }],
  ] as const)("rejects frame-scoped page-level %s before driver side effects", async (kind, action) => {
    const scriptId = `invalid-frame-scope-${kind}-${Date.now()}`;
    const actionSpy = vi.spyOn(handlerContext.driver, "action");
    const assertSpy = vi.spyOn(handlerContext.driver, "assert");
    const closePageSpy = vi.spyOn(handlerContext.driver, "closePage");
    const switchPageSpy = vi.spyOn(handlerContext.driver, "switchPage");
    installReplayScript(scriptId, baseUrl, [{
      id: `invalid-${kind}`,
      context: { frame: { name: "alpha" } },
      action: action as ScriptStep["action"],
    }]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    const data = replayed.data as ReplayData;
    expect(data.report.steps.at(-1)).toMatchObject({ stepId: `invalid-${kind}`, error: { code: "UNSUPPORTED_CAPABILITY" } });
    expect(actionSpy.mock.calls.filter((call) => (call[3] as { kind: string }).kind !== "navigate")).toHaveLength(0);
    expect(assertSpy).not.toHaveBeenCalled();
    expect(closePageSpy).not.toHaveBeenCalled();
    expect(switchPageSpy).not.toHaveBeenCalled();
    expectFailedReplayTrace(data, kind, "UNSUPPORTED_CAPABILITY");
    actionSpy.mockRestore();
    assertSpy.mockRestore();
    closePageSpy.mockRestore();
    switchPageSpy.mockRestore();
  });

  it("resolves a frame element from a non-CSS stable candidate", async () => {
    const scriptId = `xpath-frame-${Date.now()}`;
    const mainPage = { urlPattern: `${fixtureUrl}/recording-contexts`, title: "Recording Contexts" };
    installReplayScript(scriptId, `${fixtureUrl}/recording-contexts`, [{
      id: "xpath-frame-action",
      context: { page: mainPage, frame: { element: { candidates: [{ kind: "xpath", expr: "//iframe[@title='embedded']" }] } } },
      action: { kind: "click", target: { candidates: [{ kind: "role", role: "button", name: "Frame action" }] } },
    }]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    expect((replayed.data as ReplayData).report).toMatchObject({ ok: true });
  });

  it("requires frame name URL and element signals to match the same frame", async () => {
    const scriptId = `conflicting-frame-${Date.now()}`;
    installReplayScript(scriptId, baseUrl, [{
      id: "conflicting-frame-action",
      context: { frame: { name: "alpha", urlPattern: `${baseUrl}frame-b`, element: { candidates: [{ kind: "css", selector: "#frame-a" }] } } },
      action: { kind: "click", target: { candidates: [{ kind: "css", selector: "#frame-button" }] } },
    }]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    expect((replayed.data as ReplayData).report.steps.at(-1)).toMatchObject({ error: { code: "FRAME_NOT_FOUND" } });
  });

  it("does not let a later unique frame candidate override an ambiguous candidate", async () => {
    const scriptId = `ambiguous-frame-${Date.now()}`;
    installReplayScript(scriptId, baseUrl, [{
      id: "ambiguous-frame-action",
      context: { frame: { element: { candidates: [{ kind: "css", selector: "iframe[data-group='duplicate']" }, { kind: "css", selector: "#frame-a" }] } } },
      action: { kind: "click", target: { candidates: [{ kind: "css", selector: "#frame-button" }] } },
    }]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    expect((replayed.data as ReplayData).report.steps.at(-1)).toMatchObject({ error: { code: "AMBIGUOUS_LOCATOR" } });
  });

  it("redacts non-contract replay errors and attaches the actual replay session", async () => {
    const scriptId = `redacted-error-${Date.now()}`;
    const secretSelector = "secret-target-token[[";
    installReplayScript(scriptId, baseUrl, [{ id: "invalid-selector", action: { kind: "click", target: { candidates: [{ kind: "css", selector: secretSelector }] } } }]);

    const replayed = await tool("replay_script", { script_id: scriptId });
    const data = replayed.data as ReplayData;
    expect(data.report.steps.at(-1)?.error).toMatchObject({ sessionId: data.replay_session_id });
    expect(JSON.stringify(data.report)).not.toContain(secretSelector);
    expectFailedReplayTrace(data, "click", "INTERNAL_ERROR", secretSelector);
  });

  it("replays a recorded script in a fresh isolated session with per-step results", async () => {
    const recorded = await recordLoginFlow({ withPassword: false });
    try {
      const replayed = await tool("replay_script", { script_id: recorded.scriptId });
      expect(replayed.ok).toBe(true);
      const data = replayed.data as ReplayData;

      // 隔离回放：全新 session，不等于录制 session
      expect(data.replay_session_id).not.toBe(recorded.sessionId);

      const scriptSteps = (recorded.script as { steps: Array<{ id: string }> }).steps;
      expect(data.report.ok).toBe(true);
      // 脚本首步不是 navigate 时，回放器补一个 __start 合成导航（打开 startUrl）并计入报告
      expect(data.report.steps.map((step) => step.stepId)).toEqual(["__start", ...scriptSteps.map((step) => step.id)]);
      expect(data.report.steps[0]?.action).toBe("navigate");
      for (const step of data.report.steps) expect(step.ok).toBe(true);
    } finally {
      await tool("close_session", { session_id: recorded.sessionId });
    }
  });

  it("injects input variables and never leaks secret values into the trace", async () => {
    const recorded = await recordLoginFlow({ withPassword: true });
    try {
      const script = recorded.script as { inputs: Array<{ name: string; secret: boolean }> };
      const secretInput = script.inputs.find((input) => input.secret);
      expect(secretInput).toBeDefined();
      // 脚本中不落密码原文
      expect(JSON.stringify(recorded.script)).not.toContain("secretpass");

      // 注入正确密码 → 登录成功（DOM 状态断言通过回放报告体现）
      const replayed = await tool("replay_script", {
        script_id: recorded.scriptId,
        inputs: { [secretInput!.name]: "secretpass" },
      });
      expect(replayed.ok).toBe(true);
      const data = replayed.data as ReplayData;
      expect(data.report.ok).toBe(true);

      // trace 中敏感值必须脱敏（M2 验收标准）
      const traceJson = JSON.stringify(traceStore.get(data.replay_session_id));
      expect(traceJson).not.toContain("secretpass");
      expect(traceJson).toContain("***REDACTED***");
    } finally {
      await tool("close_session", { session_id: recorded.sessionId });
    }
  });

  it("reports the failing step id when a required input is missing", async () => {
    const recorded = await recordLoginFlow({ withPassword: true });
    try {
      const replayed = await tool("replay_script", { script_id: recorded.scriptId });
      expect(replayed.ok).toBe(true);
      const data = replayed.data as ReplayData;
      expect(data.report.ok).toBe(false);

      const failed = data.report.steps.find((step) => !step.ok);
      expect(failed).toBeDefined();
      // 失败定位到脚本中 secret type 步骤的 step id
      const script = recorded.script as { steps: Array<{ id: string; action: { kind: string; secret?: boolean } }> };
      const secretStep = script.steps.find((step) => step.action.kind === "type" && step.action.secret === true);
      expect(failed!.stepId).toBe(secretStep!.id);
      expect(failed!.error?.message).toContain("missing");
      expect(failed!.error).toMatchObject({ sessionId: data.replay_session_id });
      const trace = (traceStore.get(data.replay_session_id) as Array<Record<string, unknown>>).at(-1)!;
      expect(failed).toMatchObject({ action: "type", error: { code: "INVALID_SCRIPT", sessionId: data.replay_session_id } });
      expect(trace).toMatchObject({
        sessionId: data.replay_session_id,
        tool: `replay.${failed!.action}`,
        ok: false,
        errorCode: failed!.error!.code,
        semanticContext: expect.any(Object),
      });
      expect(JSON.stringify(trace)).not.toContain("secretpass");
      // 后续步骤不再执行
      expect(data.report.steps[data.report.steps.length - 1]?.stepId).toBe(failed!.stepId);
    } finally {
      await tool("close_session", { session_id: recorded.sessionId });
    }
  });

  it("does not annotate the target DOM when a required input is missing", async () => {
    const scriptId = `missing-input-no-dom-write-${Date.now()}`;
    installReplayScript(scriptId, baseUrl, [{
      id: "missing-input",
      action: {
        kind: "type",
        target: { candidates: [{ kind: "css", selector: "input[aria-label='Username']" }] },
        value: { kind: "input", name: "required_value" },
      },
    }]);
    const originalLocate = handlerContext.driver.locate.bind(handlerContext.driver);
    let annotated = false;
    handlerContext.driver.locate = async (sessionId, pageId, locator) => {
      const result = await originalLocate(sessionId, pageId, locator);
      const sessions = (handlerContext.driver as unknown as {
        sessions: Map<string, { pageManager: { getPage(id: string): { locator(selector: string): { count(): Promise<number> } } | undefined; ids(): string[] } }>;
      }).sessions;
      const session = sessions.get(sessionId);
      const resolvedPageId = pageId ?? session?.pageManager.ids()[0];
      if (session !== undefined && resolvedPageId !== undefined) {
        annotated ||= (await session.pageManager.getPage(resolvedPageId)?.locator("[data-uia-ref]").count()) !== 0;
      }
      return result;
    };

    try {
      const replayed = await tool("replay_script", { script_id: scriptId });
      expect((replayed.data as ReplayData).report.steps.at(-1)?.error).toMatchObject({ code: "INTERNAL_ERROR" });
      expect(annotated).toBe(false);
    } finally {
      handlerContext.driver.locate = originalLocate;
    }
  });

  it("reports the failing step id and NOT_FOUND when an optimized locator is broken", async () => {
    const recorded = await recordLoginFlow({ withPassword: false });
    try {
      const script = recorded.script as { steps: Array<{ id: string; action: unknown }>; inputs: unknown[]; startUrl: string; name: string };
      // 模拟 AI 优化版本：保留原步骤，追加一个定位不到的 click
      const brokenStepId = "opt-broken-click";
      const optimized = {
        schemaVersion: "m2.v1",
        id: `${recorded.scriptId}-opt`,
        name: "optimized replay flow",
        source: "ai-optimized",
        startUrl: script.startUrl,
        inputs: script.inputs,
        steps: [
          ...script.steps,
          {
            id: brokenStepId,
            action: { kind: "click", target: { candidates: [{ kind: "css", selector: "#definitely-missing" }] } },
          },
        ],
        metadata: {
          warnings: [],
          parentScriptId: recorded.scriptId,
          diff: { fromScriptId: recorded.scriptId, toScriptId: `${recorded.scriptId}-opt`, summary: ["appended broken click for failure-path test"] },
        },
      };
      const saved = await tool("save_script", { script: optimized });
      expect(saved.ok).toBe(true);

      const replayed = await tool("replay_script", { script_id: `${recorded.scriptId}-opt` });
      expect(replayed.ok).toBe(true);
      const data = replayed.data as ReplayData;
      expect(data.report.ok).toBe(false);

      const failed = data.report.steps.find((step) => !step.ok);
      expect(failed?.stepId).toBe(brokenStepId);
      expect(failed?.error?.code).toBe("NOT_FOUND");
      // 原脚本不受影响，仍可成功回放
      const original = await tool("replay_script", { script_id: recorded.scriptId });
      expect((original.data as ReplayData).report.ok).toBe(true);
    } finally {
      await tool("close_session", { session_id: recorded.sessionId });
    }
  });
});
