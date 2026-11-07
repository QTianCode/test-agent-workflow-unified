import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { runCli } from "@ui-auto-agent/cli";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import type { BatchReport } from "@ui-auto-agent/harness";
import { buildServer, createContext } from "@ui-auto-agent/mcp-server";
import { parseAllowlist } from "@ui-auto-agent/security-policy";
import { HarnessFacade } from "@ui-auto-agent/harness";
import { PlaywrightDriver, WebHarnessDriverAdapter } from "@ui-auto-agent/web-driver";

const workspaceRoot = resolve(import.meta.dirname, "../../..");
const csv = "username,password\ndemouser,demopass\nwrong,bad\ndemouser,demopass\n";
let fixture: FixtureServerHandle;

beforeAll(async () => { fixture = await startFixtureServer(3011); process.env.URL_ALLOWLIST = "localhost"; });
afterAll(async () => { await fixture.close(); });

function summary(report: BatchReport) {
  return { total: report.total, passed: report.passed, failed: report.failed, blocked: report.blocked, skipped: report.skipped, rows: report.rows.map(({ rowNumber, status }) => ({ rowNumber, status })) };
}

describe("CSV batch entrypoints", () => {
  it("continues after a failed row through CLI and MCP and persists readable reports", async () => {
    const csvDirectory = await mkdtemp(join(tmpdir(), "csv-batch-input-"));
    const csvPath = join(csvDirectory, "users.csv");
    await writeFile(csvPath, csv);

    const directDriver = new PlaywrightDriver({ allowlist: parseAllowlist(["localhost"]) });
    const directFacade = new HarnessFacade({ workspaceRoot, reportsRoot: await mkdtemp(join(tmpdir(), "csv-batch-direct-")), driver: new WebHarnessDriverAdapter(directDriver) });
    const directReport = await directFacade.runBatch({ caseName: "fixture-login", source: "example", csvText: csv, csvPath });

    const cliDriver = new PlaywrightDriver({ allowlist: parseAllowlist(["localhost"]) });
    const cliFacade = new HarnessFacade({ workspaceRoot, reportsRoot: await mkdtemp(join(tmpdir(), "csv-batch-cli-")), driver: new WebHarnessDriverAdapter(cliDriver) });
    const cliOutput: string[] = [];
    const cliExit = await runCli(["batch", "run", "fixture-login", "--source", "example", "--csv", csvPath], { harness: cliFacade, write: (value) => cliOutput.push(value) });
    const cliReport = JSON.parse(cliOutput.join("")) as BatchReport;
    const cliReadOutput: string[] = [];
    const cliReadExit = await runCli(["report", "show-batch", cliReport.batchRunId], { harness: cliFacade, write: (value) => cliReadOutput.push(value) });

    const created = createContext({ workspaceRoot, reportsRoot: await mkdtemp(join(tmpdir(), "csv-batch-mcp-")) });
    const server = buildServer(created.ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "csv-batch-e2e", version: "1.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    const started = await client.callTool({ name: "start_batch", arguments: { case_name: "fixture-login", source: "example", csv_text: csv } });
    const startedEnvelope = JSON.parse((started.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")?.text ?? "{}") as { ok: boolean; data: BatchReport };
    const read = await client.callTool({ name: "get_batch_report", arguments: { batch_run_id: startedEnvelope.data.batchRunId } });
    const readEnvelope = JSON.parse((read.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")?.text ?? "{}") as { ok: boolean; data: BatchReport };

    expect(cliExit, cliOutput.join("")).toBe(0);
    expect(cliReadExit).toBe(0);
    expect(summary(cliReport)).toEqual({ total: 3, passed: 2, failed: 1, blocked: 0, skipped: 0, rows: [{ rowNumber: 2, status: "passed" }, { rowNumber: 3, status: "failed" }, { rowNumber: 4, status: "passed" }] });
    expect(summary(cliReport)).toEqual(summary(directReport));
    expect(JSON.parse(cliReadOutput.join(""))).toEqual(cliReport);
    expect(startedEnvelope.ok).toBe(true);
    expect(summary(startedEnvelope.data)).toEqual(summary(cliReport));
    expect(readEnvelope.data).toEqual(startedEnvelope.data);
    expect(JSON.stringify({ directReport, cliReport, mcpReport: startedEnvelope.data })).not.toContain("demopass");

    await client.close(); await server.close(); await created.driver.dispose(); created.ctx.sessionStore.dispose(); await directDriver.dispose(); await cliDriver.dispose();
  }, 60_000);
});
