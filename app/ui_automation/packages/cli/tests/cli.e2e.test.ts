import { describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli, type CliHarnessPort } from "../src/index.js";
import { renderFeatureMenu } from "../src/guide-command.js";

function harness(): CliHarnessPort {
  const report = { schemaVersion: "flow-report.v2", flowRunId: "cli-flow", status: "passed" };
  return {
    listCases: vi.fn().mockResolvedValue({ templates: ["blank-case"], examples: ["fixture-login"], cases: [] }),
    validateCase: vi.fn().mockResolvedValue({ name: "fixture-login", schemaVersion: "case.v1" }),
    createCase: vi.fn().mockResolvedValue({ name: "login-copy", schemaVersion: "case.v1" }),
    runFlow: vi.fn().mockResolvedValue(report),
    getFlowReport: vi.fn().mockResolvedValue(report),
    runBatch: vi.fn().mockResolvedValue({ schemaVersion: "batch-report.v2", batchRunId: "batch-1", total: 1 }),
    getBatchReport: vi.fn().mockResolvedValue({ schemaVersion: "batch-report.v2", batchRunId: "batch-1", total: 1 }),
    cleanReports: vi.fn().mockResolvedValue({ removed: ["old-batch"], skipped: ["active-batch"] }),
    dryRunFlow: vi.fn().mockResolvedValue({ schemaVersion: "dry-run.v1", caseName: "fixture-login", status: "ready", summary: "Case 可执行" }),
  };
}

async function command(args: string[], facade = harness()) {
  const output: string[] = [];
  const exitCode = await runCli(args, { harness: facade, write: (value) => output.push(value) });
  return { exitCode, result: JSON.parse(output.join("")) as Record<string, unknown>, facade };
}

describe("CLI adapter", () => {
  it("renders a concise feature menu and JSON form", () => {
    const menu = {
      schemaVersion: "feature-menu.v1" as const,
      status: "ready" as const,
      summary: "环境检查已通过，当前项目支持 Web/Chromium 自动化。",
      recommendedFeature: "run_case" as const,
      features: [{ id: "run_case" as const, title: "执行已有自动化 Case", description: "运行 Case", available: true as const, recommended: true }],
      limitations: ["桌面端和移动端尚未支持"],
      vision: { builtInModelConfigured: false, reminder: "尚未配置内置视觉模型" },
      caseSummary: { templates: 1, examples: 1, cases: 0 },
      environment: {
        workspaceRoot: "C:/workspace",
        checkedPaths: {
          workspaceRoot: "C:/workspace",
          playwrightManifestPath: "C:/workspace/packages/web-driver/package.json",
          playwrightPackagePath: "C:/workspace/packages/web-driver/node_modules/playwright/package.json",
          browserPath: "C:/workspace/browsers",
          distPath: "C:/workspace/packages/mcp-server/dist/src/index.js",
          configPath: "C:/workspace/ui-auto-agent.config.yaml",
        },
        status: "ready" as const,
        checks: { node: true, pnpm: true, chromium: true, dist: true },
        installCommands: [],
        visionProviderConfigured: false,
        warnings: [],
      },
    };
    expect(renderFeatureMenu(menu, false)).toContain("请选择要使用的功能");
    expect(renderFeatureMenu(menu, false)).toContain("视觉提醒：尚未配置内置视觉模型");
    expect(renderFeatureMenu(menu, true)).toContain('"schemaVersion": "feature-menu.v1"');
  });

  it("lists and validates cases through Harness", async () => {
    await expect(command(["case", "list"])).resolves.toMatchObject({ exitCode: 0, result: { examples: ["fixture-login"] } });
    await expect(command(["case", "validate", "fixture-login", "--source", "example"])).resolves.toMatchObject({ exitCode: 0, result: { name: "fixture-login" } });
  });

  it("runs a flow and reads the same report model", async () => {
    const facade = harness();
    const input = JSON.stringify({ username: "fixture-user", password: "fixture-secret" });
    const run = await command(["flow", "run", "fixture-login", "--source", "example", "--inputs-json", input, "--flow-run-id", "cli-flow"], facade);
    expect(run).toMatchObject({ exitCode: 0, result: { schemaVersion: "flow-report.v2", flowRunId: "cli-flow", status: "passed" } });
    expect(facade.runFlow).toHaveBeenCalledWith({ caseName: "fixture-login", source: "example", inputs: { username: "fixture-user", password: "fixture-secret" }, flowRunId: "cli-flow" });
    await expect(command(["report", "show", "cli-flow"], facade)).resolves.toMatchObject({ exitCode: 0, result: { flowRunId: "cli-flow" } });
  });

  it("runs a read-only flow dry-run with a source", async () => {
    const facade = harness();
    const run = await command(["flow", "dry-run", "fixture-login", "--source", "example"], facade);
    expect(run.exitCode).toBe(0);
    expect(run.result).toMatchObject({ schemaVersion: "dry-run.v1", status: "ready" });
    expect(facade.dryRunFlow).toHaveBeenCalledWith({ caseName: "fixture-login", source: "example" });
    expect(facade.runFlow).not.toHaveBeenCalled();
  });

  it("reads flow inputs from a JSON file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cli-input-"));
    const inputPath = join(directory, "inputs.json");
    await writeFile(inputPath, JSON.stringify({ username: "fixture-user", password: "fixture-secret" }));
    const facade = harness();

    const run = await command(["flow", "run", "fixture-login", "--source", "example", "--input", inputPath], facade);

    expect(run.exitCode).toBe(0);
    expect(facade.runFlow).toHaveBeenCalledWith(expect.objectContaining({ inputs: { username: "fixture-user", password: "fixture-secret" } }));
  });

  it("runs selected CSV rows with batch safety options", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cli-batch-"));
    const csvPath = join(directory, "users.csv");
    await writeFile(csvPath, "username,password\none,secret\ntwo,secret\nthree,secret\n");
    const facade = harness();

    const run = await command(["batch", "run", "csv-login", "--source", "example", "--csv", csvPath, "--row", "2", "--rows", "4-5,7", "--stop-on-error", "--reject-secrets-in-csv", "--copy-input-artifact"], facade);

    expect(run.exitCode).toBe(0);
    expect(facade.runBatch).toHaveBeenCalledWith({
      caseName: "csv-login",
      source: "example",
      csvText: expect.stringContaining("username,password"),
      csvPath,
      rowNumbers: [2, 4, 5, 7],
      stopOnError: true,
      rejectSecretsInCsv: true,
      copyInputArtifact: true,
    });
  });

  it("reads a batch report without running a batch", async () => {
    const facade = harness();
    await expect(command(["report", "show-batch", "batch-1"], facade)).resolves.toMatchObject({ exitCode: 0, result: { batchRunId: "batch-1" } });
    expect(facade.runBatch).not.toHaveBeenCalled();
  });

  it("includes structured preflight evidence in doctor JSON", async () => {
    const run = await command(["doctor"], harness());
    expect(run.exitCode).toBe(0);
    expect(run.result).toEqual(expect.objectContaining({
      status: expect.any(String),
      workspaceRoot: expect.any(String),
      checkedPaths: expect.any(Object),
    }));
  });

  it("cleans complete report roots before the cutoff", async () => {
    const facade = harness();
    const result = await command(["report", "clean", "--before", "2026-08-01T00:00:00.000Z"], facade);
    expect(result).toMatchObject({ exitCode: 0, result: { removed: ["old-batch"] } });
    expect(facade.cleanReports).toHaveBeenCalledWith(new Date("2026-08-01T00:00:00.000Z"));
  });
});
