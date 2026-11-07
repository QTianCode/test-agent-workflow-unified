#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { buildFeatureMenu, createConfiguredVisionProviderFromFile, evaluateEnvironment, HarnessFacade, resolveWorkspaceRoot, type CaseDefinition, type CaseSource, type FlowReport } from "@ui-auto-agent/harness";
import { resolveAllowlist } from "@ui-auto-agent/security-policy";
import { PlaywrightDriver, WebHarnessDriverAdapter } from "@ui-auto-agent/web-driver";
import { runCaseCommand } from "./case-commands.js";
import { runFlowCommand } from "./flow-commands.js";
import { runReportCommand } from "./report-commands.js";
import { runVisionCommand } from "./vision-commands.js";
import { runBatchCommand } from "./batch-commands.js";
import { runConfigCommand } from "./config-commands.js";
import { runGuideCommand } from "./guide-command.js";

export interface CliHarnessPort {
  listCases(): Promise<{ templates: string[]; examples: string[]; cases: string[] }>;
  validateCase(name: string, source?: CaseSource): Promise<CaseDefinition>;
  createCase(templateName: string, caseName: string): Promise<CaseDefinition>;
  runFlow(options: { caseName: string; source?: "case" | "example"; inputs: Record<string, string>; flowRunId?: string; requestRunId?: string; agentModel?: string; deferFinish?: boolean }): Promise<FlowReport>;
  finishRequest?(requestRunId: string, status?: "passed" | "failed" | "cancelled"): Promise<void>;
  dryRunFlow?(options: { caseName: string; source?: "case" | "example" }): Promise<import("@ui-auto-agent/harness").DryRunResult>;
  getFlowReport(flowRunId: string): Promise<FlowReport>;
  submitVisualCandidate?(options: { flowRunId: string; stepId: string; candidate: { x: number; y: number; kind?: "box" | "point"; width?: number; height?: number }; confidence?: number; reason?: string; confirmed?: boolean }): Promise<{ status: "accepted" | "confirmation-required" }>;
  runBatch?(options: { caseName: string; source?: "case" | "example"; csvText: string; csvPath?: string; rowNumbers?: number[]; stopOnError?: boolean; rejectSecretsInCsv?: boolean; copyInputArtifact?: boolean }): Promise<unknown>;
  getBatchReport?(batchRunId: string): Promise<unknown>;
  cleanReports?(before: Date): Promise<{ removed: string[]; skipped: string[] }>;
  checkArchive?(): Promise<unknown>;
  migrateLegacy?(options: { migrationRunId?: string; dryRun?: boolean }): Promise<unknown>;
  getFeatureMenu?(): Promise<import("@ui-auto-agent/harness").HarnessFeatureMenu>;
}

export async function runCli(args: string[], options: { harness: CliHarnessPort; write: (value: string) => void; workspaceRoot?: string }): Promise<number> {
  try {
    const rootResult = options.workspaceRoot === undefined
      ? resolveWorkspaceRoot()
      : resolveWorkspaceRoot({ workspaceRoot: options.workspaceRoot });
    if (!rootResult.ok) throw new Error(rootResult.error.message);
    const workspaceRoot = rootResult.workspaceRoot;
    if (args[0] === "guide") {
      if (options.harness.getFeatureMenu === undefined) throw new Error("GUIDE_UNAVAILABLE");
      options.write(runGuideCommand(await options.harness.getFeatureMenu(), args.slice(1)));
      return 0;
    }
    const result = args[0] === "case"
      ? await runCaseCommand(options.harness, args.slice(1))
      : args[0] === "batch"
        ? await runBatchCommand(options.harness, args.slice(1))
      : args[0] === "config"
        ? await runConfigCommand(options.harness, args.slice(1), workspaceRoot)
      : args[0] === "doctor"
        ? await runConfigCommand(options.harness, ["doctor", ...args.slice(1)], workspaceRoot)
      : args[0] === "flow"
        ? (args[1] === "visual-request" || args[1] === "submit-visual"
          ? await runVisionCommand(options.harness, args.slice(1))
          : await runFlowCommand(options.harness, args.slice(1)))
        : args[0] === "report"
          ? await runReportCommand(options.harness, args.slice(1))
          : (() => { throw new Error("usage: ui-auto-agent <case|batch|config|doctor|flow|report> ..."); })();
    options.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    options.write(`${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`);
    return 1;
  }
}

async function main(): Promise<void> {
  // URL_ALLOWLIST 是额外域名；默认 profile 与 MCP 入口保持一致，始终允许本地 fixture 与 rrzuji.com 子域名。
  const allowlist = resolveAllowlist(process.env.URL_ALLOWLIST);
  const driver = new PlaywrightDriver({ allowlist });
  const rootResult = resolveWorkspaceRoot();
  if (!rootResult.ok) throw new Error(rootResult.error.message);
  const workspaceRoot = rootResult.workspaceRoot;
  const visionProvider = createConfiguredVisionProviderFromFile(workspaceRoot);
  const harness = new HarnessFacade({ workspaceRoot, driver: new WebHarnessDriverAdapter(driver), reportsRoot: resolve(workspaceRoot, "reports"), ...(visionProvider === undefined ? {} : { visionProvider }) });
  const cliPort: CliHarnessPort = Object.assign(harness, {
    checkArchive: () => harness.archiveStore.checkArchive(),
    migrateLegacy: (options: { migrationRunId?: string; dryRun?: boolean }) => harness.archiveStore.migrateLegacy(options),
    getFeatureMenu: async () => {
      const cases = await harness.listCases();
      const environment = await evaluateEnvironment({ workspaceRoot });
      return buildFeatureMenu({
        environment,
        capabilities: { platform: "web", actions: driver.capabilities.core, assertions: [], observations: ["snapshot", "screenshot"] },
        caseSummary: { templates: cases.templates.length, examples: cases.examples.length, cases: cases.cases.length },
        adapter: { recording: true, replay: true, batch: true, visualRecovery: true },
        vision: { builtInModelConfigured: environment.visionProviderConfigured, ...(environment.warnings[0] === undefined ? {} : { reminder: environment.warnings[0] }) },
      });
    },
  });
  try {
    if (process.argv[2] === "guide") {
      process.stdout.write(runGuideCommand(await cliPort.getFeatureMenu!(), process.argv.slice(3)));
      process.exitCode = 0;
    } else {
      process.exitCode = await runCli(process.argv.slice(2), { harness: cliPort, workspaceRoot, write: (value) => process.stdout.write(value) });
    }
  } finally {
    await driver.dispose();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) void main();
