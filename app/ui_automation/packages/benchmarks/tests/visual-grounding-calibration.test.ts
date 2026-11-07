import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import { FlowExecutor, FlowReportStore, OpenAICompatibleVisionProvider, type CaseDefinition, type VisionProvider } from "@ui-auto-agent/harness";
import { PlaywrightDriver, WebHarnessDriverAdapter } from "@ui-auto-agent/web-driver";
import { parseAllowlist } from "@ui-auto-agent/security-policy";

let fixture: FixtureServerHandle;

beforeAll(async () => { fixture = await startFixtureServer(3000); process.env.URL_ALLOWLIST = "localhost"; });
afterAll(async () => { await fixture.close(); });

function groundingCase(): CaseDefinition {
  return {
    schemaVersion: "case.v1",
    name: "visual-grounding-calibration",
    title: "Visual grounding calibration",
    description: "fixture that proves screenshot → request → normalize → decision → coord action",
    platform: "web",
    driver: { kind: "playwright", browser: "chromium" },
    entry: { url: "http://localhost:3000/visual-grounding" },
    requiredInputs: [],
    successAssertions: [{ kind: "text", expected: "clicked:center" }],
    visual: { allowed: true, required: false, autoExecuteConfidence: 0.9 },
    retry: { maxAttemptsPerStep: 1, maxFlowRestarts: 0, visualMaxAttempts: 2 },
    status: "active",
    steps: [
      { id: "open-grounding", title: "Open visual grounding", annotation: "navigate to fixture", records: ["status"], action: { kind: "navigate", url: "http://localhost:3000/visual-grounding" } },
      { id: "click-center", title: "Click center target", annotation: "structured locator is missing; vision must pick the center button", records: ["status"], action: { kind: "click", target: { kind: "css", selector: "#structured-target-intentionally-missing" } } },
    ],
  };
}

describe("visual grounding calibration fixture", () => {
  it("normalizes a fake provider candidate and clicks the center target", async () => {
    const reportsRoot = await mkdtemp(join(resolve(process.env.TEMP ?? "."), "visual-grounding-reports-"));
    const driver = new PlaywrightDriver({ allowlist: parseAllowlist(["localhost"]) });
    let sessionCounter = 0;
    const adapter = new WebHarnessDriverAdapter(driver, { sessionIdFactory: () => { sessionCounter += 1; return `grounding-${sessionCounter}`; } });

    const provider: VisionProvider = {
      identify: async () => ({
        provider: "fixture",
        model: "fixture-vision",
        confidence: 0.98,
        candidates: [{ x: 400, y: 300, kind: "point", score: 0.98 }],
        coordinateSpace: "viewport_css_px",
        rawCandidateCount: 1,
      }),
    };

    const reports = new FlowReportStore(reportsRoot);
    const executor = new FlowExecutor({ driver: adapter, reports, visionProvider: provider, agentVisionAvailable: false });

    const report = await executor.execute({ caseDefinition: groundingCase(), scriptVersion: "v001", inputs: {}, flowRunId: "grounding-1" });

    expect(report.status).toBe("passed");
    expect(report.visualDecision).toMatchObject({ source: "provider", kind: "execute", confidence: 0.98 });
    for (const path of [
      "visual/click-center-screenshot.png",
      "visual/click-center-request.json",
      "visual/click-center-raw-response.json",
      "visual/click-center-normalized-candidates.json",
      "visual/click-center-decision.json",
    ]) {
      expect(report.artifacts.files.some((file) => file.path === path)).toBe(true);
      await reports.readArtifact("grounding-1", path);
    }
    const normalized = JSON.parse((await reports.readArtifact("grounding-1", "visual/click-center-normalized-candidates.json")).toString("utf8"));
    expect(normalized).toEqual([{ x: 400, y: 300, kind: "point", score: 0.98 }]);

    await driver.dispose();
    await rm(reportsRoot, { recursive: true, force: true });
  }, 60_000);
});

const realVisionEnabled = process.env.DASHSCOPE_API_KEY !== undefined
  && process.env.DASHSCOPE_API_KEY.length > 0
  && process.env.UI_AUTO_AGENT_REAL_VISION === "1";

describe.skipIf(!realVisionEnabled)("real Qwen3-VL calibration (opt-in)", () => {
  it("localizes the center target within tolerance and records a calibration summary", async () => {
    const reportsRoot = await mkdtemp(join(resolve(process.env.TEMP ?? "."), "visual-real-reports-"));
    const driver = new PlaywrightDriver({ allowlist: parseAllowlist(["localhost"]) });
    const adapter = new WebHarnessDriverAdapter(driver, { sessionIdFactory: () => "real-grounding" });
    const session = await adapter.createSession({ startUrl: "http://localhost:3000/visual-grounding" });
    const evidence = await adapter.captureEvidence(session, "real Qwen calibration");
    const screenshot = evidence.find((item) => item.kind === "screenshot" && item.content !== undefined);
    expect(screenshot).toBeDefined();
    const screenshotPath = join(reportsRoot, "shot.png");
    await writeFile(screenshotPath, screenshot!.content!);

    const width = 1280;
    const height = 720;
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiKey: process.env.DASHSCOPE_API_KEY!,
      model: "qwen3-vl-flash",
      coordinateSpace: "normalized_0_1000",
    });
    const startedAt = Date.now();
    const result = await provider.identify({
      screenshotPath,
      targetDescription: "Center 按钮",
      viewport: { width, height },
      image: { width, height },
      allowedCandidateKinds: ["point"],
    });
    const elapsedMs = Date.now() - startedAt;
    const candidate = result.candidates[0];
    expect(candidate).toBeDefined();
    expect(Math.abs(candidate!.x - 400)).toBeLessThan(80);
    expect(Math.abs(candidate!.y - 300)).toBeLessThan(80);
    console.log(`[real-qwen] model=${result.model} rawCount=${result.rawCandidateCount} candidate=(${candidate!.x},${candidate!.y}) confidence=${result.confidence} elapsedMs=${elapsedMs} image=${width}x${height}`);

    await adapter.closeSession(session);
    await driver.dispose();
    await rm(reportsRoot, { recursive: true, force: true });
  }, 120_000);
});
