import type { CaseSource } from "@ui-auto-agent/harness";
import type { CliHarnessPort } from "./index.js";

export function runCaseCommand(harness: CliHarnessPort, args: string[]) {
  if (args[0] === "list") return harness.listCases();
  if (args[0] === "validate" && args[1] !== undefined) {
    const sourceIndex = args.indexOf("--source");
    const source = sourceIndex >= 0 ? args[sourceIndex + 1] as CaseSource | undefined : undefined;
    return harness.validateCase(args[1], source);
  }
  if (args[0] === "create") {
    const templateIndex = args.indexOf("--template");
    const nameIndex = args.indexOf("--name");
    if (templateIndex >= 0 && nameIndex >= 0 && args[templateIndex + 1] && args[nameIndex + 1]) {
      return harness.createCase(args[templateIndex + 1]!, args[nameIndex + 1]!);
    }
  }
  throw new Error("usage: case list | case validate <name> [--source case|example|template] | case create --template <name> --name <case>");
}
