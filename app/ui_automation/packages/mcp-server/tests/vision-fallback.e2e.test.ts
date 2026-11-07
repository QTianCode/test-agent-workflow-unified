import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { InMemoryTraceStore } from "@ui-auto-agent/observability";
import { InMemorySessionStore } from "@ui-auto-agent/session-store";
import { parseAllowlist } from "@ui-auto-agent/security-policy";
import { buildServer } from "../src/server.js";
import type { HandlerContext, ManageableDriver } from "../src/handlers.js";

const driver = { capabilities: {}, dispose: vi.fn() } as unknown as ManageableDriver;

describe("MCP visual fallback", () => {
  it("returns actual screenshot image content and delegates the complete resume lifecycle", async () => {
    const report = { schemaVersion: "flow-report.v2", flowRunId: "visual-flow", status: "visual_required", visualRequest: { stepId: "click", targetDescription: "Click", evidence: [{ kind: "screenshot", path: "visual/click.png", mimeType: "image/png" }] } };
    const harness = {
      listCases: vi.fn(), validateCase: vi.fn(), createCase: vi.fn(), runFlow: vi.fn(),
      getFlowReport: vi.fn().mockResolvedValue(report), readFlowArtifact: vi.fn().mockResolvedValue(Buffer.from("visual-image")),
      submitVisualCandidate: vi.fn().mockResolvedValue({ status: "accepted" }), resumeFlow: vi.fn().mockResolvedValue({ ...report, status: "passed" }),
    };
    const ctx = { driver, sessionStore: new InMemorySessionStore(), traceStore: new InMemoryTraceStore(), allowlist: parseAllowlist([]), scripts: new Map(), harness } as unknown as HandlerContext;
    const server = buildServer(ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "visual-test", version: "1" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const request = await client.callTool({ name: "get_visual_request", arguments: { flow_run_id: "visual-flow" } });
      const requestContent = request.content as Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
      expect(requestContent.find((item) => item.type === "image")).toMatchObject({ type: "image", mimeType: "image/png", data: Buffer.from("visual-image").toString("base64") });
      expect(requestContent.find((item) => item.type === "text")).toMatchObject({ type: "text", text: expect.stringContaining("visual_required") });
      await client.callTool({ name: "submit_visual_candidate", arguments: { flow_run_id: "visual-flow", step_id: "click", candidate: { kind: "box", x: 10, y: 20, width: 30, height: 40 }, confidence: 0.97, reason: "target", confirmed: true } });
      expect(harness.submitVisualCandidate).toHaveBeenCalledWith({ flowRunId: "visual-flow", stepId: "click", candidate: { kind: "box", x: 10, y: 20, width: 30, height: 40 }, confidence: 0.97, reason: "target", confirmed: true });
      const resumed = await client.callTool({ name: "resume_flow", arguments: { flow_run_id: "visual-flow", confirmed: true } });
      const resumedText = (resumed.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text");
      expect(resumedText?.type === "text" && resumedText.text !== undefined ? JSON.parse(resumedText.text) : undefined).toMatchObject({ ok: true, data: { status: "passed" } });
    } finally {
      await client.close(); await server.close(); ctx.sessionStore.dispose();
    }
  });

  it.each([
    ["VISUAL_STEP_NOT_PAUSED", "expired paused step"],
    ["INVALID_VISUAL_CANDIDATE", "out-of-viewport candidate"],
    ["VISUAL_CANDIDATE_ALREADY_SUBMITTED", "duplicate candidate"],
  ])("preserves the %s domain error for an %s", async (code) => {
    const harness = {
      listCases: vi.fn(), validateCase: vi.fn(), createCase: vi.fn(), runFlow: vi.fn(), getFlowReport: vi.fn(),
      submitVisualCandidate: vi.fn().mockRejectedValue(Object.assign(new Error(code), { code })),
    };
    const ctx = { driver, sessionStore: new InMemorySessionStore(), traceStore: new InMemoryTraceStore(), allowlist: parseAllowlist([]), scripts: new Map(), harness } as unknown as HandlerContext;
    const server = buildServer(ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "visual-errors", version: "1" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const result = await client.callTool({ name: "submit_visual_candidate", arguments: { flow_run_id: "visual-flow", step_id: "click", candidate: { kind: "point", x: 10, y: 20 }, confirmed: true } });
      const text = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")?.text;
      expect(text === undefined ? undefined : JSON.parse(text)).toMatchObject({ ok: false, error: { code } });
    } finally {
      await client.close(); await server.close(); ctx.sessionStore.dispose();
    }
  });
});
