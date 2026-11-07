import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { runCli } from "@ui-auto-agent/cli";
import { HarnessFacade, type FlowReport } from "@ui-auto-agent/harness";
import { buildServer, createContext } from "@ui-auto-agent/mcp-server";
import { parseAllowlist } from "@ui-auto-agent/security-policy";
import { PlaywrightDriver, WebHarnessDriverAdapter } from "@ui-auto-agent/web-driver";
import { loadTest34Environment } from "../src/test34-env.js";

const workspaceRoot = resolve(import.meta.dirname, "../../..");
const { phone, password } = loadTest34Environment(join(workspaceRoot, ".env.test34.local"));
const enabled = Boolean(phone && password);
const acceptanceRuns = Number.parseInt(process.env.TEST34_ACCEPTANCE_RUNS ?? "3", 10);
const reportRoots: string[] = [];

async function reportsRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  reportRoots.push(root);
  return root;
}

function reportShape(report: FlowReport) {
  return {
    schemaVersion: report.schemaVersion,
    caseName: report.caseName,
    scriptVersion: report.scriptVersion,
    status: report.status,
    stepStatuses: report.steps.map((step) => [step.id, step.status]),
    assertionStatuses: report.assertions.map((assertion) => assertion.status),
  };
}

function safeReportSummary(report: FlowReport): string {
  const secrets = [phone, password].filter((value): value is string => Boolean(value));
  const redact = (value: string): string => secrets.reduce(
    (result, secret) => result.replaceAll(secret, "[REDACTED]"),
    value,
  );
  const summarize = (entry: FlowReport["steps"][number]) => ({
    id: entry.id,
    status: entry.status,
    ...(entry.error === undefined ? {} : {
      error: { code: entry.error.code, message: redact(entry.error.message) },
    }),
  });
  return JSON.stringify({
    status: report.status,
    steps: report.steps.map(summarize),
    assertions: report.assertions.map(summarize),
  });
}

function assertSafe(report: FlowReport): void {
  if (report.status !== "passed") throw new Error(`Flow failed: ${safeReportSummary(report)}`);
  expect(report).toMatchObject({
    schemaVersion: "flow-report.v2",
    caseName: "test34-admin-login",
    scriptVersion: "v003",
    status: "passed",
  });
  expect(report.steps.every((step) => step.status === "passed")).toBe(true);
  expect(report.assertions.every((assertion) => assertion.status === "passed")).toBe(true);
  expect(JSON.stringify(report)).not.toContain(password);
}

afterEach(async () => {
  for (const root of reportRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe.skipIf(!enabled)("test34-admin real entrypoint acceptance", () => {
  it("runs Harness, CLI and MCP three times with equivalent redacted reports", async () => {
    const inputs = { phone: phone!, password: password! };
    const allowlist = parseAllowlist(["test34-admin.rrzuji.com"]);
    const originalAllowlist = process.env.URL_ALLOWLIST;
    process.env.URL_ALLOWLIST = "test34-admin.rrzuji.com";

    const directDriver = new PlaywrightDriver({ allowlist });
    const cliDriver = new PlaywrightDriver({ allowlist });
    const directFacade = new HarnessFacade({
      workspaceRoot,
      reportsRoot: await reportsRoot("test34-harness-"),
      driver: new WebHarnessDriverAdapter(directDriver),
    });
    const cliFacade = new HarnessFacade({
      workspaceRoot,
      reportsRoot: await reportsRoot("test34-cli-"),
      driver: new WebHarnessDriverAdapter(cliDriver),
    });
    const created = createContext({ workspaceRoot, reportsRoot: await reportsRoot("test34-mcp-") });
    const mcpServer = buildServer(created.ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test34-real-acceptance", version: "1.0.0" });

    try {
      await Promise.all([client.connect(clientTransport), mcpServer.connect(serverTransport)]);
      const baseline: ReturnType<typeof reportShape>[] = [];

      for (let run = 1; run <= acceptanceRuns; run += 1) {
        const directReport = await directFacade.runFlow({
          caseName: "test34-admin-login",
          source: "example",
          inputs,
          flowRunId: `test34-harness-${run}`,
        });
        assertSafe(directReport);
        baseline.push(reportShape(directReport));

        const output: string[] = [];
        const exitCode = await runCli([
          "flow", "run", "test34-admin-login", "--source", "example",
          "--inputs-json", JSON.stringify(inputs), "--flow-run-id", `test34-cli-${run}`,
        ], { harness: cliFacade, write: (value) => output.push(value) });
        expect(exitCode).toBe(0);
        const cliReport = JSON.parse(output.join("")) as FlowReport;
        assertSafe(cliReport);
        expect(reportShape(cliReport)).toEqual(reportShape(directReport));

        const result = await client.callTool({
          name: "start_flow",
          arguments: {
            case_name: "test34-admin-login",
            source: "example",
            inputs,
            flow_run_id: `test34-mcp-${run}`,
          },
        });
        const content = result.content as Array<{ type: string; text?: string }>;
        const envelope = JSON.parse(content.find((item) => item.type === "text")?.text ?? "{}") as { ok: boolean; data?: FlowReport; error?: unknown };
        if (!envelope.ok || envelope.data === undefined) throw new Error(`MCP start_flow failed: ${JSON.stringify(envelope.error)}`);
        assertSafe(envelope.data);
        expect(reportShape(envelope.data)).toEqual(reportShape(directReport));
      }

      expect(baseline).toHaveLength(acceptanceRuns);
      expect(baseline.every((report) => report.status === "passed")).toBe(true);
      for (const root of reportRoots) {
        for (let run = 1; run <= acceptanceRuns; run += 1) {
          const entries = [
            join(root, `test34-harness-${run}`, "report.json"),
            join(root, `test34-cli-${run}`, "report.json"),
            join(root, `test34-mcp-${run}`, "report.json"),
          ];
          for (const path of entries) {
            try { expect(await readFile(path, "utf8")).not.toContain(password); } catch (error) {
              if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) throw error;
            }
          }
        }
      }
    } finally {
      await client.close();
      await mcpServer.close();
      await created.driver.dispose();
      created.ctx.sessionStore.dispose();
      await directDriver.dispose();
      await cliDriver.dispose();
      if (originalAllowlist === undefined) delete process.env.URL_ALLOWLIST;
      else process.env.URL_ALLOWLIST = originalAllowlist;
    }
  }, 180_000);
});
