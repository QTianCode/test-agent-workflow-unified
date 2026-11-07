import { describe, expect, it } from "vitest";
import { runReportCommand } from "../src/report-commands.js";

describe("report archive commands", () => {
  it("passes check-archive through", async () => {
    const harness = { checkArchive: async () => ({ looseFiles: [] }) } as any;
    await expect(runReportCommand(harness, ["check-archive"])).resolves.toEqual({ looseFiles: [] });
  });
  it("defaults migrate-legacy to dry-run and requires --apply for writes", async () => {
    const calls: any[] = [];
    const harness = { migrateLegacy: async (options: unknown) => { calls.push(options); return options; } } as any;
    await runReportCommand(harness, ["migrate-legacy", "--migration-run-id", "m-1"]);
    await runReportCommand(harness, ["migrate-legacy", "--apply", "--migration-run-id", "m-2"]);
    expect(calls).toEqual([{ migrationRunId: "m-1", dryRun: true }, { migrationRunId: "m-2", dryRun: false }]);
  });
});
