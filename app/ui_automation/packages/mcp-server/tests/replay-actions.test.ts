import { describe, expect, it } from "vitest";
import { handleReplayScript, type HandlerContext } from "../src/handlers.js";
import type { AutomationScript, ScriptStep } from "@ui-auto-agent/automation-script";
import type { ActionReq, Locator } from "@ui-auto-agent/driver-contract";

/**
 * replay_script → buildReplayRequest 的动作转换单测（fake driver，无真实浏览器）。
 * 覆盖 7 个扩展 ScriptAction：hover/toggle/scroll_until_visible/upload/download/drag/navigation_history。
 */

const css = (selector: string) => ({ kind: "css" as const, selector });

function makeScript(id: string, steps: ScriptStep[]): AutomationScript {
  return {
    schemaVersion: "m2.v1",
    id,
    name: id,
    source: "manual-recording",
    startUrl: "http://localhost/start",
    inputs: [],
    steps,
    metadata: { warnings: [] },
  };
}

type CapturedAction = { locator: Locator | undefined; request: ActionReq };

function replayContext(captured: CapturedAction[], frameArgs: Array<string | undefined> = []): HandlerContext {
  const driver = {
    createSession: async () => undefined,
    closeSession: async () => undefined,
    action: async (_sessionId: string, _pageId: string | undefined, locator: Locator | undefined, request: ActionReq) => {
      captured.push({ locator, request });
      return {};
    },
    resolveFrameTarget: async (_sessionId: string, _pageId: string | undefined) => "frame-sel",
    resolveLocatorTarget: async (
      _sessionId: string,
      _pageId: string | undefined,
      target: { candidates: Array<{ kind: string; selector?: string }> },
      frameSelector: string | undefined,
    ): Promise<Locator> => {
      frameArgs.push(frameSelector);
      const candidate = target.candidates[0];
      return { kind: "css", selector: candidate?.kind === "css" ? candidate.selector ?? "#target" : "#target" };
    },
  };
  return {
    driver: driver as unknown as HandlerContext["driver"],
    sessionStore: { create: () => undefined, close: async () => undefined } as unknown as HandlerContext["sessionStore"],
    traceStore: { append: () => undefined, storeScreenshot: () => undefined } as unknown as HandlerContext["traceStore"],
    allowlist: {} as HandlerContext["allowlist"],
    scripts: new Map<string, AutomationScript>(),
    workspaceRoot: process.cwd(),
  };
}

async function replayOk(ctx: HandlerContext, id: string): Promise<void> {
  const response = await handleReplayScript(ctx, { script_id: id });
  expect(response.ok, JSON.stringify(response)).toBe(true);
  if (!response.ok) return;
  const report = (response.data as { report: { ok: boolean; steps: Array<{ stepId: string; ok: boolean }> } }).report;
  expect(report.ok, JSON.stringify(report)).toBe(true);
}

describe("mcp-server replay action conversion", () => {
  it("maps the 7 extended actions to driver ActionReq during replay", async () => {
    const captured: CapturedAction[] = [];
    const ctx = replayContext(captured);
    const steps: ScriptStep[] = [
      { id: "s-hover", action: { kind: "hover", target: { candidates: [css("#hover-target")] } } },
      { id: "s-toggle", action: { kind: "toggle", target: { candidates: [css("#toggle-target")] }, checked: true, force: true } },
      { id: "s-toggle-plain", action: { kind: "toggle", target: { candidates: [css("#toggle-plain")] }, checked: false } },
      { id: "s-scroll-until-visible", action: { kind: "scroll_until_visible", target: { candidates: [css("#scroll-target")] }, maxScrolls: 4, stepY: 90 } },
      { id: "s-upload", action: { kind: "upload", target: { candidates: [css("#file-input")] }, filePath: "C:/tmp/a.txt" } },
      { id: "s-download", action: { kind: "download", target: { candidates: [css("#dl-link")] }, suggestedName: "report.pdf" } },
      { id: "s-download-plain", action: { kind: "download", target: { candidates: [css("#dl-bare")] } } },
      { id: "s-drag", action: { kind: "drag", source: { candidates: [css("#drag-source")] }, target: { candidates: [css("#drop-zone")] } } },
      { id: "s-history", action: { kind: "navigation_history", direction: "back" } },
    ];
    const id = `replay-new-actions-${Date.now()}`;
    ctx.scripts.set(id, makeScript(id, steps));
    await replayOk(ctx, id);

    // __start 补导航步在前，随后按序出现 7+2 个扩展动作
    const requests = captured.map((entry) => entry.request);
    expect(requests[0]).toMatchObject({ kind: "navigate" });
    expect(requests).toMatchObject([
      { kind: "navigate" },
      { kind: "hover", locator: { kind: "css", selector: "#hover-target" } },
      { kind: "toggle", locator: { kind: "css", selector: "#toggle-target" }, checked: true, force: true },
      { kind: "toggle", locator: { kind: "css", selector: "#toggle-plain" }, checked: false },
      { kind: "scroll_until_visible", locator: { kind: "css", selector: "#scroll-target" }, maxScrolls: 4, stepY: 90 },
      { kind: "upload", locator: { kind: "css", selector: "#file-input" }, filePath: "C:/tmp/a.txt" },
      { kind: "download", locator: { kind: "css", selector: "#dl-link" }, suggestedName: "report.pdf" },
      { kind: "download", locator: { kind: "css", selector: "#dl-bare" } },
      { kind: "drag", source: { kind: "css", selector: "#drag-source" }, target: { kind: "css", selector: "#drop-zone" } },
      { kind: "navigation_history", direction: "back" },
    ]);
    // 可选字段缺省时不得出现在请求里
    expect(requests[3]).not.toHaveProperty("force");
    expect(requests[7]).not.toHaveProperty("suggestedName");
    // driver 的 locator 参数即 resolveReplayLocator 的解析结果
    expect(captured[1]!.locator).toEqual({ kind: "css", selector: "#hover-target" });
    expect(captured[8]!.locator).toEqual({ kind: "css", selector: "#drag-source" });
  });

  it("passes the resolved frame selector to locator actions but never to drag source/target", async () => {
    const captured: CapturedAction[] = [];
    const frameArgs: Array<string | undefined> = [];
    const ctx = replayContext(captured, frameArgs);
    const frame = { name: "alpha" };
    const steps: ScriptStep[] = [
      { id: "s-frame-hover", context: { frame }, action: { kind: "hover", target: { candidates: [css("#in-frame")] } } },
      { id: "s-frame-drag", context: { frame }, action: { kind: "drag", source: { candidates: [css("#src")] }, target: { candidates: [css("#dst")] } } },
    ];
    const id = `replay-drag-frame-${Date.now()}`;
    ctx.scripts.set(id, makeScript(id, steps));
    await replayOk(ctx, id);

    const requests = captured.map((entry) => entry.request);
    expect(requests[1]).toMatchObject({ kind: "hover", locator: { kind: "css", selector: "#in-frame" } });
    expect(requests[2]).toMatchObject({ kind: "drag", source: { kind: "css", selector: "#src" }, target: { kind: "css", selector: "#dst" } });
    // hover 沿用 frame context；drag 的 source/target 一律以 undefined frameSelector 解析
    expect(frameArgs).toEqual(["frame-sel", undefined, undefined]);
  });
});
