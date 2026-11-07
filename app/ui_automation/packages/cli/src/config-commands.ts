import { evaluateEnvironment } from "@ui-auto-agent/harness";
import type { CliHarnessPort } from "./index.js";
export async function runConfigCommand(_harness: CliHarnessPort, args: string[], workspaceRoot: string) {
  if (args[0] !== "doctor") throw new Error("usage: config doctor [--json]");
  return evaluateEnvironment({ workspaceRoot });
}
