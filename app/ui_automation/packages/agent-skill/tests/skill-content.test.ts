import { describe, it, expect } from "vitest";
import {
  INSTRUCTIONS,
  SKILL_RESOURCE_URI,
  SKILL_RESOURCE_MARKDOWN,
  INSTALL_GUIDE,
} from "../src/index.js";

describe("agent-skill three-tier content", () => {
  it("L1 instructions has work loop", () => {
    expect(INSTRUCTIONS).toContain("Work loop");
    expect(INSTRUCTIONS).toContain("get_capabilities");
    expect(INSTRUCTIONS).toContain("snapshot");
    expect(INSTRUCTIONS).toContain("assert");
  });

  it("L1 instructions has failure recovery", () => {
    expect(INSTRUCTIONS).toContain("STALE_REF");
    expect(INSTRUCTIONS).toContain("AMBIGUOUS_LOCATOR");
    expect(INSTRUCTIONS).toContain("UNAUTHORIZED");
  });

  it("L2 skill resource has URI and markdown", () => {
    expect(SKILL_RESOURCE_URI).toContain("skill://");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("Work Loop");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("Example Trace");
  });

  it("documents the M2 record, optimize, and replay workflow", () => {
    expect(INSTRUCTIONS).toContain("start_recording");
    expect(INSTRUCTIONS).toContain("replay_script");
    expect(INSTRUCTIONS).toContain("save_script");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("parentScriptId");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("script://");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("do not save snapshot refs");
  });

  it("positions Harness Core above protocol adapters", () => {
    expect(INSTRUCTIONS).toContain("Harness Core");
    expect(INSTRUCTIONS).toContain("MCP adapter");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("CLI adapter");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("Case → FlowRun → Report");
    expect(INSTRUCTIONS).not.toContain("ui-auto-agent MCP server instructions");
  });

  it("L3 install guide has config example", () => {
    expect(INSTALL_GUIDE).toContain("mcpServers");
    expect(INSTALL_GUIDE).toContain("URL_ALLOWLIST");
  });

  it("L3 install guide has a client compatibility matrix", () => {
    expect(INSTALL_GUIDE).toContain("未验证");
    expect(INSTALL_GUIDE).toContain("Claude Desktop");
  });

  it("requires a feature menu and vision setup reminder after preflight", () => {
    expect(INSTRUCTIONS).toContain("get_feature_menu");
    expect(INSTRUCTIONS).toContain("尚未配置内置视觉模型");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("wait for the user's choice");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("neither the built-in model nor the host Agent has vision");
  });

  it("documents harness preflight, confirmation, fallback and reports", () => {
    expect(INSTRUCTIONS).toContain("environment preflight");
    expect(INSTRUCTIONS).toContain("explicit installation confirmation");
    expect(INSTRUCTIONS).toContain("CROSS_VOLUME_PNPM_STORE");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("case selection");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("visual fallback");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("flow report");
  });

  it("documents structured preflight evidence and workspace-scoped Playwright checks", () => {
    for (const content of [INSTRUCTIONS, SKILL_RESOURCE_MARKDOWN]) {
      expect(content).toContain("workspaceRoot");
      expect(content).toContain("checkedPaths");
      expect(content).toContain("needs-browser");
      expect(content).toContain("needs-build");
      expect(content).toContain("@ui-auto-agent/web-driver");
      expect(content).toContain("PLAYWRIGHT_BROWSERS_PATH");
      expect(content).toContain("require.resolve(\"playwright\")");
      expect(content).toContain("get_feature_menu");
      expect(content).toContain("pnpm --filter @ui-auto-agent/web-driver exec playwright --version");
    }
  });

  it("guards against false Playwright-missing conclusions", () => {
    expect(INSTRUCTIONS).toContain("not only root require.resolve(\"playwright\") or ~/.cache/ms-playwright");
    expect(SKILL_RESOURCE_MARKDOWN).toContain("do not infer absence from root `require.resolve(\"playwright\")` or `~/.cache/ms-playwright` alone");
    expect(INSTRUCTIONS).not.toContain("root require.resolve(\"playwright\") failed, so Playwright is missing");
    expect(SKILL_RESOURCE_MARKDOWN).not.toContain("~/.cache/ms-playwright is missing, so Chromium is missing");
  });
});
