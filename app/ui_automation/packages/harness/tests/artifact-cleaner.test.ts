import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactCleaner } from "../src/index.js";

describe("ArtifactCleaner", () => {
  it("removes only complete batch roots before a cutoff", async () => {
    const root = await mkdtemp(join(tmpdir(), "cleaner-"));
    const complete = join(root, "old"); const partial = join(root, "partial");
    await mkdir(complete); await mkdir(partial); await writeFile(join(complete, "old_batch-report.json"), "{}"); await writeFile(join(partial, "x.txt"), "x");
    const result = await new ArtifactCleaner(root).clean(new Date(Date.now() + 1000));
    expect(result.removed).toContain("old"); expect(result.skipped).toContain("partial");
  });

  it("protects active batch roots even when they are old and complete", async () => {
    const root = await mkdtemp(join(tmpdir(), "cleaner-active-"));
    const active = join(root, "active-batch");
    await mkdir(active);
    await writeFile(join(active, "active-batch_batch-report.json"), "{}");

    const result = await new ArtifactCleaner(root, { activeBatchRunIds: () => ["active-batch"] }).clean(new Date(Date.now() + 1000));

    expect(result.removed).not.toContain("active-batch");
    expect(result.skipped).toContain("active-batch");
  });

  it("never removes a configured user Case directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "cleaner-cases-"));
    const cases = join(root, "cases");
    await mkdir(cases);
    await writeFile(join(cases, "misleading_batch-report.json"), "{}");

    const result = await new ArtifactCleaner(root, { protectedRoots: [cases] }).clean(new Date(Date.now() + 1000));

    expect(result.removed).not.toContain("cases");
    expect(result.skipped).toContain("cases");
  });

  it("treats a finished manifest as complete now that the legacy mirror is gone", async () => {
    const root = await mkdtemp(join(tmpdir(), "cleaner-manifest-"));
    const done = join(root, "finished"); const running = join(root, "running");
    await mkdir(done); await mkdir(running);
    await writeFile(join(done, "manifest.json"), JSON.stringify({ status: "failed" }));
    await writeFile(join(running, "manifest.json"), JSON.stringify({ status: "started" }));

    const result = await new ArtifactCleaner(root).clean(new Date(Date.now() + 1000));

    expect(result.removed).toContain("finished");
    expect(result.skipped).toContain("running");
  });

  it("treats a missing reports root as already clean", async () => {
    const root = join(await mkdtemp(join(tmpdir(), "cleaner-missing-")), "reports");
    await expect(new ArtifactCleaner(root).clean(new Date())).resolves.toEqual({ removed: [], skipped: [] });
  });

  it("preserves the original diagnostic when deleting a complete batch fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "cleaner-error-"));
    const complete = join(root, "old-batch");
    await mkdir(complete);
    await writeFile(join(complete, "old-batch_batch-report.json"), "{}");
    const failure = Object.assign(new Error("filesystem denied removal"), { code: "EACCES" });

    await expect(new ArtifactCleaner(root, { remove: async () => { throw failure; } }).clean(new Date(Date.now() + 1000))).rejects.toBe(failure);
    await expect(stat(complete)).resolves.toMatchObject({});
  });
});
