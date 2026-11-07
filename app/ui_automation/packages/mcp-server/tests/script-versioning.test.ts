import { describe, expect, it } from "vitest";
import { createContext } from "../src/context.js";
import { handleSaveScript } from "../src/handlers.js";
import type { AutomationScript } from "@ui-auto-agent/automation-script";

function script(overrides: Partial<AutomationScript> = {}): AutomationScript {
  return {
    schemaVersion: "m2.v1",
    id: "optimized-1",
    name: "optimized login",
    source: "ai-optimized",
    startUrl: "http://localhost/",
    inputs: [],
    steps: [{ id: "step-1", action: { kind: "navigate", url: "http://localhost/" } }],
    metadata: { warnings: [], parentScriptId: "original-1", createdAt: "2026-08-18T00:00:00.000Z" },
    ...overrides,
  } as AutomationScript;
}

describe("M2 script versioning", () => {
  it("saves an optimized child without replacing its parent", async () => {
    const { ctx } = createContext();
    ctx.scripts.set("original-1", {
      ...script({ id: "original-1", name: "original", source: "manual-recording", metadata: { warnings: [] } }),
      source: "manual-recording",
      metadata: { warnings: [] },
    } as AutomationScript);

    const result = await handleSaveScript(ctx, { script: script() });

    expect(result.ok).toBe(true);
    expect(ctx.scripts.has("original-1")).toBe(true);
    expect(ctx.scripts.get("optimized-1")?.metadata.parentScriptId).toBe("original-1");
  });

  it("rejects an optimized script whose parent is missing", async () => {
    const { ctx } = createContext();

    const result = await handleSaveScript(ctx, { script: script() });

    expect(result.ok).toBe(false);
    expect((result as { error?: { code: string } }).error?.code).toBe("NOT_FOUND");
  });

  it("rejects overwriting an existing script id", async () => {
    const { ctx } = createContext();
    ctx.scripts.set("original-1", {
      ...script({ id: "original-1", name: "original", source: "manual-recording", metadata: { warnings: [] } }),
      source: "manual-recording",
      metadata: { warnings: [] },
    } as AutomationScript);
    ctx.scripts.set("optimized-1", script());

    const result = await handleSaveScript(ctx, { script: script() });

    expect(result.ok).toBe(false);
    expect((result as { error?: { code: string } }).error?.code).toBe("CONFLICT");
  });
});
