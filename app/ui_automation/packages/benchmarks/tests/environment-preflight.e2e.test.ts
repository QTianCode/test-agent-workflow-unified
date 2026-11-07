import { afterEach, describe, expect, it } from "vitest";
import { buildFeatureMenu, evaluateEnvironment, resolveWorkspaceRoot, type DoctorDependencies } from "@ui-auto-agent/harness";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const temporaryRoots = new Set<string>();
async function trackedMkdtemp(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  temporaryRoots.add(root);
  return root;
}
afterEach(async () => {
  await Promise.all([...temporaryRoots].map((root) => rm(root, { recursive: true, force: true })));
  temporaryRoots.clear();
});

function fakeFs(paths: string[], directories: Record<string, string[]> = {}, files: Record<string, string> = {}, calls: string[] = []): DoctorDependencies {
  const normalize = (value: string) => value.replace(/[\\\\/]/g, "/");
  const allowed = new Set(paths.map(normalize));
  return {
    access: async (path) => {
      calls.push(`access:${path}`);
      if (!allowed.has(normalize(path))) throw new Error("ENOENT");
    },
    readdir: async (path) => {
      calls.push(`readdir:${path}`);
      return directories[normalize(path)] ?? [];
    },
    readFile: async (path) => {
      calls.push(`readFile:${path}`);
      const value = files[normalize(path)];
      if (value === undefined) throw new Error("ENOENT");
      return value;
    },
    commandExists: async (command) => {
      calls.push(`command:${command}`);
      return command === "pnpm";
    },
  };
}

function fixtureOptions(root: string, state: "ready" | "missing-browser" | "missing-dist" | "missing-dependency", calls: string[]) {
  const browser = "C:/Users/test/AppData/Local/ms-playwright";
  const packageManifest = `${root}/packages/web-driver/package.json`;
  const packageJson = `${root}/packages/web-driver/node_modules/playwright/package.json`;
  const dist = `${root}/packages/mcp-server/dist/src/index.js`;
  const paths = [root];
  const directories: Record<string, string[]> = {};
  const files: Record<string, string> = {
    [packageManifest]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }),
  };
  if (state !== "missing-dependency") {
    paths.push(packageJson);
    files[packageJson] = JSON.stringify({ version: "1.60.0" });
  }
  if (state !== "missing-browser") {
    paths.push(browser);
    directories[browser] = ["chromium-1200"];
  }
  if (state !== "missing-dist") paths.push(dist);
  return {
    workspaceRoot: root,
    platform: "win32" as const,
    environment: { LOCALAPPDATA: "C:/Users/test/AppData/Local" },
    dependencies: fakeFs(paths, directories, files, calls),
    vision: { endpoint: "https://vision.test", apiKeyConfigured: true },
  };
}

