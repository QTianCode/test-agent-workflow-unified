import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpScriptStore } from "../src/script-store.js";

function script(id: string) {
  return {
    schemaVersion: "m2.v1" as const,
    id,
    name: id,
    source: "manual-recording" as const,
    startUrl: "http://localhost/",
    inputs: [],
    steps: [],
    metadata: { warnings: [] },
  };
}

describe("McpScriptStore", () => {
  it("uses exclusive creation so concurrent writers yield one success and one conflict", async () => {
    const root = await mkdtemp(join(tmpdir(), "mcp-script-store-"));
    const store = new McpScriptStore(root);
    const results = await Promise.allSettled([store.write(script("same-id")), store.write(script("same-id"))]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected").map((result) => result.reason?.message)).toEqual(["CONFLICT"]);
    await expect(readFile(join(root, "data", "scripts", "same-id.json"), "utf8")).resolves.toContain('"id": "same-id"');
  });

  it("does not swallow non-conflict filesystem errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "mcp-script-store-"));
    await writeFile(join(root, "data"), "not-a-directory", "utf8");
    const store = new McpScriptStore(root);
    await expect(store.write(script("valid-id"))).rejects.toMatchObject({ code: expect.stringMatching(/^(?:EEXIST|ENOTDIR)$/) });
  });
});
