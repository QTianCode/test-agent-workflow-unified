import { describe, expect, it, vi } from "vitest";
import { ToolSchemas } from "../src/tools.js";
import { handleDryRunHarnessFlow } from "../src/handlers.js";

describe("dry_run_flow MCP tool", () => {
  it("accepts case source and returns a human summary in JSON data", async () => {
    expect(ToolSchemas.dry_run_flow.safeParse({ case_name: "fixture-login", source: "example" }).success).toBe(true);
    const dryRunFlow = vi.fn().mockResolvedValue({ schemaVersion: "dry-run.v1", status: "ready", summary: "Case 可执行" });
    const result = await handleDryRunHarnessFlow({ harness: { dryRunFlow } } as never, { case_name: "fixture-login", source: "example" });
    expect(result).toMatchObject({ ok: true, data: { schemaVersion: "dry-run.v1", summary: "Case 可执行" }, summary: "Case 可执行" });
    expect((result.data as { summary: string }).summary).toContain("可执行");
    expect(dryRunFlow).toHaveBeenCalledWith({ caseName: "fixture-login", source: "example" });
  });

  it("keeps frame target on MCP assert requests", () => {
    expect(ToolSchemas.assert.safeParse({ session_id: "s1", kind: "text", locator: { kind: "css", selector: "#order" }, expected: "001", frame: { selector: "iframe#content" } }).success).toBe(true);
  });
});
