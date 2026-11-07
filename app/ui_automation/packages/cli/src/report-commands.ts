import type { CliHarnessPort } from "./index.js";

export function runReportCommand(harness: CliHarnessPort, args: string[]) {
  if (args[0] === "clean") {
    if (harness.cleanReports === undefined) throw new Error("REPORT_CLEAN_UNAVAILABLE");
    const beforeIndex = args.indexOf("--before");
    const raw = beforeIndex >= 0 ? args[beforeIndex + 1] : undefined;
    if (raw === undefined) throw new Error("usage: report clean --before <date>");
    const before = new Date(raw);
    if (Number.isNaN(before.getTime())) throw new Error(`invalid date: ${raw}`);
    return harness.cleanReports(before);
  }
  if (args[0] === "check-archive") {
    if (harness.checkArchive === undefined) throw new Error("REPORT_ARCHIVE_UNAVAILABLE");
    return harness.checkArchive();
  }
  if (args[0] === "migrate-legacy") {
    if (harness.migrateLegacy === undefined) throw new Error("REPORT_ARCHIVE_UNAVAILABLE");
    const migrationIndex = args.indexOf("--migration-run-id");
    const migrationRunId = migrationIndex >= 0 ? args[migrationIndex + 1] : undefined;
    return harness.migrateLegacy({ ...(migrationRunId === undefined ? {} : { migrationRunId }), dryRun: !args.includes("--apply") });
  }
  if (args[0] === "show-batch" && args[1] !== undefined) {
    if (harness.getBatchReport === undefined) throw new Error("BATCH_REPORT_UNAVAILABLE");
    return harness.getBatchReport(args[1]);
  }
  if (args[0] !== "show" || args[1] === undefined) throw new Error("usage: report show <flow-run-id> | report show-batch <batch-run-id>");
  return harness.getFlowReport(args[1]);
}
