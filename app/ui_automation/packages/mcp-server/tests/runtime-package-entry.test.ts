import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWorkspaceRoot } from "@ui-auto-agent/harness";

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("compiled MCP server runtime package entries", () => {
  it("points workspace runtime dependencies at compiled ESM entrypoints", async () => {
    const packageJson = JSON.parse(
      await readFile(path.join(PACKAGE_DIR, "package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>;
    };

    const workspaceDependencies = Object.keys(packageJson.dependencies ?? {}).filter((name) =>
      name.startsWith("@ui-auto-agent/"),
    );

    for (const name of workspaceDependencies) {
      const dependencyPackagePath = path.resolve(
        PACKAGE_DIR,
        "node_modules",
        ...name.split("/"),
        "package.json",
      );
      const dependencyPackage = JSON.parse(
        await readFile(dependencyPackagePath, "utf8"),
      ) as { exports?: { "."?: { node?: string } } };

      expect(dependencyPackage.exports?.["."]?.node, name).toBe("./dist/src/index.js");
    }
  });

  it("uses the same resolved root for CLI doctor and MCP context construction", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-root-integration-"));
    const launchDirectory = join(root, "packages", "mcp-server");
    await mkdir(launchDirectory, { recursive: true });
    await writeFile(join(root, "pnpm-workspace.yaml"), "packages: [packages/*]\n");
    await writeFile(join(launchDirectory, "package.json"), "{}\n");
    await writeFile(join(root, "ui-auto-agent.config.yaml"), "vision:\n  endpoint: https://vision.test\n  apiKey: test-key\n");

    const resolved = resolveWorkspaceRoot({ cwd: launchDirectory });
    expect(resolved).toEqual({ ok: true, workspaceRoot: root, source: "marker" });
    if (!resolved.ok) return;

    const cliModulePath = "../../cli/src/index.ts";
    const { runCli } = await import(cliModulePath);
    const { createContext } = await import("../src/context.js");
    const { handleGetFeatureMenu } = await import("../src/handlers.js");
    const output: string[] = [];
    const exitCode = await runCli(["config", "doctor"], {
      workspaceRoot: resolved.workspaceRoot,
      write: (value: string) => output.push(value),
      harness: { listCases: async () => ({ templates: [], examples: [], cases: [] }), validateCase: async () => ({} as never), createCase: async () => ({} as never), runFlow: async () => ({} as never), getFlowReport: async () => ({} as never) },
    });
    const { ctx, driver } = createContext({ workspaceRoot: resolved.workspaceRoot });
    try {
      expect(exitCode).toBe(0);
      const doctor = JSON.parse(output.join("")) as Record<string, unknown>;
      expect(doctor.visionProviderConfigured).toBe(true);
      expect(doctor.workspaceRoot).toBe(root);
      expect(doctor.checkedPaths).toEqual(expect.objectContaining({ configPath: path.join(root, "ui-auto-agent.config.yaml") }));
      expect(ctx.workspaceRoot).toBe(resolved.workspaceRoot);
      const menu = await handleGetFeatureMenu(ctx, {});
      if (!menu.ok) throw new Error(JSON.stringify(menu));
      expect((menu.data as { environment: Record<string, unknown> }).environment).toEqual(expect.objectContaining({
        workspaceRoot: doctor.workspaceRoot,
        checks: doctor.checks,
        visionProviderConfigured: doctor.visionProviderConfigured,
        checkedPaths: doctor.checkedPaths,
      }));
    } finally {
      await driver.dispose();
    }
  });

  it("converges CLI doctor and MCP feature evidence from root and package cwd", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-cwd-matrix-"));
    const packageCwd = join(root, "packages", "mcp-server");
    await mkdir(packageCwd, { recursive: true });
    await writeFile(join(root, "pnpm-workspace.yaml"), "packages: [packages/*]\n");
    await writeFile(join(packageCwd, "package.json"), "{}\n");
    await writeFile(join(root, "ui-auto-agent.config.yaml"), "vision:\n  endpoint: https://vision.test\n  apiKey: test-key\n");

    const cliModulePath = "../../cli/src/index.ts";
    const { runCli } = await import(cliModulePath);
    const { createContext } = await import("../src/context.js");
    const { handleGetFeatureMenu } = await import("../src/handlers.js");
    const originalCwd = process.cwd();
    const evidence: Array<{ doctor: Record<string, unknown>; menu: Record<string, unknown> }> = [];
    try {
      for (const cwd of [root, packageCwd]) {
        process.chdir(cwd);
        const output: string[] = [];
        const exitCode = await runCli(["doctor"], {
          write: (value: string) => output.push(value),
          harness: { listCases: async () => ({ templates: [], examples: [], cases: [] }), validateCase: async () => ({} as never), createCase: async () => ({} as never), runFlow: async () => ({} as never), getFlowReport: async () => ({} as never) },
        });
        expect(exitCode).toBe(0);
        const { ctx, driver } = createContext();
        try {
          const menu = await handleGetFeatureMenu(ctx, {});
          if (!menu.ok) throw new Error(JSON.stringify(menu));
          evidence.push({ doctor: JSON.parse(output.join("")) as Record<string, unknown>, menu: (menu.data as { environment: Record<string, unknown> }).environment });
        } finally {
          await driver.dispose();
        }
      }
    } finally {
      process.chdir(originalCwd);
    }

    expect(evidence[0]?.doctor).toEqual(evidence[1]?.doctor);
    expect(evidence[0]?.menu).toEqual(evidence[1]?.menu);
    expect(evidence[0]?.doctor).toEqual(evidence[0]?.menu);
    expect(evidence[0]?.doctor).toEqual(expect.objectContaining({ workspaceRoot: root, visionProviderConfigured: true }));
  });
});
