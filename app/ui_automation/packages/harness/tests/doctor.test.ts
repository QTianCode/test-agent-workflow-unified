import { describe, expect, it } from "vitest";
import { evaluateEnvironment } from "../src/index.js";

function fakeFs(paths: string[], directories: Record<string, string[]> = {}, files: Record<string, string> = {}) {
  const normalize = (path: string) => path.replace(/[\\\\/]/g, "/");
  return {
    access: async (path: string) => { if (!paths.includes(normalize(path))) throw new Error("ENOENT"); },
    readdir: async (path: string) => directories[normalize(path)] ?? [],
    readFile: async (path: string) => {
      const value = files[normalize(path)];
      if (value === undefined) throw new Error("ENOENT");
      return value;
    },
    commandExists: async (command: string) => command === "pnpm",
  };
}

describe("doctor", () => {
  it("returns a read-only diagnostic without installing anything", async () => {
    const result = await evaluateEnvironment({ workspaceRoot: "C:/workspace", checks: { node: true, pnpm: false, chromium: false } });
    expect(result.status).toBe("needs-install");
    expect(result.installCommands).toEqual([]);
    expect(result.visionProviderConfigured).toBe(false);
    expect(result.warnings).toContain("尚未配置内置视觉模型；如果主 Agent 不支持视觉，遇到定位失败时将无法自动恢复。");
  });

  it("detects a configured built-in vision provider without exposing credentials", async () => {
    const result = await evaluateEnvironment({
      workspaceRoot: "C:/workspace",
      checks: { node: true, pnpm: true, chromium: true, dist: true },
      vision: { endpoint: "https://vision.test/v1/chat/completions", apiKeyConfigured: true },
    });
    expect(result.status).toBe("ready");
    expect(result.visionProviderConfigured).toBe(true);
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(result.warnings).not.toContain("尚未配置内置视觉模型；如果主 Agent 不支持视觉，遇到定位失败时将无法自动恢复。");
  });

  it("accepts a directly configured vision api key", async () => {
    const result = await evaluateEnvironment({
      workspaceRoot: "C:/workspace",
      checks: { node: true, pnpm: true, chromium: true, dist: true },
      vision: { endpoint: "https://vision.test/v1/chat/completions", apiKeyConfigured: true },
    });
    expect(result.visionProviderConfigured).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("reports a missing Chromium browser independently from the Playwright package", async () => {
    const workspaceRoot = "C:/workspace";
    const result = await evaluateEnvironment({
      workspaceRoot,
      platform: "win32",
      environment: { LOCALAPPDATA: "C:/Users/test/AppData/Local" },
      dependencies: fakeFs(
        [workspaceRoot, `${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`, `${workspaceRoot}/packages/mcp-server/dist/src/index.js`],
        { "C:/Users/test/AppData/Local/ms-playwright": [] },
        { [`${workspaceRoot}/packages/web-driver/package.json`]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }), [`${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`]: JSON.stringify({ version: "1.60.0" }) },
      ),
      vision: { endpoint: "https://vision.test", apiKeyConfigured: true },
    });
    expect(result.checks).toMatchObject({ workspaceRoot: true, playwrightPackage: true, chromium: false, dist: true, pnpm: true, node: true });
    expect(result.status).toBe("needs-browser");
    expect(result.installCommands).toEqual(["pnpm --filter @ui-auto-agent/web-driver exec playwright install chromium"]);
  });

  it("detects Chromium installs under Windows LOCALAPPDATA", async () => {
    const workspaceRoot = "C:/workspace";
    const result = await evaluateEnvironment({
      workspaceRoot,
      platform: "win32",
      environment: { LOCALAPPDATA: "C:/Users/test/AppData/Local" },
      dependencies: fakeFs(
        [workspaceRoot, `${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`, `${workspaceRoot}/packages/mcp-server/dist/src/index.js`, "C:/Users/test/AppData/Local/ms-playwright"],
        { "C:/Users/test/AppData/Local/ms-playwright": ["chromium-1200"] },
        { [`${workspaceRoot}/packages/web-driver/package.json`]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }), [`${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`]: JSON.stringify({ version: "1.60.0" }) },
      ),
    });
    expect(result.checks).toMatchObject({ playwrightPackage: true, chromium: true, dist: true });
    expect(result.status).toBe("ready");
  });

  it("reports a missing workspace Playwright dependency with the workspace install command", async () => {
    const workspaceRoot = "C:/workspace";
    const result = await evaluateEnvironment({
      workspaceRoot,
      platform: "win32",
      environment: { LOCALAPPDATA: "C:/Users/test/AppData/Local" },
      dependencies: fakeFs([workspaceRoot, `${workspaceRoot}/packages/mcp-server/dist/src/index.js`], { "C:/Users/test/AppData/Local/ms-playwright": ["chromium-1200"] }, {
        [`${workspaceRoot}/packages/web-driver/package.json`]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }),
      }),
    });
    expect(result.checks.playwrightPackage).toBe(false);
    expect(result.status).toBe("needs-install");
    expect(result.installCommands).toContain("pnpm install");
  });

  it("reports a missing build independently from browser and dependencies", async () => {
    const workspaceRoot = "C:/workspace";
    const result = await evaluateEnvironment({
      workspaceRoot,
      platform: "linux",
      environment: { HOME: "/home/test" },
      dependencies: fakeFs(
        [workspaceRoot, `${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`, "/home/test/.cache/ms-playwright"],
        { "/home/test/.cache/ms-playwright": ["chromium-1200"] },
        { [`${workspaceRoot}/packages/web-driver/package.json`]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }), [`${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`]: JSON.stringify({ version: "1.60.0" }) },
      ),
    });
    expect(result.checks).toMatchObject({ playwrightPackage: true, chromium: true, dist: false });
    expect(result.status).toBe("needs-build");
    expect(result.installCommands).toEqual(["pnpm build"]);
  });

  it("uses the web-driver workspace package instead of root-level Playwright resolution", async () => {
    const workspaceRoot = "C:/workspace";
    const result = await evaluateEnvironment({
      workspaceRoot,
      platform: "linux",
      environment: { HOME: "/home/test" },
      dependencies: fakeFs(
        [workspaceRoot, `${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`, `${workspaceRoot}/packages/mcp-server/dist/src/index.js`, "/home/test/.cache/ms-playwright"],
        { "/home/test/.cache/ms-playwright": ["chromium-1200"] },
        { [`${workspaceRoot}/packages/web-driver/package.json`]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }), [`${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`]: JSON.stringify({ version: "1.60.0" }) },
      ),
    });
    expect(result.checks.playwrightPackage).toBe(true);
    expect(result.status).toBe("ready");
  });

  it("honors PLAYWRIGHT_BROWSERS_PATH=0 and package-local browser installs", async () => {
    const workspaceRoot = "C:/workspace";
    const browserRoot = `${workspaceRoot}/packages/web-driver/node_modules/playwright-core/.local-browsers`;
    const result = await evaluateEnvironment({
      workspaceRoot,
      platform: "win32",
      environment: { PLAYWRIGHT_BROWSERS_PATH: "0", LOCALAPPDATA: "C:/wrong" },
      dependencies: fakeFs(
        [workspaceRoot, `${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`, `${workspaceRoot}/packages/mcp-server/dist/src/index.js`, browserRoot],
        { [browserRoot]: ["chromium-1200"] },
        { [`${workspaceRoot}/packages/web-driver/package.json`]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }), [`${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`]: JSON.stringify({ version: "1.60.0" }) },
      ),
    });
    expect(result.checks.chromium).toBe(true);
    expect(result.status).toBe("ready");
  });

  it("uses the macOS Library cache regardless of XDG_CACHE_HOME", async () => {
    const workspaceRoot = "C:/workspace";
    const packageFiles = {
      [`${workspaceRoot}/packages/web-driver/package.json`]: JSON.stringify({ dependencies: { playwright: "1.60.0" } }),
      [`${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`]: JSON.stringify({ version: "1.60.0" }),
    };
    for (const environment of [{ HOME: "/Users/test", XDG_CACHE_HOME: "/tmp/xdg" }, { HOME: "/Users/test" }]) {
      const browserRoot = "/Users/test/Library/Caches/ms-playwright";
      const result = await evaluateEnvironment({
        workspaceRoot,
        platform: "darwin",
        environment,
        dependencies: fakeFs(
          [workspaceRoot, `${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`, `${workspaceRoot}/packages/mcp-server/dist/src/index.js`, browserRoot],
          { [browserRoot]: ["chromium-1200"] },
          packageFiles,
        ),
      });
      expect(result.checks.chromium).toBe(true);
      expect(result.status).toBe("ready");
    }
  });
});
