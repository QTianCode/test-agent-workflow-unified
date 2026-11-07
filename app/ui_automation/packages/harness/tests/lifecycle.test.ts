import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FlowExecutor, FlowReportStore, type CaseDefinition, type HarnessDriverPort } from "../src/index.js";

const definition = { schemaVersion: "case.v1", name: "lifecycle", title: "Lifecycle", description: "Lifecycle", platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [], status: "active", steps: [{ id: "wait", title: "Wait", annotation: "wait", records: ["status"], action: { kind: "wait" } }] } as CaseDefinition;

describe("flow lifecycle", () => {
  it("reports timeout and still closes the session", async () => {
    const root = await mkdtemp(join(tmpdir(), "lifecycle-")); let closed = false;
    const driver: HarnessDriverPort = { async createSession() { return { sessionId: "s" }; }, async executeAction() { await new Promise((resolve) => setTimeout(resolve, 50)); return { status: "passed", evidence: [] }; }, async executeAssertion() { return { status: "passed", evidence: [] }; }, async captureEvidence() { return []; }, async closeSession() { closed = true; } };
    const report = await new FlowExecutor({ driver, reports: new FlowReportStore(root) }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "timeout", timeoutMs: 20 });
    expect(report.status).toBe("failed"); expect(report.error?.code).toBe("TIMEOUT"); expect(closed).toBe(true);
  });
});
