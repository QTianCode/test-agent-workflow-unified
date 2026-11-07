import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, stat, symlink, lstat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HarnessFacade } from "../src/harness-facade.js";

describe("case authoring archive", () => {
  it("keeps request, evidence and case artifacts under one run root", async () => {
    const root = await mkdtemp(join(tmpdir(), "case-authoring-"));
    const facade = new HarnessFacade({ workspaceRoot: root, reportsRoot: join(root, "reports"), driver: {} as any });
    const begun = await facade.beginCaseAuthoring({ caseName: "demo", runId: "author-1", request: { prompt: "build" } });
    await facade.recordToolCall("author-1", { tool: "snapshot" });
    await facade.recordFailure("author-1", { code: "FRAME_NOT_FOUND" });
    await facade.recordDiagnostic("author-1", "frame-resolution", { ok: false });
    await facade.saveCaseDraft("author-1", "name: demo\n");
    await facade.finalizeCase("author-1", { finalYaml: "name: demo\n", validation: { ok: true } });
    await facade.finishRun("author-1");
    await expect(readFile(join(begun.root, "manifest.json"), "utf8")).resolves.toContain('"kind": "case-authoring"');
    await expect(readFile(join(begun.root, "evidence", "tool-calls.jsonl"), "utf8")).resolves.toContain("snapshot");
    await expect(readFile(join(begun.root, "evidence", "timeline.json"), "utf8")).resolves.toContain("author-1");
    await expect(readFile(join(begun.root, "evidence", "frame-resolution.json"), "utf8")).resolves.toContain("false");
    await expect(readFile(join(begun.root, "case", "final.yaml"), "utf8")).resolves.toContain("demo");
  });

  it("returns migration dry-run source and hash metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "archive-check-"));
    const reports = join(root, "reports");
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(reports, { recursive: true });
    await writeFile(join(reports, "legacy.json"), "legacy");
    const facade = new HarnessFacade({ workspaceRoot: root, reportsRoot: reports, driver: {} as any });
    const result = await facade.archiveStore.migrateLegacy({ dryRun: true, migrationRunId: "m-1" });
    expect(result).toMatchObject({ migrationRunId: "m-1", dryRun: true });
    expect(result.files[0]).toMatchObject({ source: "legacy.json", suggestedCase: "legacy.json" });
    expect(result.files[0]?.hash).toHaveLength(64);
    const migrated = await facade.archiveStore.migrateLegacy({ dryRun: false, migrationRunId: "m-2" });
    await expect(stat(join(reports, migrated.files[0]!.destination!))).resolves.toBeDefined();
    expect(migrated.dryRun).toBe(false);
    await expect(readFile(join(reports, "legacy", "m-2", "manifest.json"), "utf8")).resolves.toContain("legacy.json");
    const original = await readFile(join(reports, "legacy.json"), "utf8");
    await facade.archiveStore.migrateLegacy({ dryRun: false, migrationRunId: "m-3" });
    await expect(readFile(join(reports, "legacy.json"), "utf8")).resolves.toBe(original);
  });

  it("defaults migration to dry-run and never overwrites an existing destination", async () => {
    const root = await mkdtemp(join(tmpdir(), "archive-default-"));
    const reports = join(root, "reports");
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(reports, { recursive: true });
    await writeFile(join(reports, "loose.txt"), "source");
    const facade = new HarnessFacade({ workspaceRoot: root, reportsRoot: reports, driver: {} as any });
    const dry = await facade.archiveStore.migrateLegacy({ migrationRunId: "m-default" });
    expect(dry.dryRun).toBe(true);
    await expect(stat(join(reports, "legacy", "m-default", "loose.txt"))).rejects.toThrow();
    await mkdir(join(reports, "legacy", "m-write"), { recursive: true });
    await writeFile(join(reports, "legacy", "m-write", "loose.txt"), "existing");
    await facade.archiveStore.migrateLegacy({ migrationRunId: "m-write", dryRun: false });
    await expect(readFile(join(reports, "legacy", "m-write", "loose.txt"), "utf8")).resolves.toBe("existing");
  });

  it("flags root secrets and invalid manifest artifact paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "archive-guard-"));
    const reports = join(root, "reports");
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(join(reports, "demo", "run"), { recursive: true });
    await writeFile(join(reports, "token.json"), '{"token":"abc"}');
    await writeFile(join(reports, "demo", "run", "manifest.json"), JSON.stringify({ schemaVersion: "run-archive.v2", artifacts: [{ category: "evidence", path: "../escape.txt" }] }));
    const facade = new HarnessFacade({ workspaceRoot: root, reportsRoot: reports, driver: {} as any });
    const audit = await facade.archiveStore.checkArchive();
    expect(audit.secretFindings).toContain("token.json");
    expect(audit.invalidPaths).toContain("demo/run/../escape.txt");
  });

  it("rejects unsafe migration ids", async () => {
    const root = await mkdtemp(join(tmpdir(), "archive-safe-id-"));
    const facade = new HarnessFacade({ workspaceRoot: root, reportsRoot: join(root, "reports"), driver: {} as any });
    await expect(facade.archiveStore.migrateLegacy({ migrationRunId: "../escape" })).rejects.toThrow(/migrationRunId|safe/);
  });

  it("rejects legacy symlink sources instead of copying outside reports root", async () => {
    const root = await mkdtemp(join(tmpdir(), "archive-symlink-source-"));
    const reports = join(root, "reports");
    const outside = join(root, "outside.txt");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(reports, { recursive: true });
    await writeFile(outside, "outside");
    try { await symlink(outside, join(reports, "linked.txt")); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return;
      throw error;
    }
    // Windows 可能把 symlink 降级为 copy/junction，此时 lstat 检测不到 symlink，跳过该断言。
    if (!(await lstat(join(reports, "linked.txt"))).isSymbolicLink()) return;
    const facade = new HarnessFacade({ workspaceRoot: root, reportsRoot: reports, driver: {} as any });
    await expect(facade.archiveStore.migrateLegacy({ migrationRunId: "safe" })).rejects.toThrow(/symlink|unsafe/i);
    await expect(stat(join(reports, "legacy", "safe", "linked.txt"))).rejects.toThrow();
  });

  it("rejects a symlinked legacy destination directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "archive-symlink-destination-"));
    const reports = join(root, "reports");
    const outside = join(root, "outside");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(reports, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(reports, "loose.txt"), "source");
    try { await symlink(outside, join(reports, "legacy"), "junction"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return;
      throw error;
    }
    const facade = new HarnessFacade({ workspaceRoot: root, reportsRoot: reports, driver: {} as any });
    await expect(facade.archiveStore.migrateLegacy({ migrationRunId: "safe", dryRun: false })).rejects.toThrow(/symlink|unsafe/i);
    await expect(stat(join(outside, "safe", "loose.txt"))).rejects.toThrow();
  });
});
