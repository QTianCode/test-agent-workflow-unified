import { mkdir, mkdtemp, readFile, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RunArchiveStore, RunArchiveSchemaVersion } from "../src/index.js";
import { renameWithRetry } from "../src/run-archive.js";

async function makeRoot() {
  return mkdtemp(join(tmpdir(), "ui-auto-agent-run-archive-"));
}

describe("RunArchiveStore", () => {
  it("retries transient Windows rename failures before surfacing the error", async () => {
    let attempts = 0;
    await renameWithRetry("from", "to", async () => {
      attempts += 1;
      if (attempts < 3) {
        const error = Object.assign(new Error("rename blocked"), { code: "EPERM" });
        throw error;
      }
    });
    expect(attempts).toBe(3);
  });

  it("creates a v1 manifest and the canonical run directories", async () => {
    const reportsRoot = await makeRoot();
    const store = new RunArchiveStore(reportsRoot, {
      runIdFactory: () => "run-001",
      now: () => new Date("2026-08-22T01:02:03.000Z"),
      scriptVersion: "script-v1",
    });

    const run = await store.begin({ caseName: "checkout", kind: "e2e" });
    const manifest = JSON.parse(await readFile(join(run.root, "manifest.json"), "utf8"));

    expect(manifest).toMatchObject({
      schemaVersion: RunArchiveSchemaVersion,
      runId: "run-001",
      kind: "e2e",
      caseName: "checkout",
      scriptVersion: "script-v1",
      status: "started",
      startedAt: "2026-08-22T01:02:03.000Z",
      secretScan: { status: "clean" },
      artifacts: [],
    });
    // 分类目录惰性创建：begin 只落 manifest,目录在首次写入该分类时才出现。
    for (const category of ["report", "evidence", "case", "request"]) {
      await expect(stat(join(run.root, category))).rejects.toThrow();
    }
    await run.writeArtifact("evidence", "step-1/result.txt", "ok");
    expect((await stat(join(run.root, "evidence"))).isDirectory()).toBe(true);
    await expect(stat(join(run.root, "report"))).rejects.toThrow();
  });

  it("writes an artifact inside the run root and records its metadata", async () => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-002" })
      .begin({ caseName: "login", kind: "smoke" });

    const artifact = await run.writeArtifact("evidence", "step-1/result.txt", "ok", { contentType: "text/plain" });
    expect(artifact.path).toBe("evidence/step-1/result.txt");
    expect(await readFile(join(run.root, "evidence/step-1/result.txt"), "utf8")).toBe("ok");
    expect(JSON.parse(await readFile(join(run.root, "manifest.json"), "utf8")).artifacts).toContainEqual({
      path: "evidence/step-1/result.txt",
      category: "evidence",
      size: 2,
      metadata: { contentType: "text/plain" },
    });
  });

  it.each(["../escape.txt", "C:/escape.txt", "/escape.txt"])("rejects unsafe artifact path %s", async (relativePath) => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-003" })
      .begin({ caseName: "path-check", kind: "smoke" });
    await expect(run.writeArtifact("evidence", relativePath, "nope")).rejects.toThrow(/path/i);
  });

  it("rejects secret fields in run or artifact data", async () => {
    const reportsRoot = await makeRoot();
    const store = new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-004" });
    await expect(store.begin({ caseName: "unsafe", kind: "smoke", secret: "token" } as never)).rejects.toThrow(/secret/i);
    const run = await store.begin({ caseName: "safe", kind: "smoke" });
    await expect(run.writeArtifact("evidence", "result.json", "{}", { secret: "token" })).rejects.toThrow(/secret/i);
  });

  it("serializes concurrent artifact writes without losing manifest entries", async () => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-concurrent" })
      .begin({ caseName: "parallel", kind: "smoke" });
    await Promise.all(Array.from({ length: 20 }, (_, i) => run.writeArtifact("evidence", `step-${i}.txt`, `value-${i}`)));
    const manifest = JSON.parse(await readFile(join(run.root, "manifest.json"), "utf8"));
    expect(manifest.artifacts).toHaveLength(20);
  });

  it("rejects writes through an existing symlink", async () => {
    const reportsRoot = await makeRoot();
    const outside = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-symlink" })
      .begin({ caseName: "symlink-case", kind: "smoke" });
    await mkdir(join(run.root, "evidence"), { recursive: true });
    await symlink(outside, join(run.root, "evidence", "linked"), "junction");
    await expect(run.writeArtifact("evidence", "linked/escape.txt", "nope")).rejects.toThrow(/symlink|root|path/i);
  });

  it("rejects an existing case and run root instead of overwriting its manifest", async () => {
    const reportsRoot = await makeRoot();
    const store = new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-conflict" });
    await store.begin({ caseName: "conflict", kind: "smoke" });
    await expect(store.begin({ caseName: "conflict", kind: "smoke" })).rejects.toThrow(/exist|conflict/i);
  });

  it.each(["password", "token", "authorization", "cookie", "apiKey"])("rejects sensitive field %s", async (key) => {
    const reportsRoot = await makeRoot();
    const store = new RunArchiveStore(reportsRoot, { runIdFactory: () => `run-${key}` });
    await expect(store.begin({ caseName: "sensitive", kind: "smoke", [key]: "redact-me" })).rejects.toThrow(/sensitive|secret/i);
  });

  it.each(["clientSecret", "client_secret", "access_token", "refresh_token", "x-api-key"])("rejects containing sensitive field %s", async (key) => {
    const reportsRoot = await makeRoot();
    const store = new RunArchiveStore(reportsRoot, { runIdFactory: () => `run-${key.replace(/[^a-z0-9]/gi, "-")}` });
    await expect(store.begin({ caseName: "sensitive-containing", kind: "smoke", [key]: "redact-me" })).rejects.toThrow(/sensitive|secret/i);
  });

  it("rejects sensitive content without recording its value", async () => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-content" })
      .begin({ caseName: "content", kind: "smoke" });
    await expect(run.writeArtifact("evidence", "result.txt", "authorization: Bearer redact-me")).rejects.toThrow(/sensitive|secret/i);
    expect(await readFile(join(run.root, "manifest.json"), "utf8")).not.toContain("redact-me");
  });

  it.each(["C:/escape.txt", "C:\\\\escape.txt", "\\\\server\\share\\escape.txt", ""])("rejects invalid artifact path %s", async (relativePath) => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-invalid" })
      .begin({ caseName: "invalid", kind: "smoke" });
    await expect(run.writeArtifact("evidence", relativePath, "nope")).rejects.toThrow(/path|relative/i);
  });

  it("rejects an invalid artifact category", async () => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-category" })
      .begin({ caseName: "category", kind: "smoke" });
    await expect(run.writeArtifact("unknown" as never, "result.txt", "nope")).rejects.toThrow(/category|path/i);
  });

  it("rejects duplicate category and relative path without overwriting", async () => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-duplicate" })
      .begin({ caseName: "duplicate", kind: "smoke" });
    await run.writeArtifact("evidence", "same.txt", "first");
    await expect(run.writeArtifact("evidence", "same.txt", "second")).rejects.toThrow(/duplicate|exist/i);
    expect(await readFile(join(run.root, "evidence", "same.txt"), "utf8")).toBe("first");
  });

  it("replaces an artifact atomically and serializes concurrent replacements", async () => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-replace" })
      .begin({ caseName: "replace", kind: "smoke" });
    await run.writeArtifact("evidence", "same.txt", "first");
    await Promise.all([run.replaceArtifact("evidence", "same.txt", "second"), run.replaceArtifact("evidence", "same.txt", "third")]);
    const value = await readFile(join(run.root, "evidence", "same.txt"), "utf8");
    expect(["second", "third"]).toContain(value);
    const manifest = JSON.parse(await readFile(join(run.root, "manifest.json"), "utf8"));
    expect(manifest.artifacts.filter((item: { path: string }) => item.path === "evidence/same.txt")).toHaveLength(1);
  });

  it("rejects replacement through an existing symlink", async () => {
    const reportsRoot = await makeRoot();
    const outside = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-replace-link" })
      .begin({ caseName: "replace-link", kind: "smoke" });
    await mkdir(join(run.root, "evidence"), { recursive: true });
    await symlink(outside, join(run.root, "evidence", "linked"), "junction");
    await expect(run.replaceArtifact("evidence", "linked/escape.txt", "nope")).rejects.toThrow(/symlink|root|path/i);
  });

  it("rejects a symlinked reports root or case directory", async () => {
    const realReports = await makeRoot();
    const reportsLink = join(await makeRoot(), "reports-link");
    await symlink(realReports, reportsLink, "junction");
    await expect(new RunArchiveStore(reportsLink, { runIdFactory: () => "run-root-link" }).begin({ caseName: "case", kind: "smoke" })).rejects.toThrow(/symlink|root|path/i);

    const reportsRoot = await makeRoot();
    const outsideCase = await makeRoot();
    await symlink(outsideCase, join(reportsRoot, "case-link"), "junction");
    await expect(new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-case-link" }).begin({ caseName: "case-link", kind: "smoke" })).rejects.toThrow(/symlink|case|path/i);
  });

  it.each([
    '{"password":"redact-me"}',
    'password: redact-me',
    'Authorization: Bearer redact-me',
    'Cookie: session=redact-me',
    '{"clientSecret":"redact-me"}',
    'client_secret: redact-me',
    'access_token: redact-me',
    'refresh_token: redact-me',
    'x-api-key: redact-me',
  ])("rejects sensitive structured content %s", async (content) => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-structured" })
      .begin({ caseName: "structured", kind: "smoke" });
    await expect(run.writeArtifact("evidence", "result.txt", content)).rejects.toThrow(/sensitive|secret/i);
  });

  it.each(["clientSecret", "client_secret", "access_token", "refresh_token", "x-api-key"])("rejects containing sensitive metadata %s", async (key) => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => `run-meta-${key.replace(/[^a-z0-9]/gi, "-")}` })
      .begin({ caseName: "metadata-sensitive", kind: "smoke" });
    await expect(run.writeArtifact("evidence", "result.txt", "ok", { [key]: "redact-me" })).rejects.toThrow(/sensitive|secret/i);
  });

  it.each(["bad\u0000name", "bad:name", "bad:name.txt"])("rejects unsafe path segment %s", async (name) => {
    const reportsRoot = await makeRoot();
    const run = await new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-path-segment" })
      .begin({ caseName: "segments", kind: "smoke" });
    await expect(run.writeArtifact("evidence", name, "nope")).rejects.toThrow(/path|relative|unsafe/i);
  });

  it("rejects unsafe caseName and runId segments", async () => {
    const reportsRoot = await makeRoot();
    await expect(new RunArchiveStore(reportsRoot, { runIdFactory: () => "run-ok" }).begin({ caseName: "bad\u0000case", kind: "smoke" })).rejects.toThrow(/caseName|path|safe/i);
    await expect(new RunArchiveStore(reportsRoot, { runIdFactory: () => "bad:id" }).begin({ caseName: "case-ok", kind: "smoke" })).rejects.toThrow(/runId|path|safe/i);
  });
});
