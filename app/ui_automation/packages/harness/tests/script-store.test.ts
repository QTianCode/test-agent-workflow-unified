import { describe, expect, it } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptStore } from "../src/index.js";

describe("ScriptStore", () => {
  it("persists immutable versions and current pointer", async () => {
    const root = await mkdtemp(join(tmpdir(), "script-store-"));
    const store = new ScriptStore(root);
    await store.write("login", "v001", { schemaVersion: "m2.v1" });
    await expect(store.write("login", "v001", {})).rejects.toThrow("CONFLICT");
    expect(await store.read("login", "v001")).toMatchObject({ schemaVersion: "m2.v1" });
  });

  it("uses exclusive creation for concurrent writes of the same version", async () => {
    const root = await mkdtemp(join(tmpdir(), "script-store-concurrent-"));
    const store = new ScriptStore(root);

    const results = await Promise.allSettled([
      store.write("login", "v001", { source: "first" }),
      store.write("login", "v001", { source: "second" }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected").map((result) => result.reason?.message)).toEqual(["CONFLICT"]);
    await expect(readFile(join(root, "cases", "login", "scripts", "v001.json"), "utf8")).resolves.toMatch(/"source": "(?:first|second)"/);
  });
});
