import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import { HarnessFacade } from "@ui-auto-agent/harness";
import { PlaywrightDriver, WebHarnessDriverAdapter } from "@ui-auto-agent/web-driver";
import { buildServer, createContext } from "@ui-auto-agent/mcp-server";
import { parseAllowlist } from "@ui-auto-agent/security-policy";

const workspaceRoot = resolve(import.meta.dirname, "../../..");
let fixture: FixtureServerHandle;

beforeAll(async () => { fixture = await startFixtureServer(3000); process.env.URL_ALLOWLIST = "localhost"; });
afterAll(async () => { await fixture.close(); });

describe("real Host visual fallback fixture", () => {
  it("pauses with real PNG evidence, exposes MCP image, then resumes the same session", async () => {
    const reportsRoot = await mkdtemp(join(resolve(process.env.TEMP ?? "."), "host-visual-reports-"));
    const driver = new PlaywrightDriver({ allowlist: parseAllowlist(["localhost"]) });
    const sessions: string[] = [];
    const adapter = new WebHarnessDriverAdapter(driver, { sessionIdFactory: () => { const id = `visual-${sessions.length + 1}`; sessions.push(id); return id; } });
    const facade = new HarnessFacade({ workspaceRoot, reportsRoot, driver: adapter });
    const report = await facade.runFlow({ caseName: "visual-fallback", source: "example", inputs: {}, flowRunId: "visual-host-e2e" });
    expect(report.status).toBe("visual_required");
    expect(report.visualDecision).toMatchObject({ source: "awaiting-host", kind: "agent-vision-required" });
    const png = report.artifacts.files.find((file) => file.path.endsWith(".png"));
    expect(png).toBeDefined();
    const pngBytes = await facade.readFlowArtifact(report.flowRunId, png!.path);
    expect(Buffer.from(pngBytes).subarray(0, 8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));

    const created = createContext({ workspaceRoot, reportsRoot });
    created.ctx.harness = facade;
    created.ctx.driver = driver;
    const server = buildServer(created.ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "host-visual-fixture", version: "1" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const request = await client.callTool({ name: "get_visual_request", arguments: { flow_run_id: report.flowRunId } });
      const image = (request.content as Array<{ type: string; data?: string; mimeType?: string }>).find((item) => item.type === "image");
      expect(image).toMatchObject({ mimeType: "image/png" });
      expect(Buffer.from(image!.data!, "base64")).toEqual(pngBytes);
      const candidate = await client.callTool({ name: "submit_visual_candidate", arguments: { flow_run_id: report.flowRunId, step_id: "click-target", candidate: { kind: "box", x: 80, y: 80, width: 220, height: 80 }, confirmed: true } });
      expect(candidate).toBeDefined();
      const resumed = await client.callTool({ name: "resume_flow", arguments: { flow_run_id: report.flowRunId, confirmed: true } });
      const text = (resumed.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")?.text;
      expect(text).toContain('"status":"passed"');
      const finalReport = await facade.getFlowReport(report.flowRunId);
      expect(finalReport.visualRequest).toBeUndefined();
      // 归档模式下视觉产物落在 evidence/attempt-NNN/visual/ 下,报告登记的路径必须与磁盘一致。
      for (const path of ["evidence/attempt-001/visual/click-target-screenshot.png", "evidence/attempt-001/visual/click-target-request.json", "evidence/attempt-001/visual/click-target-candidate.json", "evidence/attempt-001/visual/click-target-decision.json"]) {
        expect(finalReport.artifacts.files.some((file) => file.path === path)).toBe(true);
        await facade.readFlowArtifact(report.flowRunId, path);
      }
      const persistedRequest = JSON.parse((await facade.readFlowArtifact(report.flowRunId, "evidence/attempt-001/visual/click-target-request.json")).toString("utf8"));
      expect(persistedRequest).toMatchObject({ targetDescription: report.visualRequest!.targetDescription });
      expect(persistedRequest.image).toMatchObject({ width: expect.any(Number), height: expect.any(Number) });
      expect(report.visualRequest!.evidence.some((item) => item.path === "evidence/attempt-001/visual/click-target-screenshot.png")).toBe(true);
      const decision = JSON.parse((await facade.readFlowArtifact(report.flowRunId, "evidence/attempt-001/visual/click-target-decision.json")).toString("utf8"));
      expect(decision).toMatchObject(finalReport.visualDecision!);
      expect(sessions).toEqual(["visual-1"]);
    } finally {
      await client.close(); await server.close(); created.ctx.sessionStore.dispose(); await driver.dispose(); await rm(reportsRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
