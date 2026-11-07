import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createContext } from "../src/context.js";
import { buildServer } from "../src/server.js";

/**
 * M2 Task 5 e2e — 录制生命周期与脚本资源（设计文档 §录制 + MCP 契约）
 * 通过 InMemoryTransport 连接 McpServer，验证 start/stop_recording、
 * session 隔离、get_script/list_scripts 与 script:// 资源读取、schema 错误。
 */

const HTML = `<!DOCTYPE html>
<html><body>
  <input aria-label="Username" type="text">
  <input aria-label="Password" type="password">
  <button id="login">Login</button>
</body></html>`;

let server: Server;
let baseUrl = "";
let mcpServer: McpServer;
let client: Client;
let driver: { dispose(): Promise<void> };
let sessionStore: { dispose(): void };

beforeAll(async () => {
  process.env.URL_ALLOWLIST = "localhost";

  server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/`;

  const created = createContext();
  driver = created.driver;
  sessionStore = created.ctx.sessionStore;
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

describe("mcp-server recording e2e", () => {
  it("start/stop_recording compiles a canonical manual-recording script", async () => {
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
      const data = stopped.data as {
        script_id: string;
        script: { id: string; source: string; inputs: Array<{ name: string; secret: boolean }>; steps: Array<{ id: string; action: { kind: string } }> };
      };
      expect(data.script.source).toBe("manual-recording");
      expect(data.script.steps.length).toBeGreaterThan(0);
      expect(data.script.steps.some((step) => step.action.kind === "type")).toBe(true);
      // password 未输入时不应出现 secret 输入变量；脚本 id 与录制 id 挂钩
      expect(data.script.id).toBe(data.script_id);
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  });

  it("stop_recording without an active recording returns NOT_FOUND", async () => {
    const sessionId = await createSession();
    try {
      await tool("navigate", { session_id: sessionId, url: baseUrl });
      const stopped = await tool("stop_recording", { session_id: sessionId });
      expect(stopped.ok).toBe(false);
      expect((stopped.error as { code: string }).code).toBe("NOT_FOUND");
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  });

  it("keeps recordings isolated per session", async () => {
    const sessionA = await createSession();
    const sessionB = await createSession();
    try {
      await tool("navigate", { session_id: sessionA, url: baseUrl });
      await tool("navigate", { session_id: sessionB, url: baseUrl });

      await tool("start_recording", { session_id: sessionA, name: "flow A" });
      await tool("type", {
        session_id: sessionA,
        locator: { kind: "role", role: "textbox", name: "Username" },
        text: "userA",
      });
      const stoppedA = await tool("stop_recording", { session_id: sessionA });

      // session B 从未开启录制
      const stoppedB = await tool("stop_recording", { session_id: sessionB });
      expect(stoppedB.ok).toBe(false);
      expect((stoppedB.error as { code: string }).code).toBe("NOT_FOUND");

      const dataA = stoppedA.data as { script: { steps: Array<{ id: string }> } };
      expect(dataA.script.steps.length).toBeGreaterThan(0);
    } finally {
      await tool("close_session", { session_id: sessionA });
      await tool("close_session", { session_id: sessionB });
    }
  });

  it("lists scripts and reads them through script:// resources", async () => {
    const sessionId = await createSession();
    try {
      await tool("navigate", { session_id: sessionId, url: baseUrl });
      await tool("start_recording", { session_id: sessionId, name: "resource flow" });
      await tool("type", {
        session_id: sessionId,
        locator: { kind: "role", role: "textbox", name: "Username" },
        text: "demouser",
      });
      const stopped = await tool("stop_recording", { session_id: sessionId });
      const scriptId = (stopped.data as { script_id: string }).script_id;

      const listed = await tool("list_scripts", {});
      expect(listed.ok).toBe(true);
      const scripts = (listed.data as { scripts: Array<{ id: string; name: string; source: string }> }).scripts;
      expect(scripts.some((script) => script.id === scriptId && script.source === "manual-recording")).toBe(true);

      const got = await tool("get_script", { script_id: scriptId });
      expect(got.ok).toBe(true);
      expect((got.data as { uri: string }).uri).toBe(`script://${scriptId}`);

      const resource = await client.readResource({ uri: `script://${scriptId}` });
      const firstContent = resource.contents[0];
      const text = firstContent !== undefined && "text" in firstContent ? firstContent.text : "";
      const parsed = JSON.parse(text) as { id: string; schemaVersion: string };
      expect(parsed.id).toBe(scriptId);
      expect(parsed.schemaVersion).toBe("m2.v1");
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  });

  it("rejects an invalid script payload with INVALID_SCRIPT", async () => {
    const sessionId = await createSession();
    try {
      await tool("navigate", { session_id: sessionId, url: baseUrl });
      await tool("start_recording", { session_id: sessionId, name: "parent flow" });
      await tool("type", {
        session_id: sessionId,
        locator: { kind: "role", role: "textbox", name: "Username" },
        text: "demouser",
      });
      const stopped = await tool("stop_recording", { session_id: sessionId });
      const parentId = (stopped.data as { script_id: string }).script_id;

      // 非法：未知 schema 版本
      const badVersion = await tool("save_script", {
        script: { schemaVersion: "m1.v0", id: "x", name: "x", source: "ai-optimized", startUrl: baseUrl, inputs: [], steps: [], metadata: { warnings: [], parentScriptId: parentId } },
      });
      expect(badVersion.ok).toBe(false);
      expect((badVersion.error as { code: string }).code).toBe("INVALID_SCRIPT");

      // 非法：ref locator 候选
      const badLocator = await tool("save_script", {
        script: {
          schemaVersion: "m2.v1",
          id: "x",
          name: "x",
          source: "ai-optimized",
          startUrl: baseUrl,
          inputs: [],
          steps: [{ id: "s1", action: { kind: "click", target: { candidates: [{ kind: "ref", ref: "r1", snapshotId: "s" }] } } }],
          metadata: { warnings: [], parentScriptId: parentId },
        },
      });
      expect(badLocator.ok).toBe(false);
      expect((badLocator.error as { code: string }).code).toBe("INVALID_SCRIPT");
    } finally {
      await tool("close_session", { session_id: sessionId });
    }
  });
});
