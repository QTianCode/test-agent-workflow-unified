import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CaseStore, CaseStoreError } from "../src/case-store.js";

const workspaces: string[] = [];

async function tempWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ui-auto-agent-harness-"));
  workspaces.push(root);
  return root;
}

async function writeCase(root: string, category: "templates" | "examples" | "cases", name: string, version = "v001"): Promise<void> {
  const caseDir = category === "cases" ? join(root, "cases", name) : join(root, "cases", category, name);
  await mkdir(join(caseDir, "scripts"), { recursive: true });
  await writeFile(join(caseDir, "case.yaml"), JSON.stringify({
    schemaVersion: "case.v1",
    name,
    title: name,
    description: "test case",
    platform: "web",
    driver: { kind: "playwright", browser: "chromium" },
    entry: { url: "http://localhost:3011/fixtures/login.html" },
    requiredInputs: [],
    successAssertions: [],
    status: "active",
    steps: [{ id: "step-1", title: "step", annotation: "记录测试步骤", records: ["status"], action: { kind: "navigate" } }],
  }));
  await writeFile(join(caseDir, "current.json"), JSON.stringify({ case: name, currentVersion: version }));
  await writeFile(join(caseDir, "scripts", `${version}.json`), JSON.stringify({
    schemaVersion: "case-script.v1",
    caseName: name,
    version,
    script: { schemaVersion: "m2.v1", id: `${name}-${version}` },
    createdAt: "2026-08-18T23:15:04+08:00",
  }));
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  for (const root of workspaces.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("CaseStore", () => {
  it("lists templates, examples, and user cases without mixing categories", async () => {
    const root = await tempWorkspace();
    await writeCase(root, "templates", "blank-case");
    await writeCase(root, "examples", "fixture-login");
    await writeCase(root, "cases", "my-login");
    const store = new CaseStore({ workspaceRoot: root });

    await expect(store.listTemplates()).resolves.toEqual(["blank-case"]);
    await expect(store.listExamples()).resolves.toEqual(["fixture-login"]);
    await expect(store.listCases()).resolves.toEqual(["my-login"]);
  });

  it("reads templates and examples through explicit CaseStore APIs", async () => {
    const root = await tempWorkspace();
    await writeCase(root, "templates", "blank-case");
    await writeCase(root, "examples", "fixture-login");
    const store = new CaseStore({ workspaceRoot: root });

    await expect(store.getTemplate("blank-case")).resolves.toMatchObject({ name: "blank-case" });
    await expect(store.getExample("fixture-login")).resolves.toMatchObject({ name: "fixture-login" });
    await expect(store.getCurrentExampleScript("fixture-login")).resolves.toMatchObject({ version: "v001" });
  });

  it("reads current pointer and loads the immutable script version", async () => {
    const root = await tempWorkspace();
    await writeCase(root, "cases", "login-form", "v002");
    const store = new CaseStore({ workspaceRoot: root });

    await expect(store.getCurrentScript("login-form")).resolves.toMatchObject({ version: "v002" });
  });

  it("creates a user case by copying a template without overwriting an existing case", async () => {
    const root = await tempWorkspace();
    await writeCase(root, "templates", "blank-case");
    const store = new CaseStore({ workspaceRoot: root });

    await expect(store.createFromTemplate("blank-case", "my-case")).resolves.toMatchObject({ name: "my-case" });
    await expect(store.getCurrentScript("my-case")).resolves.toMatchObject({
      caseName: "my-case",
      script: { id: "my-case-v001" },
    });
    await expect(store.createFromTemplate("blank-case", "my-case")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("returns NOT_FOUND for an unknown case", async () => {
    const root = await tempWorkspace();
    const store = new CaseStore({ workspaceRoot: root });
    await expect(store.getCase("missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("reports which step is missing a required field in the INVALID_CASE message", async () => {
    const root = await tempWorkspace();
    const caseDir = join(root, "cases", "no-annotation");
    await mkdir(caseDir, { recursive: true });
    await writeFile(join(caseDir, "case.yaml"), JSON.stringify({
      schemaVersion: "case.v1",
      name: "no-annotation",
      title: "no annotation",
      description: "test case",
      platform: "web",
      driver: { kind: "playwright", browser: "chromium" },
      entry: { url: "http://localhost:3011/fixtures/login.html" },
      requiredInputs: [],
      successAssertions: [],
      status: "active",
      steps: [{ id: "step-1", title: "first step", records: ["status"], action: { kind: "navigate" } }],
    }));

    const store = new CaseStore({ workspaceRoot: root });
    let error: unknown;
    try { await store.validateCase("no-annotation"); } catch (caught) { error = caught; }

    expect(error).toBeInstanceOf(CaseStoreError);
    expect((error as CaseStoreError).code).toBe("INVALID_CASE");
    expect((error as CaseStoreError).message).toContain("steps.");
    expect((error as CaseStoreError).message).toContain("annotation");
  });

  it("returns INVALID_CASE for a broken case definition", async () => {
    const root = await tempWorkspace();
    const caseDir = join(root, "cases", "broken-case");
    await mkdir(caseDir, { recursive: true });
    await writeFile(join(caseDir, "case.yaml"), "schemaVersion: case.v1\nname: INVALID NAME\n");

    const store = new CaseStore({ workspaceRoot: root });
    await expect(store.validateCase("broken-case")).rejects.toMatchObject({ code: "INVALID_CASE" });
  });

  it("rejects case and template names that could escape the workspace", async () => {
    const root = await tempWorkspace();
    const store = new CaseStore({ workspaceRoot: root });

    await expect(store.getCase("../outside")).rejects.toMatchObject({ code: "INVALID_CASE" });
    await expect(store.createFromTemplate("../outside", "safe-case")).rejects.toMatchObject({ code: "INVALID_CASE" });
  });

  it("updates current only when the target immutable version exists and belongs to the case", async () => {
    const root = await tempWorkspace();
    await writeCase(root, "cases", "login-form", "v001");
    await writeCase(root, "cases", "other-case", "v002");
    const otherVersion = await readFile(join(root, "cases", "other-case", "scripts", "v002.json"), "utf8");
    await writeFile(join(root, "cases", "login-form", "scripts", "v002.json"), otherVersion);
    const store = new CaseStore({ workspaceRoot: root });

    await expect(store.setCurrentVersion("login-form", "v003")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(store.setCurrentVersion("login-form", "v002")).rejects.toMatchObject({ code: "INVALID_CASE" });
    await expect(store.getCurrentScript("login-form")).resolves.toMatchObject({ version: "v001" });
  });

  it("explicitly switches current to another version of the same case", async () => {
    const root = await tempWorkspace();
    await writeCase(root, "cases", "login-form", "v001");
    const v001 = JSON.parse(await readFile(join(root, "cases", "login-form", "scripts", "v001.json"), "utf8")) as Record<string, unknown>;
    await writeFile(join(root, "cases", "login-form", "scripts", "v002.json"), JSON.stringify({
      ...v001,
      version: "v002",
      script: { schemaVersion: "m2.v1", id: "login-form-v002" },
    }));
    const store = new CaseStore({ workspaceRoot: root });

    await expect(store.setCurrentVersion("login-form", "v002", "validated replay")).resolves.toMatchObject({
      case: "login-form",
      currentVersion: "v002",
      reason: "validated replay",
    });
    await expect(store.getCurrentScript("login-form")).resolves.toMatchObject({ version: "v002" });
  });

  it("never overwrites an existing immutable script version", async () => {
    const root = await tempWorkspace();
    await writeCase(root, "cases", "login-form", "v001");
    const store = new CaseStore({ workspaceRoot: root });

    await expect(store.saveScriptVersion("login-form", {
      schemaVersion: "case-script.v1",
      caseName: "login-form",
      version: "v001",
      script: { schemaVersion: "m2.v1", id: "replacement" },
      createdAt: "2026-08-19T10:00:00+08:00",
    })).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
