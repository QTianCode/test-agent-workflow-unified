import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FlowReportStore } from "../src/flow-report.js";

describe("frame evidence", () => {
  it("serializes frame diagnostics under evidence/frame and screenshots separately", async () => {
    const root = await mkdtemp(join(tmpdir(), "ui-frame-evidence-"));
    const store = new FlowReportStore(root);
    const result = await store.persistFrameEvidence("run-1", "step-1", {
      kind: "frame-diagnostic",
      diagnostic: { target: { selector: "iframe#app" }, frameUrl: "about:blank", loadState: "loaded" },
    });
    expect(result.evidence[0]).toMatchObject({ kind: "frame-diagnostic", path: "evidence/frame/step-1.json" });
    expect(await readFile(join(root, "run-1", "evidence", "frame", "step-1.json"), "utf8")).toContain("iframe#app");
  });

  it("persists frame screenshot content under evidence/screenshots and returns ref", async () => {
    const root = await mkdtemp(join(tmpdir(), "ui-frame-evidence-shot-"));
    const store = new FlowReportStore(root);
    const result = await store.persistFrameEvidence("run-2", "step-2", {
      kind: "frame-diagnostic",
      diagnostic: { target: { selector: "iframe#app" }, screenshotRef: "evidence/screenshots/step-2.png", screenshotContent: Buffer.from("png") },
    });
    expect(result.evidence[0]).toMatchObject({ path: "evidence/frame/step-2.json" });
    expect(await readFile(join(root, "run-2", "evidence", "screenshots", "step-2-frame.png"), "utf8")).toBe("png");
  });

  it("renames the driver's URL-encoded screenshot suggestion to a stepId-based name", async () => {
    const root = await mkdtemp(join(tmpdir(), "ui-frame-evidence-name-"));
    const store = new FlowReportStore(root);
    // driver 建议名是整条 URL 的 encodeURIComponent 结果,既不可读又接近路径长度上限。
    const result = await store.persistFrameEvidence("run-4", "wait-url-v4", {
      kind: "frame-diagnostic",
      diagnostic: {
        target: { selector: "iframe#app" },
        frameUrl: "https://test34-admin.rrzuji.com/site/login",
        screenshotRef: "evidence/screenshots/frame-https%3A%2F%2Ftest34-admin.rrzuji.com%2Fsite%2Flogin.png",
        screenshotContent: Buffer.from("png"),
      },
    });

    expect(result.files.map((file) => file.path)).toContain("evidence/screenshots/wait-url-v4-frame.png");
    expect(result.files.every((file) => !file.path.includes("%3A"))).toBe(true);
    expect(await readFile(join(root, "run-4", "evidence", "screenshots", "wait-url-v4-frame.png"), "utf8")).toBe("png");
    // 诊断里回填改名后的 ref;frameUrl 仍按脱敏策略剔除,不因改名而回灌 URL。
    const diagnostic = JSON.parse(await readFile(join(root, "run-4", "evidence", "frame", "wait-url-v4.json"), "utf8"));
    expect(diagnostic.screenshotRef).toBe("evidence/screenshots/wait-url-v4-frame.png");
    expect(JSON.stringify(diagnostic)).not.toContain("test34-admin.rrzuji.com");
  });

  it("persists only summarized frame diagnostics without raw secrets or URLs", async () => {
    const root = await mkdtemp(join(tmpdir(), "ui-frame-evidence-redact-"));
    const store = new FlowReportStore(root);
    await store.persistFrameEvidence("run-3", "step-3", {
      kind: "frame-diagnostic",
      diagnostic: {
        target: { selector: "iframe#app" }, frameUrl: "https://private.test/token=secret",
        contentSummary: { hasDocument: false, bodyChildCount: 0, businessNodeCount: 0 },
        console: [{ type: "error", text: "password=fixture-secret" }], pageErrors: ["token=fixture-secret"],
        failedRequests: [{ url: "https://private.test/authorization=secret", method: "GET" }], recentResponses: [],
      },
    });
    const content = await readFile(join(root, "run-3", "evidence", "frame", "step-3.json"), "utf8");
    expect(content).toContain("redacted");
    expect(content).not.toContain("fixture-secret");
    expect(content).not.toContain("private.test");
  });
});
