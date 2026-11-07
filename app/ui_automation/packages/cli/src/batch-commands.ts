import { readFile } from "node:fs/promises";
import type { CliHarnessPort } from "./index.js";
function value(args: string[], flag: string): string | undefined { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; }

function selectedRows(args: string[]): number[] | undefined {
  const selected = new Set<number>();
  const single = value(args, "--row");
  if (single !== undefined) selected.add(parseRow(single));
  const ranges = value(args, "--rows");
  for (const part of ranges?.split(",") ?? []) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (match === null) throw new Error(`invalid row selection: ${part}`);
    const start = parseRow(match[1]!); const end = parseRow(match[2] ?? match[1]!);
    if (end < start) throw new Error(`invalid row range: ${part}`);
    for (let row = start; row <= end; row += 1) selected.add(row);
  }
  return selected.size === 0 ? undefined : [...selected].sort((left, right) => left - right);
}

function parseRow(raw: string): number {
  const row = Number(raw);
  if (!Number.isInteger(row) || row < 2) throw new Error(`invalid CSV row: ${raw}`);
  return row;
}

export async function runBatchCommand(harness: CliHarnessPort, args: string[]) {
  if (args[0] !== "run" || args[1] === undefined) throw new Error("usage: batch run <case> --csv <path>");
  if (harness.runBatch === undefined) throw new Error("BATCH_UNAVAILABLE");
  const csvPath = value(args, "--csv"); if (csvPath === undefined) throw new Error("--csv is required");
  const source = value(args, "--source");
  if (source !== undefined && source !== "case" && source !== "example") throw new Error(`invalid source: ${source}`);
  const rowNumbers = selectedRows(args);
  return harness.runBatch({
    caseName: args[1],
    ...(source === undefined ? {} : { source }),
    csvText: await readFile(csvPath, "utf8"),
    csvPath,
    ...(rowNumbers === undefined ? {} : { rowNumbers }),
    stopOnError: args.includes("--stop-on-error"),
    rejectSecretsInCsv: args.includes("--reject-secrets-in-csv"),
    copyInputArtifact: args.includes("--copy-input-artifact"),
  });
}
