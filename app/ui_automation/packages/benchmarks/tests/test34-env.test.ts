import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadTest34Environment } from "../src/test34-env.js";

describe("loadTest34Environment", () => {
  it("loads test34 credentials from a local env file", async () => {
    const root = await mkdtemp(join(tmpdir(), "test34-env-"));
    const path = join(root, ".env.test34.local");
    await writeFile(path, "TEST34_ADMIN_PHONE=fixture-phone\nTEST34_ADMIN_PASSWORD='fixture-password'\n");

    expect(loadTest34Environment(path, {})).toEqual({ phone: "fixture-phone", password: "fixture-password" });
  });

  it("prefers explicit process environment values", async () => {
    const root = await mkdtemp(join(tmpdir(), "test34-env-"));
    const path = join(root, ".env.test34.local");
    await writeFile(path, "TEST34_ADMIN_PHONE=file-phone\nTEST34_ADMIN_PASSWORD=file-password\n");

    expect(loadTest34Environment(path, {
      TEST34_ADMIN_PHONE: "environment-phone",
      TEST34_ADMIN_PASSWORD: "environment-password",
    })).toEqual({ phone: "environment-phone", password: "environment-password" });
  });
});
