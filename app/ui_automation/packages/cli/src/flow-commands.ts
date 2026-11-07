import { readFile } from "node:fs/promises";
import type { CliHarnessPort } from "./index.js";

function value(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

export async function runFlowCommand(harness: CliHarnessPort, args: string[]) {
  if (args[0] === "dry-run" && args[1] !== undefined) {
    const source = value(args, "--source") as "case" | "example" | undefined;
    if (harness.dryRunFlow === undefined) throw new Error("DRY_RUN_UNAVAILABLE");
    return harness.dryRunFlow({ caseName: args[1], ...(source === undefined ? {} : { source }) });
  }
  if (args[0] === "finish-request") {
    const requestRunId = args[1];
    if (requestRunId === undefined || harness.finishRequest === undefined) throw new Error("usage: flow finish-request <request-run-id> [--status passed|failed|cancelled]");
    return harness.finishRequest(requestRunId, (value(args, "--status") ?? "passed") as "passed" | "failed" | "cancelled");
  }
  if (args[0] !== "run" || args[1] === undefined) throw new Error("usage: flow run <case> [--source case|example] [--input <json-file>|--inputs-json <json>] [--flow-run-id <id>] [--request-run-id <id>] [--agent-model <name>] [--defer-finish]");
  const source = value(args, "--source") as "case" | "example" | undefined;
  const inputsJson = value(args, "--inputs-json");
  const inputPath = value(args, "--input");
  const flowRunId = value(args, "--flow-run-id");
  const requestRunId = value(args, "--request-run-id");
  const agentModel = value(args, "--agent-model");
  const deferFinish = args.includes("--defer-finish") ? true : undefined;
  const serializedInputs = inputsJson ?? (inputPath === undefined ? undefined : await readFile(inputPath, "utf8"));
  return harness.runFlow({
    caseName: args[1],
    ...(source === undefined ? {} : { source }),
    inputs: serializedInputs === undefined ? {} : JSON.parse(serializedInputs) as Record<string, string>,
    ...(flowRunId === undefined ? {} : { flowRunId }),
    ...(requestRunId === undefined ? {} : { requestRunId }),
    ...(agentModel === undefined ? {} : { agentModel }),
    ...(deferFinish === undefined ? {} : { deferFinish }),
  });
}
