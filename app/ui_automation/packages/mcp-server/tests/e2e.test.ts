import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Snapshot } from "@ui-auto-agent/driver-contract";
import { createContext } from "../src/context.js";
import { buildServer } from "../src/server.js";

/**
 * mcp-server e2e — MCP client stub（设计文档 §12 端到端测试）
 * 通过 InMemoryTransport 连接 McpServer，模拟 agent 调用完整登录流 + 错误路径。
 */

const HTML = `<!DOCTYPE html>
<html><body>
  <input aria-label="Username" type="text">
  <input aria-label="Password" type="password">
  <button id="login">Login</button>
  <div id="status" role="status"></div>
  <script>
    document.getElementById("login").addEventListener("click", () => {
      document.getElementById("status").textContent = "logged in";
    });
</script>
</body></html>`;

const SUBREQUEST_HTML = `<!DOCTYPE html><html><body><div id="status" role="status">pending</div><script>
fetch('http://10.0.0.1/secret').then(() => { document.getElementById('status').textContent = 'unexpected'; }).catch(() => { document.getElementById('status').textContent = 'blocked'; });
</script></body></html>`;

const IFRAME_HTML = `<!DOCTYPE html><html><body><iframe title="embedded" src="/iframe-child"></iframe></body></html>`;
const IFRAME_CHILD_HTML = `<!DOCTYPE html><html><body><button id="save">Save</button><p id="status">ready</p><script>
document.getElementById('save').addEventListener('click', () => { document.getElementById('status').textContent = 'saved'; });
</script></body></html>`;

let server: Server;
let baseUrl = "";
let mcpServer: McpServer;
let client: Client;
let sessionStore: { dispose(): void; markIdle(id: string): void; get(id: string): { status: string } | undefined };
let driver: { dispose(): Promise<void> };
let traceStore: { getScreenshot(ref: string): Buffer | undefined };

