import { describe, expect, it } from "vitest";
import { buildFeatureMenu, type FeatureMenuInput } from "../src/feature-menu.js";

function input(overrides: Partial<FeatureMenuInput> = {}): FeatureMenuInput {
  const workspaceRoot = "C:/workspace";
  const checkedPaths = { workspaceRoot, playwrightManifestPath: `${workspaceRoot}/packages/web-driver/package.json`, playwrightPackagePath: `${workspaceRoot}/packages/web-driver/node_modules/playwright/package.json`, browserPath: `${workspaceRoot}/browsers`, distPath: `${workspaceRoot}/packages/mcp-server/dist/src/index.js`, configPath: `${workspaceRoot}/ui-auto-agent.config.yaml` };
  return {
    environment: { workspaceRoot, checkedPaths, status: "ready", checks: { node: true, pnpm: true, chromium: true, dist: true }, installCommands: [], visionProviderConfigured: false, warnings: [] },
    capabilities: { platform: "web", actions: ["click", "type"], assertions: ["url"], observations: ["snapshot", "screenshot"] },
    caseSummary: { templates: 1, examples: 1, cases: 0 },
    adapter: { recording: true, replay: true, batch: true, visualRecovery: true },
    vision: { builtInModelConfigured: false, hostAgentVisionAvailable: false },
    ...overrides,
  };
}

describe("feature menu", () => {
  it("maps ready capabilities to concise user-selectable features", () => {
    const menu = buildFeatureMenu(input());

    expect(menu.schemaVersion).toBe("feature-menu.v1");
    expect(menu.recommendedFeature).toBe("run_case");
    expect(menu.features.map((feature) => feature.id)).toEqual([
      "run_case",
      "create_case",
      "web_interaction",
      "record_replay",
      "batch_run",
      "visual_recovery",
    ]);
    expect(menu.vision.reminder).toContain("尚未配置内置视觉模型");
  });

  it("hides features whose resources or capabilities are unavailable", () => {
    const menu = buildFeatureMenu(input({
      capabilities: { platform: "web", actions: [], assertions: [], observations: [] },
      caseSummary: { templates: 0, examples: 0, cases: 0 },
      adapter: { recording: false, replay: false, batch: false, visualRecovery: false },
    }));

    expect(menu.features.map((feature) => feature.id)).toEqual(["web_interaction"]);
    expect(menu.recommendedFeature).toBe("web_interaction");
    expect(menu.limitations).toContain("当前没有可执行的 Case 或示例");
  });

  it("reports installation status without presenting execution features", () => {
    const menu = buildFeatureMenu(input({
      environment: { workspaceRoot: "C:/workspace", checkedPaths: { workspaceRoot: "C:/workspace", playwrightManifestPath: "C:/workspace/packages/web-driver/package.json", playwrightPackagePath: "C:/workspace/packages/web-driver/node_modules/playwright/package.json", browserPath: "C:/workspace/browsers", distPath: "C:/workspace/packages/mcp-server/dist/src/index.js", configPath: "C:/workspace/ui-auto-agent.config.yaml" }, status: "needs-install", checks: { node: true, pnpm: false, chromium: false, dist: false }, installCommands: ["pnpm install"], visionProviderConfigured: false, warnings: [] },
    }));

    expect(menu.features).toEqual([]);
    expect(menu.recommendedFeature).toBeUndefined();
    expect(menu.summary).toContain("环境尚未就绪");
  });
});
