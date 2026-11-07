import { describe, expect, it } from "vitest";
import { decideVisionFallback, type VisionProvider } from "../src/index.js";

describe("vision fallback", () => {
  it("does not invoke vision before structured locators fail", async () => {
    let calls = 0;
    const provider: VisionProvider = { identify: async () => { calls += 1; return { candidates: [], confidence: 1, provider: "fake", model: "fake" }; } };

    await expect(decideVisionFallback({ structuredLocatorFailed: false, provider, agentVisionAvailable: true, autoExecuteConfidence: 0.9, request: { screenshotPath: "shot.png", targetDescription: "登录按钮" } }))
      .resolves.toMatchObject({ kind: "not-needed" });
    expect(calls).toBe(0);
  });

  it("auto-executes a high-confidence provider candidate", async () => {
    const provider: VisionProvider = {
      identify: async () => ({ provider: "fake", model: "vision-1", confidence: 0.96, coordinateSpace: "viewport_css_px", candidates: [{ x: 100, y: 200, label: "登录" }] }),
    };

    await expect(decideVisionFallback({ structuredLocatorFailed: true, provider, agentVisionAvailable: true, autoExecuteConfidence: 0.9, request: { screenshotPath: "shot.png", targetDescription: "登录按钮" } }))
      .resolves.toMatchObject({ kind: "execute", confidence: 0.96, candidate: { x: 100, y: 200 } });
  });

  it("requires confirmation below the auto-execute threshold", async () => {
    const provider: VisionProvider = {
      identify: async () => ({ provider: "fake", model: "vision-1", confidence: 0.7, coordinateSpace: "viewport_css_px", candidates: [{ x: 100, y: 200 }] }),
    };
    await expect(decideVisionFallback({ structuredLocatorFailed: true, provider, agentVisionAvailable: true, autoExecuteConfidence: 0.9, request: { screenshotPath: "shot.png", targetDescription: "登录按钮" } }))
      .resolves.toMatchObject({ kind: "confirmation-required", confidence: 0.7 });
  });

  it("requests Agent vision when built-in vision is unavailable and blocks when both are unavailable", async () => {
    const request = { screenshotPath: "shot.png", targetDescription: "登录按钮" };
    await expect(decideVisionFallback({ structuredLocatorFailed: true, agentVisionAvailable: true, autoExecuteConfidence: 0.9, request }))
      .resolves.toMatchObject({ kind: "agent-vision-required" });
    await expect(decideVisionFallback({ structuredLocatorFailed: true, agentVisionAvailable: false, autoExecuteConfidence: 0.9, request }))
      .resolves.toEqual({ kind: "blocked", reason: "VISION_UNAVAILABLE" });
  });

  it("falls back to Agent vision when the provider is unavailable", async () => {
    const provider: VisionProvider = { identify: async () => { throw Object.assign(new Error("provider unavailable"), { code: "PROVIDER_UNAVAILABLE" }); } };
    const request = { screenshotPath: "shot.png", targetDescription: "登录按钮" };
    await expect(decideVisionFallback({ structuredLocatorFailed: true, provider, agentVisionAvailable: true, autoExecuteConfidence: 0.9, request }))
      .resolves.toMatchObject({ kind: "agent-vision-required" });
    await expect(decideVisionFallback({ structuredLocatorFailed: true, provider, agentVisionAvailable: false, autoExecuteConfidence: 0.9, request }))
      .resolves.toEqual({ kind: "blocked", reason: "VISION_UNAVAILABLE" });
  });

  it("requires high-risk candidates to be confirmed even with high confidence", async () => {
    const provider: VisionProvider = { identify: async () => ({ provider: "fake", model: "v", confidence: 0.99, coordinateSpace: "viewport_css_px", candidates: [{ x: 1, y: 2 }] }) };
    await expect(decideVisionFallback({ structuredLocatorFailed: true, provider, agentVisionAvailable: true, autoExecuteConfidence: 0.9, highRisk: true, request: { screenshotPath: "shot.png", targetDescription: "pay" } }))
      .resolves.toMatchObject({ kind: "confirmation-required" });
  });

  it("routes unknown coordinate space results to Agent vision instead of auto-executing", async () => {
    const provider: VisionProvider = { identify: async () => ({ provider: "fake", model: "v", confidence: 0.99, coordinateSpace: "normalized_0_1000", candidates: [{ x: 1, y: 2 }] }) };
    const request = { screenshotPath: "shot.png", targetDescription: "登录按钮" };
    await expect(decideVisionFallback({ structuredLocatorFailed: true, provider, agentVisionAvailable: true, autoExecuteConfidence: 0.9, request }))
      .resolves.toMatchObject({ kind: "agent-vision-required" });
    await expect(decideVisionFallback({ structuredLocatorFailed: true, provider, agentVisionAvailable: false, autoExecuteConfidence: 0.9, request }))
      .resolves.toEqual({ kind: "blocked", reason: "VISION_UNKNOWN_SPACE" });
  });

  it("routes ambiguous candidates to confirmation instead of auto-executing", async () => {
    const provider: VisionProvider = { identify: async () => ({ provider: "fake", model: "v", confidence: 0.95, coordinateSpace: "viewport_css_px", candidates: [{ x: 1, y: 2, score: 0.92 }, { x: 3, y: 4, score: 0.9 }] }) };
    await expect(decideVisionFallback({ structuredLocatorFailed: true, provider, agentVisionAvailable: true, autoExecuteConfidence: 0.9, request: { screenshotPath: "shot.png", targetDescription: "登录按钮" } }))
      .resolves.toMatchObject({ kind: "confirmation-required" });
  });
});