beforeAll(async () => {
  process.env.URL_ALLOWLIST = "localhost";

  server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(req.url === "/subrequest" ? SUBREQUEST_HTML : req.url === "/iframe" ? IFRAME_HTML : req.url === "/iframe-child" ? IFRAME_CHILD_HTML : HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/`;

  const created = createContext();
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

async function createSession(): Promise<string> {
  const r = await tool("create_session", {});
  expect(r.ok).toBe(true);
  return (r.data as { session_id: string }).session_id;
}

/** 从 snapshot 树里找指定 role+name 的 ref */
function findRef(snapshot: Snapshot, role: string, name: string): string | undefined {
  const stack = [...snapshot.tree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.role === role && node.name === name) return node.ref;
    if (node.children) stack.push(...node.children);
  }
  return undefined;
}

describe("mcp-server e2e", () => {
  it("executes iframe actions and reports a missing frame through MCP", async () => {
    const sessionId = await createSession();
    try {
      let result = await tool("navigate", { session_id: sessionId, url: `${baseUrl}iframe` });
      expect(result.ok).toBe(true);
      result = await tool("click", {
        session_id: sessionId,
        locator: { kind: "frame", selector: 'iframe[title="embedded"]', locator: { kind: "css", selector: "#save" } },
      });
      expect(result.ok).toBe(true);
      result = await tool("assert", {
        session_id: sessionId,
        kind: "text",
        locator: { kind: "frame", selector: 'iframe[title="embedded"]', locator: { kind: "css", selector: "#status" } },
        expected: "saved",
      });
      expect(result.ok).toBe(true);

      result = await tool("click", {
        session_id: sessionId,
        locator: { kind: "frame", selector: 'iframe[title="missing"]', locator: { kind: "css", selector: "#save" } },
      });
      expect(result.ok).toBe(false);
      expect((result.error as { code: string }).code).toBe("FRAME_NOT_FOUND");
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  }, 30_000);

  it("touches an existing session on every session-scoped tool call", async () => {
    const sessionId = await createSession();
    try {
      sessionStore.markIdle(sessionId);
      const snapshot = await tool("snapshot", { session_id: sessionId });
      expect(snapshot.ok).toBe(true);
      expect(sessionStore.get(sessionId)?.status).toBe("active");
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  });

  it("waits for a target page count and times out predictably", async () => {
    const sessionId = await createSession();
    try {
      const success = await tool("wait", { session_id: sessionId, condition: { type: "page-count", count: 2, timeoutMs: 20 } });
      expect(success.ok).toBe(false);
      expect((success.error as { code: string }).code).toBe("TIMEOUT");
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  });

  it("full login flow via MCP tools", async () => {
    const sessionId = await createSession();

    let r = await tool("navigate", { session_id: sessionId, url: baseUrl });
    expect(r.ok).toBe(true);

    r = await tool("snapshot", { session_id: sessionId });
    expect(r.ok).toBe(true);

    r = await tool("type", { session_id: sessionId, locator: { kind: "role", role: "textbox", name: "Username" }, text: "demouser" });
    expect(r.ok).toBe(true);

    r = await tool("type", { session_id: sessionId, locator: { kind: "role", role: "textbox", name: "Password" }, text: "demopass" });
    expect(r.ok).toBe(true);

    r = await tool("click", { session_id: sessionId, locator: { kind: "role", role: "button", name: "Login" } });
    expect(r.ok).toBe(true);

    r = await tool("assert", { session_id: sessionId, kind: "text", locator: { kind: "role", role: "status" }, expected: "logged in" });
    expect(r.ok).toBe(true);

    r = await tool("close_session", { session_id: sessionId });
    expect(r.ok).toBe(true);
  }, 30_000);

  it("keeps successful AOTA requests in trace for script compilation", async () => {
    const sessionId = await createSession();
    try {
      await tool("navigate", { session_id: sessionId, url: baseUrl });
      await tool("type", {
        session_id: sessionId,
        locator: { kind: "role", role: "textbox", name: "Username" },
        text: "demouser",
      });

      const trace = await tool("get_trace", { session_id: sessionId });
      const steps = ((trace.data as { steps: Array<{ request?: unknown }> }).steps);

      expect(steps.find((step) => (step.request as { kind?: string } | undefined)?.kind === "navigate")?.request).toMatchObject({
        kind: "navigate",
        url: baseUrl,
      });
      expect(steps.find((step) => (step.request as { kind?: string } | undefined)?.kind === "type")?.request).toMatchObject({
        kind: "type",
        text: "demouser",
      });
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  });

  it("starts and stops a manual recording and returns a canonical script", async () => {
    const sessionId = await createSession();
    try {
      await tool("navigate", { session_id: sessionId, url: baseUrl });
      const started = await tool("start_recording", { session_id: sessionId, name: "login flow" });
      expect(started.ok).toBe(true);

      await tool("type", {
        session_id: sessionId,
        locator: { kind: "role", role: "textbox", name: "Username" },
        text: "demouser",
      });
      const stopped = await tool("stop_recording", { session_id: sessionId });
      expect(stopped.ok).toBe(true);
      const data = stopped.data as { script: { source: string; steps: Array<{ action: { kind: string } }> } };
      expect(data.script.source).toBe("manual-recording");
      expect(data.script.steps.some((step) => step.action.kind === "type")).toBe(true);
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  });

  it("replays a recorded script in a fresh isolated session", async () => {
    const sessionId = await createSession();
    try {
      await tool("navigate", { session_id: sessionId, url: baseUrl });
      await tool("start_recording", { session_id: sessionId, name: "replayable login" });
      await tool("type", {
        session_id: sessionId,
        locator: { kind: "role", role: "textbox", name: "Username" },
        text: "demouser",
      });
      const stopped = await tool("stop_recording", { session_id: sessionId });
      const scriptId = (stopped.data as { script_id: string }).script_id;
      const replay = await tool("replay_script", { script_id: scriptId, inputs: {} });

      expect(replay.ok).toBe(true);
      expect((replay.data as { report: { ok: boolean; steps: Array<{ ok: boolean }> } }).report.ok).toBe(true);
      expect((replay.data as { report: { steps: Array<{ ok: boolean }> } }).report.steps.every((step) => step.ok)).toBe(true);
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  }, 30_000);

  it("get_capabilities returns backend capabilities", async () => {
    const r = await tool("get_capabilities", {});
    expect(r.ok).toBe(true);
    const caps = (r.data as { capabilities: { supportedLocatorKinds: string[] } }).capabilities;
    expect(caps.supportedLocatorKinds).toContain("ref");
    expect(caps.supportedLocatorKinds).toContain("role");
  });

  it("SESSION_NOT_FOUND for unknown session", async () => {
    const r = await tool("snapshot", { session_id: "no-such-session" });
    expect(r.ok).toBe(false);
    expect((r.error as { code: string }).code).toBe("SESSION_NOT_FOUND");
  });

  it("navigate rejects non-http(s) scheme", async () => {
    const sessionId = await createSession();
    const r = await tool("navigate", { session_id: sessionId, url: "file:///etc/passwd" });
    expect(r.ok).toBe(false);
    expect((r.error as { code: string }).code).toBe("NAVIGATION_FAILED");
    await tool("close_session", { session_id: sessionId });
  });

  it("navigate rejects private host not in allowlist", async () => {
    const sessionId = await createSession();
    const r = await tool("navigate", { session_id: sessionId, url: "http://192.168.1.1/" });
    expect(r.ok).toBe(false);
    expect((r.error as { code: string }).code).toBe("NAVIGATION_FAILED");
    await tool("close_session", { session_id: sessionId });
  });

  it("assert failure returns ASSERTION_FAILED", async () => {
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: baseUrl });
    const r = await tool("assert", { session_id: sessionId, kind: "text", locator: { kind: "role", role: "status" }, expected: "never matches" });
    expect(r.ok).toBe(false);
    expect((r.error as { code: string }).code).toBe("ASSERTION_FAILED");
    await tool("close_session", { session_id: sessionId });
  });

  it("STALE_REF for stale snapshotId", async () => {
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: baseUrl });
    const snap1 = await tool("snapshot", { session_id: sessionId });
    const snapshot1 = (snap1.data as { snapshot: Snapshot }).snapshot;
    const ref = findRef(snapshot1, "textbox", "Username");
    expect(ref).toBeTruthy();
    // 重新 snapshot → 旧 snapshotId 失效
    await tool("snapshot", { session_id: sessionId });
    const r = await tool("type", { session_id: sessionId, locator: { kind: "ref", ref, snapshotId: snapshot1.snapshotId }, text: "x" });
    expect(r.ok).toBe(false);
    expect((r.error as { code: string }).code).toBe("STALE_REF");
    await tool("close_session", { session_id: sessionId });
  });

  it("AMBIGUOUS_LOCATOR for multiple matches", async () => {
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: baseUrl });
    // 2 个 textbox，用 role 无 name → 多命中
    const r = await tool("click", { session_id: sessionId, locator: { kind: "role", role: "textbox" } });
    expect(r.ok).toBe(false);
    expect((r.error as { code: string }).code).toBe("AMBIGUOUS_LOCATOR");
    await tool("close_session", { session_id: sessionId });
  });

  it("NOT_FOUND for zero match", async () => {
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: baseUrl });
    const r = await tool("click", { session_id: sessionId, locator: { kind: "text", text: "definitely-not-here" } });
    expect(r.ok).toBe(false);
    expect((r.error as { code: string }).code).toBe("NOT_FOUND");
    await tool("close_session", { session_id: sessionId });
  });

  it("failure auto-captures screenshot into trace (§9)", async () => {
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: baseUrl });
    const r = await tool("assert", { session_id: sessionId, kind: "text", locator: { kind: "role", role: "status" }, expected: "never" });
    expect(r.ok).toBe(false);
    // 截图按 trace://{sessionId}/{stepRef}/screenshot 索引落 trace
    const screenshotRef = `trace://${sessionId}/${r.traceStepRef}/screenshot`;
    const buf = traceStore.getScreenshot(screenshotRef);
    expect(buf).toBeDefined();
    expect(buf!.length).toBeGreaterThan(0);
    await tool("close_session", { session_id: sessionId });
  });

  it("list_pages/switch_page and get_trace are available", async () => {
    const sessionId = await createSession();
    const pages = await tool("list_pages", { session_id: sessionId });
    expect(pages.ok).toBe(true);
    expect((pages.data as { pages: Array<{ pageId: string }> }).pages).toHaveLength(1);
    const pageId = (pages.data as { pages: Array<{ pageId: string }> }).pages[0]!.pageId;
    const switched = await tool("switch_page", { session_id: sessionId, pageId });
    expect(switched.ok).toBe(true);
    const trace = await tool("get_trace", { session_id: sessionId });
    expect(trace.ok).toBe(true);
    expect(Array.isArray((trace.data as { steps: unknown[] }).steps)).toBe(true);
    await tool("close_session", { session_id: sessionId });
  });

  it("requires explicit authorization for CDP attach", async () => {
    const old = process.env.ALLOW_CDP_ATTACH;
    delete process.env.ALLOW_CDP_ATTACH;
    const r = await tool("create_session", { options: { cdpEndpoint: "http://localhost:9222" } });
    expect(r.ok).toBe(false);
    expect((r.error as { code: string }).code).toBe("UNAUTHORIZED");
    if (old === undefined) delete process.env.ALLOW_CDP_ATTACH; else process.env.ALLOW_CDP_ATTACH = old;
  });

  it("redacts password locator in trace", async () => {
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: baseUrl });
    await tool("type", { session_id: sessionId, locator: { kind: "role", role: "textbox", name: "Password" }, text: "secret" });
    const trace = await tool("get_trace", { session_id: sessionId });
    const steps = (trace.data as { steps: Array<{ tool: string; redacted?: boolean }> }).steps;
    expect(steps.some((step) => step.tool === "type" && step.redacted === true)).toBe(true);
    expect(JSON.stringify(trace)).not.toContain("secret");
    await tool("close_session", { session_id: sessionId });
  });

  it("serves trace:// session resources through MCP readResource", async () => {
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: baseUrl });
    const resource = await client.readResource({ uri: `trace://${sessionId}` });
    const content = resource.contents[0] as { uri: string; text?: string };
    expect(content.uri).toBe(`trace://${sessionId}`);
    expect(JSON.parse(content.text ?? "{}").sessionId).toBe(sessionId);
    await tool("close_session", { session_id: sessionId });
  });

  it("can disable failure screenshots with SCREENSHOT_ON_FAILURE=false", async () => {
    const old = process.env.SCREENSHOT_ON_FAILURE;
    process.env.SCREENSHOT_ON_FAILURE = "false";
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: baseUrl });
    const r = await tool("assert", { session_id: sessionId, kind: "text", locator: { kind: "role", role: "status" }, expected: "never" });
    expect(r.ok).toBe(false);
    const screenshotRef = `trace://${sessionId}/${r.traceStepRef}/screenshot`;
    expect(traceStore.getScreenshot(screenshotRef)).toBeUndefined();
    await tool("close_session", { session_id: sessionId });
    if (old === undefined) delete process.env.SCREENSHOT_ON_FAILURE; else process.env.SCREENSHOT_ON_FAILURE = old;
  });

  it("blocks a private browser subrequest while allowing the page itself", async () => {
    const sessionId = await createSession();
    await tool("navigate", { session_id: sessionId, url: `${baseUrl}subrequest` });
    const r = await tool("assert", { session_id: sessionId, kind: "text", locator: { kind: "role", role: "status" }, expected: "blocked" });
    expect(r.ok).toBe(true);
    await tool("close_session", { session_id: sessionId });
  });
});
