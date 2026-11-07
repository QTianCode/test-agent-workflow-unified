import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import { PlaywrightDriver } from "../src/index.js";

let fixture: FixtureServerHandle;
let driver: PlaywrightDriver;
let allowedDirectory: string;
let outsideDirectory: string;
let downloadsDirectory: string;
const sessionId = "file-transfer-e2e";

beforeAll(async () => {
  await mkdir(resolve("data"), { recursive: true });
  await mkdir(resolve("reports"), { recursive: true });
  allowedDirectory = await mkdtemp(resolve("data", "file-e2e-"));
  outsideDirectory = await mkdtemp(resolve("reports", "outside-upload-"));
  downloadsDirectory = join(outsideDirectory, "flows", "row-001", "downloads");
  fixture = await startFixtureServer(0);
  driver = new PlaywrightDriver({ downloadsDir: downloadsDirectory });
  await driver.createSession(sessionId);
  await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: `http://localhost:${fixture.port}/file-transfer` });
});

afterAll(async () => {
  await driver.dispose();
  await fixture.close();
  await rm(allowedDirectory, { recursive: true, force: true });
  await rm(outsideDirectory, { recursive: true, force: true });
});

describe("safe file transfer fixture E2E", () => {
  it("uploads a file only from an allowed data root", async () => {
    const inputPath = join(allowedDirectory, "upload.txt");
    await writeFile(inputPath, "allowed-content", "utf8");

    await driver.action(sessionId, undefined, undefined, {
      kind: "upload",
      locator: { kind: "label", label: "Upload document" },
      filePath: inputPath,
    });
    await driver.action(sessionId, undefined, undefined, { kind: "wait", condition: { type: "text", text: "upload.txt:allowed-content" } });
    const assertion = await driver.assert(sessionId, undefined, {
      kind: "text",
      locator: { kind: "role", role: "status" },
      expected: "upload.txt:allowed-content",
    });
    expect(assertion.passed).toBe(true);
  });

  it("rejects an absolute path outside allowed roots", async () => {
    const outsidePath = join(outsideDirectory, "outside.txt");
    await writeFile(outsidePath, "outside", "utf8");
    await expect(driver.action(sessionId, undefined, undefined, {
      kind: "upload",
      locator: { kind: "label", label: "Upload document" },
      filePath: outsidePath,
    })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects a symbolic-link escape from an allowed root", async () => {
    const outsideLinkedDirectory = join(outsideDirectory, "linked-dir");
    const outsidePath = join(outsideLinkedDirectory, "linked-secret.txt");
    const linkDirectory = join(allowedDirectory, "linked-dir");
    await mkdir(outsideLinkedDirectory);
    await writeFile(outsidePath, "outside", "utf8");
    await symlink(outsideLinkedDirectory, linkDirectory, "junction");
    await expect(driver.action(sessionId, undefined, undefined, {
      kind: "upload",
      locator: { kind: "label", label: "Upload document" },
      filePath: join(linkDirectory, "linked-secret.txt"),
    })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("persists download size, sha256 and safe artifact metadata", async () => {
    const result = await driver.action(sessionId, undefined, undefined, {
      kind: "download",
      locator: { kind: "css", selector: "#download" },
      suggestedName: "fixture note.txt",
    });
    const data = result.data as { path: string; filename: string; size: number; sha256: string; content?: string };

    expect(data.filename).toMatch(/^uia_download_.*\.txt$/);
    expect(data.path).toBe(join(downloadsDirectory, data.filename));
    expect(data.size).toBe((await stat(data.path)).size);
    expect(data.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(data.content).toBeUndefined();
    expect(await readFile(data.path, "utf8")).toBe("fixture-download");
  });
});
