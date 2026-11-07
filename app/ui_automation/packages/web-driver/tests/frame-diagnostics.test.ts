import { describe, expect, it } from "vitest";
import { ErrorCode } from "@ui-auto-agent/driver-contract";
import { diagnoseFrame, installFrameDiagnostics, recordBlockedSubrequest, summarizePageDiagnostics, type FrameDiagnostic } from "../src/frame-diagnostics.js";
import { resolveFrame } from "../src/frame-utils.js";

describe("frame diagnostics", () => {
  it("installs console, pageerror, requestfailed and response listeners independently of guard settings", () => {
    const listeners = new Map<string, (value: any) => void>();
    const page = { on: (event: string, callback: (value: any) => void) => { listeners.set(event, callback); } } as never;
    installFrameDiagnostics(page);
    listeners.get("console")?.({ type: () => "error", text: () => "console failure" });
    listeners.get("pageerror")?.(new Error("page failure"));
    listeners.get("requestfailed")?.({ url: () => "https://example.test/api", method: () => "GET", failure: () => ({ errorText: "net::ERR_FAILED" }) });
    listeners.get("response")?.({ url: () => "https://example.test/500", status: () => 500, statusText: () => "Server Error" });
    expect(listeners.size).toBe(4);
  });

  it("records blocked subrequests with a safe host-level summary", () => {
    const page = { on: () => undefined } as never;
    installFrameDiagnostics(page);
    recordBlockedSubrequest(page, {
      url: "https://test1-go-micro.rrzuji.com/order/v3orderList?token=secret",
      method: "GET",
      reason: "subrequest host is not in allowlist",
    });

    expect(summarizePageDiagnostics(page)).toMatchObject({
      blockedSubrequests: [{ host: "test1-go-micro.rrzuji.com", method: "GET", reason: "subrequest host is not in allowlist" }],
    });
    expect(JSON.stringify(summarizePageDiagnostics(page))).not.toContain("token=secret");
  });

  it("strips query and hash values from stored blocked-subrequest evidence", async () => {
    const page = { on: () => undefined, screenshot: async () => Buffer.from("png") } as never;
    installFrameDiagnostics(page);
    recordBlockedSubrequest(page, {
      url: "https://test1-go-mid.rrzuji.com/component/filter?access_token=secret#fragment",
      method: "GET",
      reason: "subrequest host is not in allowlist",
    });
    const frame = { url: () => "https://test34-admin-vue.rrzuji.com/order/manage/admin-list", evaluate: async () => ({ body: true, childCount: 0, businessNodeCount: 1 }) } as never;
    const diagnostic = await diagnoseFrame(page, frame, { selector: "iframe#view" });
    expect(diagnostic.blockedSubrequests[0]?.url).toBe("https://test1-go-mid.rrzuji.com/component/filter");
  });

  it("exposes the required diagnostic fields", async () => {
    const page = {
      on: () => undefined,
      screenshot: async () => Buffer.from("png"),
    } as never;
    const frame = {
      url: () => "https://example.test/embed",
      evaluate: async () => ({ body: true, childCount: 0, businessNodeCount: 0 }),
      waitForLoadState: async () => undefined,
    } as never;
    const diagnostic: FrameDiagnostic = await diagnoseFrame(page, frame, { selector: "iframe#app" });
    expect(diagnostic).toMatchObject({
      target: { selector: "iframe#app" },
      frameUrl: "https://example.test/embed",
      loadState: expect.any(String),
      contentSummary: expect.any(Object),
      console: expect.any(Array),
      pageErrors: expect.any(Array),
      failedRequests: expect.any(Array),
      recentResponses: expect.any(Array),
      screenshotRef: expect.stringContaining("evidence/screenshots/"),
    });
    expect(diagnostic.screenshotContent).toEqual(Buffer.from("png"));
  });

  it("marks an empty frame as unavailable instead of ordinary not found", async () => {
    const page = { on: () => undefined } as never;
    const frame = {
      url: () => "https://example.test/empty",
      evaluate: async () => ({ body: true, childCount: 0, businessNodeCount: 0 }),
      waitForLoadState: async () => undefined,
    } as never;
    const diagnostic = await diagnoseFrame(page, frame, { name: "empty" });
    expect(diagnostic.contentSummary.businessNodeCount).toBe(0);
    expect(ErrorCode.FRAME_CONTENT_UNAVAILABLE).toBe("FRAME_CONTENT_UNAVAILABLE");
    const pageWithFrames = { url: () => "https://example.test/host", frames: () => [frame], on: () => undefined, screenshot: async () => Buffer.from("png") } as never;
    (frame as any).parentFrame = () => ({ });
    (frame as any).name = () => "empty";
    (frame as any).frameElement = async () => ({ evaluate: async () => true, dispose: async () => undefined });
    await expect(resolveFrame(pageWithFrames, { name: "empty" }, "session", undefined, { appearPollMs: 20, contentPollMs: 20, pollIntervalMs: 5 })).rejects.toMatchObject({ code: "FRAME_CONTENT_UNAVAILABLE", diagnostic: { contentSummary: { businessNodeCount: 0 }, screenshotRef: expect.stringContaining("evidence/screenshots/") } });
  });

  it("diagnoses missing and ambiguous frame targets", async () => {
    const page = { url: () => "https://example.test/host", frames: () => [], on: () => undefined, screenshot: async () => Buffer.from("png") } as never;
    await expect(resolveFrame(page, { selector: "iframe#missing" }, "session", undefined, { appearPollMs: 20, pollIntervalMs: 5 })).rejects.toMatchObject({ code: "FRAME_NOT_FOUND", diagnostic: { target: { selector: "iframe#missing" }, traceStepRef: expect.any(String) } });
  });
});
