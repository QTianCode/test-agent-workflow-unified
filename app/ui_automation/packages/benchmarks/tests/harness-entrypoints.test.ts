import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import { HarnessFacade, type FlowReport } from "@ui-auto-agent/harness";
import { runCli } from "@ui-auto-agent/cli";
import { buildServer, createContext } from "@ui-auto-agent/mcp-server";
import { parseAllowlist } from "@ui-auto-agent/security-policy";
import { PlaywrightDriver, WebHarnessDriverAdapter } from "@ui-auto-agent/web-driver";

const workspaceRoot = resolve(import.meta.dirname, "../../..");
const inputs = { username: "demouser", password: "demopass" };
let fixture: FixtureServerHandle;

beforeAll(async () => { fixture = await startFixtureServer(3011); });
afterAll(async () => { await fixture.close(); });

function shape(report: FlowReport) {
  return {
    schemaVersion: report.schemaVersion,
    caseName: report.caseName,
    scriptVersion: report.scriptVersion,
    status: report.status,
    inputs: report.inputs,
    steps: report.steps.map(({ id, status, annotation }) => ({ id, status, annotation })),
    assertions: report.assertions.map(({ id, status, annotation }) => ({ id, status, annotation })),
  };
}

describe("Harness entrypoint acceptance", () => {
  it("produces equivalent fixture-login reports through Harness, CLI and MCP", async () => {
    process.env.URL_ALLOWLIST = "localhost";
    const directDriver = new PlaywrightDriver({ allowlist: parseAllowlist(["localhost"]) });
    const direct = new HarnessFacade({ workspaceRoot, reportsRoot: await mkdtemp(join(tmpdir(), "harness-direct-")), driver: new WebHarnessDriverAdapter(directDriver) });
    const directReport = await direct.runFlow({ caseName: "fixture-login", source: "example", inputs, flowRunId: "direct-flow" });

    const cliDriver = new PlaywrightDriver({ allowlist: parseAllowlist(["localhost"]) });
    const cliFacade = new HarnessFacade({ workspaceRoot, reportsRoot: await mkdtemp(join(tmpdir(), "harness-cli-")), driver: new WebHarnessDriverAdapter(cliDriver) });
    const cliOutput: string[] = [];
    const cliExit = await runCli(["flow", "run", "fixture-login", "--source", "example", "--inputs-json", JSON.stringify(inputs), "--flow-run-id", "cli-flow"], { harness: cliFacade, write: (value) => cliOutput.push(value) });
    const cliReport = JSON.parse(cliOutput.join("")) as FlowReport;

    const created = createContext({ workspaceRoot, reportsRoot: await mkdtemp(join(tmpdir(), "harness-mcp-")) });
    const mcpServer = buildServer(created.ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "harness-acceptance", version: "1.0.0" });
    await Promise.all([client.connect(clientTransport), mcpServer.connect(serverTransport)]);
    const result = await client.callTool({ name: "start_flow", arguments: { case_name: "fixture-login", source: "example", inputs, flow_run_id: "mcp-flow" } });
    const content = result.content as Array<{ type: string; text?: string }>;
    const envelope = JSON.parse(content.find((item) => item.type === "text")?.text ?? "{}") as { ok: boolean; data: FlowReport };

    expect(cliExit).toBe(0);
    if (!envelope.ok) throw new Error(`MCP start_flow failed: ${JSON.stringify(envelope)}`);
    expect(shape(cliReport)).toEqual(shape(directReport));
    expect(shape(envelope.data)).toEqual(shape(directReport));
    expect(JSON.stringify({ directReport, cliReport, mcpReport: envelope.data })).not.toContain(inputs.password);

    await client.close();
    await mcpServer.close();
    await created.driver.dispose();
    created.ctx.sessionStore.dispose();
    await directDriver.dispose();
    await cliDriver.dispose();
  }, 60_000);
});
