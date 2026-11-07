import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawnMcpClient } from "@ui-auto-agent/mcp-client";

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MCP_ENTRY = path.join(PACKAGE_DIR, "dist", "src", "index.js");

const HTML = `<!doctype html>
<html><body>
  <button aria-label="Login" id="login">Login</button>
  <div role="status" id="status">logged out</div>
  <script>
    document.querySelector("#login").addEventListener("click", () => {
      document.querySelector("#status").textContent = "logged in";
    });
  </script>
</body></html>`;

interface JsonToolResult {
  ok?: boolean;
  data?: {
    session_id?: string;
    steps?: unknown[];
  };
}

function asJsonToolResult(result: unknown): JsonToolResult {
  assert.ok(typeof result === "object" && result !== null, "MCP tool returned a non-object result");
  assert.ok("content" in result && Array.isArray(result.content), "MCP tool result has no content array");
  const textItem = result.content.find(
    (item: unknown): item is { type: "text"; text: string } =>
      typeof item === "object" &&
      item !== null &&
      "type" in item &&
      item.type === "text" &&
      "text" in item &&
      typeof item.text === "string",
  );
  const text = textItem?.text;
  assert.ok(text, "MCP tool did not return a JSON text content block");
  return JSON.parse(text) as JsonToolResult;
}

async function main(): Promise<void> {
  const fixtureServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(HTML);
  });
  await new Promise<void>((resolve) => fixtureServer.listen(0, "127.0.0.1", resolve));

  const address = fixtureServer.address();
  assert.ok(address && typeof address === "object", "fixture server did not bind to a port");
  const fixtureUrl = `http://localhost:${address.port}/`;
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const client = spawnMcpClient({
    command: process.execPath,
    args: [MCP_ENTRY],
    cwd: PACKAGE_DIR,
    env: {
      ...env,
      URL_ALLOWLIST: "localhost",
      SCREENSHOT_ON_FAILURE: "false",
    },
    timeoutMs: 30_000,
  });

  try {
    await client.initialize();

    const tools = await client.listTools();
    assert.ok(tools.tools.some((tool) => tool.name === "navigate"), "navigate tool missing");
    assert.ok(tools.tools.some((tool) => tool.name === "get_trace"), "get_trace tool missing");

    const guide = await client.readResource("skill://ui-auto-agent/guide");
    assert.ok(guide.contents.length > 0, "skill resource is empty");

    const call = async (name: string, args: Record<string, unknown> = {}): Promise<JsonToolResult> =>
      asJsonToolResult(await client.callTool(name, args));

    const created = call("create_session");
    const session = await created;
    assert.equal(session.ok, true, "create_session failed");
    const sessionId = session.data?.session_id;
    assert.ok(sessionId, "create_session did not return session_id");

    assert.equal((await call("navigate", { session_id: sessionId, url: fixtureUrl })).ok, true);
    assert.equal((await call("snapshot", { session_id: sessionId })).ok, true);
    const readText = await call("read_text", {
      session_id: sessionId,
      locator: { kind: "role", role: "status" },
    });
    assert.equal(readText.ok, true, "read_text failed");
    assert.equal((readText.data as { value?: string } | undefined)?.value, "logged out");
    assert.equal(
      (
        await call("click", {
          session_id: sessionId,
          locator: { kind: "role", role: "button", name: "Login" },
        })
      ).ok,
      true,
    );
    const screenshot = await client.callTool("screenshot", { session_id: sessionId });
    assert.ok(screenshot.content.some((item) => item.type === "image"), "screenshot did not return image content");
    assert.ok(screenshot.content.some((item) => item.type === "text"), "screenshot did not return text content");
    assert.equal(
      (
        await call("assert", {
          session_id: sessionId,
          kind: "text",
          locator: { kind: "role", role: "status" },
          expected: "logged in",
        })
      ).ok,
      true,
    );

    const trace = await call("get_trace", { session_id: sessionId });
    assert.ok((trace.data?.steps?.length ?? 0) >= 4, "trace did not record the smoke flow");
    const traceResource = await client.readResource(`trace://${sessionId}`);
    assert.ok(traceResource.contents.length > 0, "trace resource is empty");

    assert.equal((await call("close_session", { session_id: sessionId })).ok, true);
    const missingTool = await client.callTool("missing_tool", {});
    assert.equal(missingTool.isError, true, "error tool did not return isError content");
    console.log("stdio smoke passed");
  } finally {
    await client.close().catch(() => undefined);
    await new Promise<void>((resolve) => fixtureServer.close(() => resolve()));
  }
}

main().catch((error: unknown) => {
  console.error("stdio smoke failed:", error);
  process.exitCode = 1;
});
