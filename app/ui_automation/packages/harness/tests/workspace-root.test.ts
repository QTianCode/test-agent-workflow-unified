import { describe, expect, test } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { resolveWorkspaceRoot } from "../src/workspace-root.js";

describe("resolveWorkspaceRoot", () => {
  test("preserves an explicit workspace root and reports explicit source", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "workspace-root-explicit-"));
    await mkdir(join(cwd, "workspace"));
    const result = resolveWorkspaceRoot({ cwd, workspaceRoot: "./workspace" });

    expect(result).toEqual({
      ok: true,
      workspaceRoot: resolve(cwd, "workspace"),
      source: "explicit",
    });
  });

  test("environment workspace root overrides cwd", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-root-env-"));
    const result = resolveWorkspaceRoot({
      cwd: "C:/launch/from/package",
      env: { UI_AUTO_AGENT_WORKSPACE_ROOT: root },
    });

    expect(result).toEqual({
      ok: true,
      workspaceRoot: resolve(root),
      source: "env",
    });
  });

  test("finds repository root from an mcp package cwd", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-root-"));
    await mkdir(join(root, "packages", "mcp-server"), { recursive: true });
    await writeFile(join(root, "pnpm-workspace.yaml"), "packages: [packages/*]\n");
    await writeFile(join(root, "packages", "mcp-server", "package.json"), "{}\n");

    const result = resolveWorkspaceRoot({ cwd: join(root, "packages", "mcp-server") });

    expect(result).toEqual({ ok: true, workspaceRoot: root, source: "marker" });
  });

  test("falls back to an existing cwd when no repository markers are present", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "workspace-root-cwd-"));

    expect(resolveWorkspaceRoot({ cwd })).toEqual({ ok: true, workspaceRoot: cwd, source: "cwd" });
  });

  test("returns a structured error for an unresolved directory", () => {
    const cwd = join(tmpdir(), "workspace-root-does-not-exist");
    const result = resolveWorkspaceRoot({ cwd });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("WORKSPACE_ROOT_NOT_FOUND");
      expect(result.error.path).toBe(resolve(cwd));
    }
  });

  test("returns a structured error for a nonexistent explicit root", () => {
    const workspaceRoot = join(tmpdir(), "workspace-root-explicit-does-not-exist");
    const result = resolveWorkspaceRoot({ workspaceRoot });

    expect(result).toMatchObject({ ok: false, source: "explicit", error: { code: "WORKSPACE_ROOT_NOT_FOUND", path: resolve(workspaceRoot) } });
  });

});
