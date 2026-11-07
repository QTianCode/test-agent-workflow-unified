import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EVIDENCE_POLICY,
  mergeEvidencePolicy,
  shouldCaptureEvidence,
  selectEvidenceArtifacts,
  toEvidenceManifestEntry,
} from "../src/evidence-policy.js";
import { FlowExecutor } from "../src/flow-executor.js";
import { FlowReportStore } from "../src/flow-report.js";
import type { CaseDefinition } from "../src/case-schema.js";
import type { HarnessDriverPort } from "../src/driver-port.js";

describe("per-step evidence policy", () => {
  it("merges case defaults with local step overrides without enabling full-step capture", () => {
    expect(DEFAULT_EVIDENCE_POLICY).toEqual({
      on: ["failure", "frame-resolution"],
      include: ["snapshot", "screenshot", "console", "network-summary"],
    });
    expect(mergeEvidencePolicy(DEFAULT_EVIDENCE_POLICY, { on: ["navigation"], include: ["screenshot"] }))
      .toEqual({ on: ["navigation"], include: ["screenshot"] });
    expect(mergeEvidencePolicy(DEFAULT_EVIDENCE_POLICY, { include: ["snapshot"] }))
      .toEqual({ on: ["failure", "frame-resolution"], include: ["snapshot"] });
    expect(shouldCaptureEvidence(DEFAULT_EVIDENCE_POLICY, "success")).toBe(false);
    expect(shouldCaptureEvidence(DEFAULT_EVIDENCE_POLICY, "failure")).toBe(true);
  });

  it("keeps only whitelisted artifact kinds and records redaction metadata", () => {
    expect(selectEvidenceArtifacts({ on: ["failure"], include: ["snapshot", "screenshot"] }, [
      "snapshot", "screenshot", "console", "network-summary", "trace" as never,
    ])).toEqual(["snapshot", "screenshot"]);
    expect(toEvidenceManifestEntry({ stepId: "search", source: "strategy", category: "screenshot" }))
      .toEqual({ stepId: "search", source: "strategy", category: "screenshot", redacted: false });
    expect(toEvidenceManifestEntry({ stepId: "login", source: "driver", category: "console", redacted: true }))
      .toEqual({ stepId: "login", source: "driver", category: "console", redacted: true });
  });

  it("captures navigation and failure evidence through the configured strategy", async () => {
    const root = await mkdtemp(join(tmpdir(), "evidence-policy-"));
    const captures: Array<{ reason: string; include?: string[] }> = [];
    let actionCount = 0;
    const driver: HarnessDriverPort = {
      createSession: async () => ({ sessionId: "session-1" }),
      executeAction: async () => {
        actionCount += 1;
        return actionCount === 3
          ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } }
          : { status: "passed", evidence: [] };
      },
      executeAssertion: async () => ({ status: "passed", evidence: [] }),
      captureEvidence: async (_session, reason, include) => {
        captures.push(include === undefined ? { reason } : { reason, include });
        return (include ?? []).map((kind) => ({ kind: kind as "snapshot" | "screenshot" | "console" | "network-summary", description: reason }));
      },
      closeSession: async () => undefined,
    };
    const definition: CaseDefinition = {
      schemaVersion: "case.v1", name: "evidence-case", title: "Evidence", description: "Evidence policy",
      platform: "web", driver: { kind: "playwright", browser: "chromium" }, entry: { url: "http://localhost/start" },
      requiredInputs: [], successAssertions: [], retry: { maxAttemptsPerStep: 1, maxFlowRestarts: 0, visualMaxAttempts: 1 }, status: "active",
      steps: [
        { id: "plain", title: "Plain", annotation: "plain", records: ["status"], action: { kind: "click" } },
        { id: "nav", title: "Nav", annotation: "nav", records: ["status"], action: { kind: "navigate", url: "http://localhost/next" }, evidence: { on: ["navigation"], include: ["screenshot"] } },
        { id: "fail", title: "Fail", annotation: "fail", records: ["status"], action: { kind: "click" } },
      ],
    };
    const report = await new FlowExecutor({ driver, reports: new FlowReportStore(root) }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "run-1" });
    expect(report.status).toBe("failed");
    expect(captures).toEqual([
      { reason: "navigation evidence for Nav", include: ["screenshot"] },
      { reason: "failure evidence for Fail", include: ["snapshot", "screenshot", "console", "network-summary"] },
    ]);
    const manifest = JSON.parse(await readFile(join(root, "run-1", "evidence", "manifest.json"), "utf8"));
    expect(manifest.artifacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ stepId: "nav", source: "strategy", category: "screenshot", redacted: false }),
    ]));
  });

  it("uses frame-resolution and explicit case-authoring events", async () => {
    const captures: string[] = [];
    let count = 0;
    const driver: HarnessDriverPort = {
      createSession: async () => ({ sessionId: "s" }),
      executeAction: async () => {
        count += 1;
        return count === 1 ? { status: "failed", evidence: [], error: { code: "FRAME_NOT_FOUND", message: "frame" } } : { status: "passed", evidence: [] };
      },
      executeAssertion: async () => ({ status: "passed", evidence: [] }),
      captureEvidence: async (_session, reason) => { captures.push(reason); return []; },
      closeSession: async () => undefined,
    };
    const definition = {
      schemaVersion: "case.v1", name: "frame-policy", title: "Frame", description: "Frame", platform: "web" as const,
      driver: { kind: "playwright", browser: "chromium" as const }, entry: { url: "http://localhost" }, requiredInputs: [], successAssertions: [],
      retry: { maxAttemptsPerStep: 1, maxFlowRestarts: 0, visualMaxAttempts: 1 }, status: "active" as const,
      evidence: { on: ["frame-resolution", "case-authoring" as const], include: ["snapshot" as const] },
      steps: [{ id: "frame", title: "Frame", annotation: "frame", records: ["status"], context: { frame: { selector: "iframe#x" } }, action: { kind: "click" } }],
    } satisfies CaseDefinition;
    const root = await mkdtemp(join(tmpdir(), "evidence-frame-event-"));
    await new FlowExecutor({ driver, reports: new FlowReportStore(root) }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: {}, flowRunId: "run", evidenceEvents: ["case-authoring"] });
    expect(captures).toEqual(["frame-resolution evidence for Frame"]);
  });
});
