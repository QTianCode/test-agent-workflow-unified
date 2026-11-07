import { describe, expect, it } from "vitest";
import { HarnessFacade, FlowReportStore, type HarnessDriverPort } from "../src/index.js";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

describe("HarnessFacade visual candidate", () => {
  it("rejects a candidate for a flow that is not paused", async () => {
    const root = await mkdtemp(join(tmpdir(), "facade-visual-"));
    const driver: HarnessDriverPort = { async createSession() { return { sessionId: "s" }; }, async executeAction() { return { status: "passed", evidence: [] }; }, async executeAssertion() { return { status: "passed", evidence: [] }; }, async captureEvidence() { return []; }, async closeSession() {} };
    const facade = new HarnessFacade({ workspaceRoot: resolve(import.meta.dirname, "../../.."), driver, reports: new FlowReportStore(root) });
    await expect(facade.submitVisualCandidate({ flowRunId: "missing", stepId: "s", candidate: { x: 1, y: 1 } })).rejects.toThrow();
  });

  it("persists visual evidence, rejects duplicate candidates, and resumes exactly once", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "facade-visual-workspace-"));
    const reportsRoot = join(workspaceRoot, "reports");
    const caseRoot = join(workspaceRoot, "cases", "examples", "visual-case");
    await mkdir(join(caseRoot, "scripts"), { recursive: true });
    await writeFile(join(caseRoot, "case.yaml"), [
      "schemaVersion: case.v1", "name: visual-case", "title: Visual", "description: Visual fallback", "platform: web",
      "driver:", "  kind: playwright", "  browser: chromium", "entry:", "  url: http://localhost/", "requiredInputs: []",
      "successAssertions: []", "visual:", "  allowed: true", "  required: false", "  autoExecuteConfidence: 0.9", "status: active",
      "steps:", "  - id: click", "    title: Click target", "    annotation: visual target", "    records: [status]", "    action:", "      kind: click",
    ].join("\n"));
    await writeFile(join(caseRoot, "current.json"), JSON.stringify({ case: "visual-case", currentVersion: "v001" }));
    await writeFile(join(caseRoot, "scripts", "v001.json"), JSON.stringify({ schemaVersion: "case-script.v1", caseName: "visual-case", version: "v001", script: {}, createdAt: "2026-08-20T00:00:00.000Z" }));
    let actionCount = 0;
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: "visual", capabilities: { platform: "web", actions: ["click"], assertions: [], observations: ["screenshot"], extensions: { viewport: { width: 100, height: 80 } } } }; },
      async executeAction() { actionCount += 1; return actionCount === 1 ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } } : { status: "passed", evidence: [] }; },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return [{ kind: "screenshot", content: Buffer.from("png-bytes"), mimeType: "image/png" }]; },
      async closeSession() {},
    };
    const facade = new HarnessFacade({ workspaceRoot, driver, reportsRoot });

    const paused = await facade.runFlow({ caseName: "visual-case", source: "example", inputs: {}, flowRunId: "visual-flow" });
    expect(paused.status).toBe("visual_required");
    // 归档模式下证据落在 evidence/attempt-NNN/ 分类内,path 记相对请求根的完整路径。
    expect(paused.artifacts.files).toEqual(expect.arrayContaining([expect.objectContaining({ type: "visual", path: "evidence/attempt-001/visual/click-screenshot.png" })]));
    // 请求目录名由时间与模型生成,不再等于 flowRunId,因此从磁盘发现它。
    const [requestRunId] = await readdir(join(reportsRoot, "visual-case"));
    await expect(readFile(join(reportsRoot, "visual-case", requestRunId!, "evidence", "attempt-001", "visual", "click-screenshot.png"), "utf8")).resolves.toBe("png-bytes");

    await expect(facade.submitVisualCandidate({ flowRunId: "visual-flow", stepId: "click", candidate: { kind: "point", x: 20, y: 30 }, confidence: 0.98, reason: "visible target", confirmed: true })).resolves.toEqual({ status: "accepted" });
    const pausedManifest = await facade.getFlowReport("visual-flow");
    expect(pausedManifest.visualDecision).toMatchObject({ source: "awaiting-host", kind: "agent-vision-required" });
    expect(pausedManifest.artifacts.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: "evidence/attempt-001/visual/click-candidate.json" })]));
    await expect(facade.submitVisualCandidate({ flowRunId: "visual-flow", stepId: "click", candidate: { kind: "point", x: 20, y: 30 }, confirmed: true })).rejects.toMatchObject({ code: "VISUAL_CANDIDATE_ALREADY_SUBMITTED" });
    await expect(facade.submitVisualCandidate({ flowRunId: "visual-flow", stepId: "click", candidate: { kind: "box", x: 90, y: 70, width: 20, height: 20 }, confirmed: true })).rejects.toMatchObject({ code: "INVALID_VISUAL_CANDIDATE" });

    await expect(facade.resumeFlow("visual-flow")).resolves.toMatchObject({ status: "passed" });
    await expect(facade.getFlowReport("visual-flow")).resolves.toMatchObject({ status: "passed", visualDecision: expect.objectContaining({ source: "host-agent", confidence: 0.98, reason: "visible target" }) });
    await expect(facade.resumeFlow("visual-flow")).rejects.toMatchObject({ code: "VISUAL_CANDIDATE_NOT_SUBMITTED" });

    // 报告里登记的每条产物路径都必须能在归档里读到。产物 path 已相对请求根,
    // 与 manifest 记录一致,readFlowArtifact 可直接解析。
    const final = await facade.getFlowReport("visual-flow");
    for (const file of final.artifacts.files) {
      await expect(facade.readFlowArtifact("visual-flow", file.path), `artifact ${file.path} should exist`).resolves.toBeDefined();
    }
  });

  it("rejects a concurrent second resume before executing twice", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "facade-visual-concurrent-"));
    const caseRoot = join(workspaceRoot, "cases", "examples", "visual-case");
    await mkdir(join(caseRoot, "scripts"), { recursive: true });
    await writeFile(join(caseRoot, "case.yaml"), ["schemaVersion: case.v1", "name: visual-case", "title: Visual", "description: Visual", "platform: web", "driver:", "  kind: playwright", "  browser: chromium", "entry:", "  url: http://localhost/", "requiredInputs: []", "successAssertions: []", "visual:", "  allowed: true", "  required: false", "  autoExecuteConfidence: 0.9", "status: active", "steps:", "  - id: click", "    title: Click", "    annotation: visual", "    records: [status]", "    action:", "      kind: click"].join("\n"));
    await writeFile(join(caseRoot, "current.json"), JSON.stringify({ case: "visual-case", currentVersion: "v001" }));
    await writeFile(join(caseRoot, "scripts", "v001.json"), JSON.stringify({ schemaVersion: "case-script.v1", caseName: "visual-case", version: "v001", script: {}, createdAt: "2026-08-20T00:00:00.000Z" }));
    let actions = 0;
    const driver: HarnessDriverPort = { async createSession() { return { sessionId: "concurrent", capabilities: { platform: "web", actions: [], assertions: [], observations: [], extensions: { viewport: { width: 100, height: 100 } } } }; }, async executeAction() { actions += 1; if (actions === 1) return { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } }; await new Promise((resolve) => setTimeout(resolve, 30)); return { status: "passed", evidence: [] }; }, async executeAssertion() { return { status: "passed", evidence: [] }; }, async captureEvidence() { return [{ kind: "screenshot", content: Buffer.from("png"), mimeType: "image/png" }]; }, async closeSession() {} };
    const facade = new HarnessFacade({ workspaceRoot, driver, reportsRoot: join(workspaceRoot, "reports") });
    await facade.runFlow({ caseName: "visual-case", source: "example", inputs: {}, flowRunId: "concurrent-flow" });
    await facade.submitVisualCandidate({ flowRunId: "concurrent-flow", stepId: "click", candidate: { kind: "point", x: 10, y: 10 }, confirmed: true });
    const results = await Promise.allSettled([facade.resumeFlow("concurrent-flow"), facade.resumeFlow("concurrent-flow")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")[0]).toMatchObject({ reason: { code: "CONFLICT" } });
    expect(actions).toBe(2);
  });
});
