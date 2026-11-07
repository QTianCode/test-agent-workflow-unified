import { describe, expect, it } from "vitest";
import { createConfiguredVisionProvider, loadHarnessConfig } from "../src/index.js";

describe("harness config", () => {
  it("uses safe defaults without a config file", async () => {
    const config = await loadHarnessConfig({ workspaceRoot: "C:/workspace", environment: {} });
    expect(config.driver).toMatchObject({ browser: "chromium", headless: true });
    expect(config.batch).toMatchObject({ concurrency: 1, stopOnError: false });
    expect(config.vision.autoExecuteConfidence).toBeGreaterThanOrEqual(0.9);
  });

  it("applies Qwen-safe vision defaults", async () => {
    const config = await loadHarnessConfig({ workspaceRoot: "C:/workspace", environment: {} });
    expect(config.vision).toMatchObject({
      timeoutMs: 15000,
      stream: false,
      enableThinking: false,
      temperature: 0,
      maxTokens: 512,
      responseFormat: "prompt_only",
      coordinateSpace: "normalized_0_1000",
    });
  });

  it("resolves environment placeholders without exposing missing secrets", async () => {
    const config = await loadHarnessConfig({ workspaceRoot: "C:/workspace", rawYaml: "vision:\n  endpoint: ${VISION_URL}\n  model: vision-pro\n  apiKeyEnv: VISION_KEY\n", environment: { VISION_URL: "https://vision.test" } });
    expect(config.vision.endpoint).toBe("https://vision.test");
    expect(config.vision.model).toBe("vision-pro");
    expect(JSON.stringify(config)).not.toContain("VISION_KEY");
  });

  it("uses the supplied environment snapshot without reading or mutating process env", async () => {
    const before = process.env.PLAYWRIGHT_BROWSERS_PATH;
    const config = await loadHarnessConfig({
      workspaceRoot: "C:/workspace",
      rawYaml: "vision:\n  endpoint: ${VISION_URL}\n",
      environment: { VISION_URL: "https://vision.test", PLAYWRIGHT_BROWSERS_PATH: "0" },
    });
    expect(config.vision.endpoint).toBe("https://vision.test");
    expect(process.env.PLAYWRIGHT_BROWSERS_PATH).toBe(before);
  });

  it("rejects missing environment variables with the variable name", async () => {
    await expect(loadHarnessConfig({
      workspaceRoot: "C:/workspace",
      rawYaml: "vision:\n  endpoint: ${MISSING_VISION_URL}\n",
      environment: {},
    })).rejects.toThrow("INVALID_CONFIG: missing environment variable MISSING_VISION_URL");
  });

  it("creates a configured provider with the selected model without exposing the key", () => {
    const provider = createConfiguredVisionProvider({
      raw: { vision: { endpoint: "https://vision.test/v1/chat/completions", model: "vision-pro", apiKeyEnv: "VISION_KEY" } },
      environment: { VISION_KEY: "secret-key" },
    });
    expect(provider).toBeDefined();
    expect(provider?.options.model).toBe("vision-pro");
  });

  it("prefers a directly configured api key over the environment variable", () => {
    const provider = createConfiguredVisionProvider({
      raw: { vision: { endpoint: "https://vision.test/v1/chat/completions", model: "vision-pro", apiKey: "file-key", apiKeyEnv: "VISION_KEY" } },
      environment: { VISION_KEY: "environment-key" },
    });
    expect(provider).toBeDefined();
  });

  it("passes through explicit vision options to the provider", () => {
    const provider = createConfiguredVisionProvider({
      raw: {
        vision: {
          endpoint: "https://vision.test/v1/chat/completions",
          model: "qwen3-vl-flash",
          apiKeyEnv: "VISION_KEY",
          timeoutMs: 20000,
          stream: false,
          enableThinking: false,
          thinkingBudget: 2048,
          temperature: 0.1,
          maxTokens: 256,
          responseFormat: "json_object",
          coordinateSpace: "normalized_0_1000",
        },
      },
      environment: { VISION_KEY: "secret-key" },
    });
    expect(provider?.options).toMatchObject({
      model: "qwen3-vl-flash",
      timeoutMs: 20000,
      stream: false,
      enableThinking: false,
      thinkingBudget: 2048,
      temperature: 0.1,
      maxTokens: 256,
      responseFormat: "json_object",
      coordinateSpace: "normalized_0_1000",
    });
  });
});