describe("environment preflight acceptance matrix", () => {
  it("resolves root, package cwd, and explicit root to one workspace", async () => {
    const root = await trackedMkdtemp("preflight-root-");
    const packageCwd = join(root, "packages", "mcp-server");
    await mkdir(packageCwd, { recursive: true });
    await writeFile(join(root, "pnpm-workspace.yaml"), "packages: [packages/*]\n");
    await writeFile(join(packageCwd, "package.json"), "{}\n");

    expect(resolveWorkspaceRoot({ cwd: root })).toEqual({ ok: true, workspaceRoot: root, source: "marker" });
    expect(resolveWorkspaceRoot({ cwd: packageCwd })).toEqual({ ok: true, workspaceRoot: root, source: "marker" });
    expect(resolveWorkspaceRoot({ workspaceRoot: root, cwd: packageCwd })).toEqual({ ok: true, workspaceRoot: root, source: "explicit" });
  });

  it("converges CLI doctor and MCP feature discovery from root and package cwd", async () => {
    const root = await trackedMkdtemp("preflight-cli-mcp-");
    const packageCwd = join(root, "packages", "mcp-server");
    const browser = await trackedMkdtemp("preflight-browser-");
    await mkdir(join(root, "packages", "web-driver", "node_modules", "playwright"), { recursive: true });
    await mkdir(join(root, "packages", "mcp-server", "dist", "src"), { recursive: true });
    await mkdir(join(root, "reports"), { recursive: true });
    await mkdir(packageCwd, { recursive: true });
    await writeFile(join(root, "pnpm-workspace.yaml"), "packages: [packages/*]\n");
    await writeFile(join(packageCwd, "package.json"), "{}\n");
    await writeFile(join(root, "packages", "web-driver", "package.json"), JSON.stringify({ dependencies: { playwright: "1.60.0" } }));
    await writeFile(join(root, "packages", "web-driver", "node_modules", "playwright", "package.json"), JSON.stringify({ version: "1.60.0" }));
    await writeFile(join(root, "packages", "mcp-server", "dist", "src", "index.js"), "export {};\n");
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await writeFile(join(root, "ui-auto-agent.config.yaml"), "vision:\n  endpoint: https://vision.test\n");
    await mkdir(join(browser, "chromium-1200"), { recursive: true });

    const originalCwd = process.cwd();
    const originalBrowserPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
    const loadModule = (specifier: string) => import(new URL(specifier, import.meta.url).href);
    const { runCli } = await loadModule("../../cli/src/index.ts");
    const { createContext } = await loadModule("../../mcp-server/src/context.ts");
    const { handleGetFeatureMenu } = await loadModule("../../mcp-server/src/handlers.ts");
    const evidence: Array<{ doctor: Record<string, unknown>; menu: Record<string, unknown> }> = [];
    const snapshot = async () => ({
      rootEntries: await readdir(root, { recursive: true }),
      lockfile: await readFile(join(root, "pnpm-lock.yaml"), "utf8"),
      config: await readFile(join(root, "ui-auto-agent.config.yaml"), "utf8"),
      reports: await readdir(join(root, "reports"), { recursive: true }),
      browser: await readdir(browser, { recursive: true }),
      dist: await readFile(join(root, "packages", "mcp-server", "dist", "src", "index.js"), "utf8"),
    });
    const before = await snapshot();
    try {
      process.env.PLAYWRIGHT_BROWSERS_PATH = browser;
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
          const menuData = menu.data as { environment: Record<string, unknown> };
          evidence.push({ doctor: JSON.parse(output.join("")) as Record<string, unknown>, menu: menuData.environment });
        } finally {
          await driver.dispose();
        }
      }
    } finally {
      process.chdir(originalCwd);
      if (originalBrowserPath === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      else process.env.PLAYWRIGHT_BROWSERS_PATH = originalBrowserPath;
    }
    expect(await snapshot()).toEqual(before);
    expect(evidence[0]?.doctor).toEqual(evidence[1]?.doctor);
    expect(evidence[0]?.doctor).toEqual(evidence[0]?.menu);
    expect(evidence[0]?.doctor).toEqual(expect.objectContaining({ workspaceRoot: root, status: "ready" }));
  });

  it.each([
    ["ready", "ready", []],
    ["missing-browser", "needs-browser", ["pnpm --filter @ui-auto-agent/web-driver exec playwright install chromium"]],
    ["missing-dist", "needs-build", ["pnpm build"]],
    ["missing-dependency", "needs-install", ["pnpm install"]],
  ] as const)("reports independent state: %s", async (state, expectedStatus, expectedCommands) => {
    const root = "C:/workspace";
    const calls: string[] = [];
    const result = await evaluateEnvironment(fixtureOptions(root, state, calls));
    expect(result.status).toBe(expectedStatus);
    expect(result.installCommands).toEqual(expectedCommands);
    expect(result.workspaceRoot).toBe(root);
    expect(result.checkedPaths).toEqual(expect.objectContaining({ workspaceRoot: root, playwrightPackagePath: join(root, "packages", "web-driver", "node_modules", "playwright", "package.json") }));

    // MCP feature discovery must carry the exact doctor evidence, without recomputing or mutating it.
    const menu = buildFeatureMenu({
      environment: result,
      capabilities: { platform: "web", actions: ["click"], assertions: [], observations: ["screenshot"] },
      caseSummary: { templates: 1, examples: 1, cases: 0 },
      adapter: { recording: true, replay: true, batch: true, visualRecovery: true },
      vision: { builtInModelConfigured: result.visionProviderConfigured },
    });
    expect(menu.environment).toEqual(result);
    expect(menu.status).toBe(expectedStatus);
    expect(calls.some((call) => call.startsWith("command:pnpm"))).toBe(true);
    expect(calls.some((call) => call.startsWith("readFile:") || call.startsWith("access:") || call.startsWith("readdir:"))).toBe(true);
  });

  it("keeps preflight read-only and never invokes remediation commands", async () => {
    const calls: string[] = [];
    const root = await trackedMkdtemp("preflight-readonly-");
    const lockfile = join(root, "pnpm-lock.yaml");
    const config = join(root, "ui-auto-agent.config.yaml");
    const reports = join(root, "reports");
    const before = { lockfile: "lockfileVersion: '9.0'\n", config: "vision: {}\n" };
    await writeFile(lockfile, before.lockfile);
    await writeFile(config, before.config);
    await mkdir(reports, { recursive: true });
    const entriesBefore = await readdir(root, { recursive: true });
    const result = await evaluateEnvironment(fixtureOptions("C:/workspace", "missing-browser", calls));
    expect(result.installCommands).toHaveLength(1);
    expect(calls.some((call) => /install|build|write|mkdir/i.test(call))).toBe(false);
    expect(await readFile(lockfile, "utf8")).toBe(before.lockfile);
    expect(await readFile(config, "utf8")).toBe(before.config);
    expect(await readdir(root, { recursive: true })).toEqual(entriesBefore);
    expect(await readdir(reports)).toEqual([]);
  });

  it("covers macOS, XDG, and package-local browser path rules", async () => {
    const root = "C:/workspace";
    const packagePath = `${root}/packages/web-driver/node_modules/playwright/package.json`;
    const manifest = `${root}/packages/web-driver/package.json`;
    const dist = `${root}/packages/mcp-server/dist/src/index.js`;
    const files = { [manifest]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }), [packagePath]: JSON.stringify({ version: "1.60.0" }) };
    const cases = [
      { platform: "darwin" as const, environment: { HOME: "/Users/test" }, browser: "/Users/test/Library/Caches/ms-playwright" },
      { platform: "linux" as const, environment: { HOME: "/home/test", XDG_CACHE_HOME: "/tmp/cache" }, browser: "/tmp/cache/ms-playwright" },
      { platform: "win32" as const, environment: { PLAYWRIGHT_BROWSERS_PATH: "0" }, browser: `${root}/packages/web-driver/node_modules/playwright-core/.local-browsers` },
    ];
    for (const item of cases) {
      const result = await evaluateEnvironment({ workspaceRoot: root, platform: item.platform, environment: item.environment, vision: { endpoint: "https://vision.test", apiKeyConfigured: true }, dependencies: fakeFs([root, packagePath, dist, item.browser], { [item.browser]: ["chromium-1200"] }, files) });
      expect(result.status).toBe("ready");
      expect(result.checkedPaths.browserPath.replace(/[\\\\]/g, "/")).toBe(item.browser);
    }
  });
});
