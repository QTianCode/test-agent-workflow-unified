import { describe, expect, it } from "vitest";
import { FlowExecutor, FlowReportStore, type CaseDefinition, type HarnessDriverPort, type VisionProvider } from "../src/index.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("visual pause", () => {
  it("captures evidence and returns visual_required when a locator cannot be resolved", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-pause-"));
    let captured = 0;
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "s" }; },
      async executeAction() { return { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { captured += 1; return [{ kind: "screenshot", path: "visual/shot.png" }]; },
      async closeSession() {},
    };
    const definition = { schemaVersion: "case.v1", name: "visual-case", title: "Visual", description: "Visual", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [], visual: { allowed: true, required: false, autoExecuteConfidence: 0.95 }, status: "active", steps: [{ id: "click", title: "Click", annotation: "record", records: ["status"], action: { kind: "click" } }] } as CaseDefinition;
    const report = await new FlowExecutor({ driver, reports: new FlowReportStore(root) }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "visual-flow" });
    expect(report.status).toBe("visual_required");
    expect(captured).toBe(1);
    expect(report.steps[0]?.evidence[0]?.kind).toBe("screenshot");
  });

  it("resumes the paused session after explicit confirmation", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-resume-"));
    const actions: Array<Record<string, unknown>> = [];
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "resume" }; },
      async executeAction(_session, action) { actions.push(action); return actions.length === 1 ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } } : { status: "passed", evidence: [] }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return [{ kind: "screenshot", path: "visual/shot.png" }]; },
      async closeSession() {},
    };
    const definition = { schemaVersion: "case.v1", name: "resume-case", title: "Resume", description: "Resume", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [], visual: { allowed: true, required: false, autoExecuteConfidence: 0.95 }, status: "active", steps: [{ id: "click", title: "Click", annotation: "record", records: ["status"], action: { kind: "click" } }] } as CaseDefinition;
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root) });
    await executor.execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "resume-flow" });
    const report = await executor.resumeVisual({ flowRunId: "resume-flow", stepId: "click", candidate: { x: 10, y: 20, kind: "point" }, confirmed: true });
    expect(report.status).toBe("passed");
    expect(report.artifacts.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "visual/click-candidate.json" }),
      expect.objectContaining({ path: "visual/click-decision.json" }),
    ]));
    expect(actions[1]).toMatchObject({ target: { kind: "coord", x: 10, y: 20 } });
  });

  it("closes the paused session and records a failed report when resume action fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-resume-fail-"));
    let closed = 0;
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "resume-fail" }; },
      async executeAction(_session, action) { return action.target ? { status: "failed", evidence: [], error: { code: "CLICK_FAILED", message: "blocked" } } : { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return [{ kind: "screenshot", path: "visual/shot.png" }]; },
      async closeSession() { closed += 1; },
    };
    const definition = { schemaVersion: "case.v1", name: "resume-fail", title: "Resume", description: "Resume", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [], visual: { allowed: true, required: false, autoExecuteConfidence: 0.95 }, status: "active", steps: [{ id: "click", title: "Click", annotation: "record", records: ["status"], action: { kind: "click" } }] } as CaseDefinition;
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root) });
    await executor.execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "resume-fail-flow" });
    const report = await executor.resumeVisual({ flowRunId: "resume-fail-flow", stepId: "click", candidate: { x: 10, y: 20, kind: "point" }, confirmed: true });
    expect(report).toMatchObject({ status: "failed", error: { code: "CLICK_FAILED" } });
    expect(closed).toBe(1);
    await expect(executor.resumeVisual({ flowRunId: "resume-fail-flow", stepId: "click", candidate: { x: 10, y: 20, kind: "point" }, confirmed: true })).rejects.toMatchObject({ code: "VISUAL_STEP_NOT_PAUSED" });
  });

  it("executes the center point of a visual box", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-box-center-"));
    const actions: Array<Record<string, unknown>> = [];
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "box" }; },
      async executeAction(_s, action) { actions.push(action); return actions.length === 1 ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } } : { status: "passed", evidence: [] }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return [{ kind: "screenshot", path: "visual/shot.png" }]; },
      async closeSession() {},
    };
    const definition = { schemaVersion: "case.v1", name: "box", title: "Box", description: "Box", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [], visual: { allowed: true, required: false, autoExecuteConfidence: 0.95 }, status: "active", steps: [{ id: "click", title: "Click", annotation: "record", records: ["status"], action: { kind: "click" } }] } as CaseDefinition;
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root) });
    await executor.execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "box-flow" });
    await executor.resumeVisual({ flowRunId: "box-flow", stepId: "click", candidate: { kind: "box", x: 10, y: 20, width: 30, height: 40 }, confirmed: true });
    expect(actions[1]).toMatchObject({ target: { kind: "coord", x: 25, y: 40 } });
  });

  it("persists a secret-free failed report when closing the resumed session throws", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-close-fail-"));
    let actions = 0;
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "close-fail" }; },
      async executeAction() { actions += 1; return actions === 1 ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } } : { status: "passed", evidence: [] }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return [{ kind: "screenshot", path: "visual/shot.png" }]; },
      async closeSession() { throw new Error("cleanup contained super-secret-value"); },
    };
    const definition = { schemaVersion: "case.v1", name: "close-fail", title: "Close", description: "Close", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [{ name: "password", secret: true, required: true }], successAssertions: [], visual: { allowed: true, required: false, autoExecuteConfidence: 0.95 }, status: "active", steps: [{ id: "click", title: "Click", annotation: "record", records: ["status"], action: { kind: "click" } }] } as CaseDefinition;
    const reports = new FlowReportStore(root);
    const executor = new FlowExecutor({ driver, reports });
    await executor.execute({ caseDefinition: definition, scriptVersion: "v001", inputs: { password: "super-secret-value" }, flowRunId: "close-fail-flow" });
    const report = await executor.resumeVisual({ flowRunId: "close-fail-flow", stepId: "click", candidate: { x: 10, y: 10 }, confirmed: true });
    expect(report).toMatchObject({ status: "failed", error: { code: "SESSION_CLEANUP_FAILED" } });
    expect(JSON.stringify(await reports.read("close-fail-flow"))).not.toContain("super-secret-value");
  });

  it("records a resume-failed decision when a post-click assertion fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-assert-fail-"));
    let actions = 0;
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "assert-fail" }; },
      async executeAction() { actions += 1; return actions === 1 ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } } : { status: "passed", evidence: [] }; },
      async executeAssertion() { return { status: "failed", evidence: [], error: { code: "ASSERTION_FAILED", message: "not passed" } }; },
      async captureEvidence() { return [{ kind: "screenshot", path: "visual/shot.png" }]; },
      async closeSession() {},
    };
    const definition = { schemaVersion: "case.v1", name: "assert-fail", title: "Assert", description: "Assert", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [{ kind: "text", expected: "passed" }], visual: { allowed: true, required: false, autoExecuteConfidence: 0.95 }, status: "active", steps: [{ id: "click", title: "Click", annotation: "record", records: ["status"], action: { kind: "click" } }] } as CaseDefinition;
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root) });
    await executor.execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "assert-fail-flow" });
    const report = await executor.resumeVisual({ flowRunId: "assert-fail-flow", stepId: "click", candidate: { x: 10, y: 10 }, confirmed: true });
    expect(report).toMatchObject({ status: "failed", visualDecision: { source: "awaiting-host", kind: "resume-failed", reason: "ASSERTION_FAILED" } });
  });

  it("auto-executes a high-confidence low-risk provider candidate and records the decision", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-provider-execute-"));
    let actions = 0;
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "provider", capabilities: { platform: "web", actions: ["click"], assertions: [], observations: ["screenshot"], extensions: { viewport: { width: 100, height: 100 } } } }; },
      async executeAction() { actions += 1; return actions === 1 ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } } : { status: "passed", evidence: [] }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return [{ kind: "screenshot", content: Buffer.from("png"), mimeType: "image/png" }]; },
      async closeSession() {},
    };
    const provider: VisionProvider = { identify: async () => ({ provider: "fake", model: "v1", confidence: 0.98, coordinateSpace: "viewport_css_px", candidates: [{ kind: "point", x: 40, y: 50 }] }) };
    const definition = { schemaVersion: "case.v1", name: "provider-case", title: "Provider", description: "Provider", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [], visual: { allowed: true, required: false, autoExecuteConfidence: 0.9 }, status: "active", steps: [{ id: "click", title: "Click", annotation: "record", records: ["status"], action: { kind: "click" } }] } as CaseDefinition;
    const report = await new FlowExecutor({ driver, reports: new FlowReportStore(root), visionProvider: provider, agentVisionAvailable: true }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "provider-flow" });
    expect(report).toMatchObject({ status: "passed", visualDecision: { source: "provider", kind: "execute", confidence: 0.98 } });
    expect(report.artifacts.files.filter((file) => file.type === "visual")).toHaveLength(6);
  });

  it("requires confirmation for medium confidence and blocks when no vision path exists", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-provider-gates-"));
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: crypto.randomUUID(), capabilities: { platform: "web", actions: ["click"], assertions: [], observations: ["screenshot"], extensions: { viewport: { width: 100, height: 100 } } } }; },
      async executeAction() { return { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return [{ kind: "screenshot", content: Buffer.from("png"), mimeType: "image/png" }]; },
      async closeSession() {},
    };
    const definition = { schemaVersion: "case.v1", name: "gated-case", title: "Gated", description: "Gated", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [], visual: { allowed: true, required: false, autoExecuteConfidence: 0.9 }, status: "active", steps: [{ id: "click", title: "Click", annotation: "record", records: ["status"], action: { kind: "click" } }] } as CaseDefinition;
    const medium: VisionProvider = { identify: async () => ({ provider: "fake", model: "v1", confidence: 0.7, coordinateSpace: "viewport_css_px", candidates: [{ x: 10, y: 20 }] }) };
    await expect(new FlowExecutor({ driver, reports: new FlowReportStore(root), visionProvider: medium, agentVisionAvailable: true }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "medium-flow" }))
      .resolves.toMatchObject({ status: "visual_required", visualDecision: { kind: "confirmation-required" } });
    await expect(new FlowExecutor({ driver, reports: new FlowReportStore(root), agentVisionAvailable: false }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "blocked-flow" }))
      .resolves.toMatchObject({ status: "blocked", error: { code: "VISION_UNAVAILABLE", message: expect.stringContaining("请先配置内置视觉模型") } });
  });

  it("never auto-executes a high-risk action from provider confidence alone", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-high-risk-"));
    let actions = 0;
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "risk", capabilities: { platform: "web", actions: ["click"], assertions: [], observations: ["screenshot"], extensions: { viewport: { width: 100, height: 100 } } } }; },
      async executeAction() { actions += 1; return { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return [{ kind: "screenshot", content: Buffer.from("png"), mimeType: "image/png" }]; },
      async closeSession() {},
    };
    const provider: VisionProvider = { identify: async () => ({ provider: "fake", model: "v1", confidence: 0.99, coordinateSpace: "viewport_css_px", candidates: [{ x: 10, y: 20 }] }) };
    const definition = { schemaVersion: "case.v1", name: "risk-case", title: "Risk", description: "Risk", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [], visual: { allowed: true, required: false, autoExecuteConfidence: 0.9 }, status: "active", steps: [{ id: "pay", title: "Pay", annotation: "record", records: ["status"], sideEffect: "payment", action: { kind: "click" } }] } as CaseDefinition;
    const report = await new FlowExecutor({ driver, reports: new FlowReportStore(root), visionProvider: provider }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "risk-flow" });
    expect(report).toMatchObject({ status: "visual_required", visualDecision: { source: "provider", kind: "confirmation-required", confidence: 0.99 } });
    expect(actions).toBe(1);
  });
});
