import { describe, expect, it } from "vitest";
import type { FrameTarget, ObsReq, ReadAttrRequest, ReadTextRequest, SnapshotRequest } from "../src/observations.js";
import type { ClickAction, DragAction, WaitAction } from "../src/actions.js";
import type { ObservationResult, ReadTextResult } from "../src/results.js";

describe("observation contracts", () => {
  it("allows snapshot requests to target a frame", () => {
    const frame: FrameTarget = {
      selector: "iframe#view",
      urlPattern: "test34-admin-vue.rrzuji.com/order/manage/admin-list",
    };
    const request: SnapshotRequest = { kind: "snapshot", frame };

    expect(request.frame).toEqual(frame);
  });

  it("supports frame-scoped read_text observations", () => {
    const request: ReadTextRequest = {
      kind: "read_text",
      frame: { selector: "iframe#view" },
      locator: { kind: "text", text: "订单号" },
    };
    const observation: ObsReq = request;

    const supportedObservationKinds = ["snapshot", "screenshot", "read_attr", "read_text"];
    expect(supportedObservationKinds).toContain(request.kind);
    expect(observation).toMatchObject({ kind: "read_text", frame: { selector: "iframe#view" } });
  });

  it("allows read_attr observations to target a frame", () => {
    const request: ReadAttrRequest = {
      kind: "read_attr",
      locator: { kind: "css", selector: "[data-order-id]" },
      attrs: ["data-order-id"],
      frame: { name: "content" },
    };

    expect(request.frame).toEqual({ name: "content" });
  });

  it("accepts read_text results and frame context on locator actions", () => {
    const result: ReadTextResult = { value: "订单号-001" };
    const observation: ObservationResult = result;
    const click: ClickAction = {
      kind: "click",
      locator: { kind: "text", text: "查 询" },
      context: { frame: { selector: "iframe#view" } },
    };
    const drag: DragAction = {
      kind: "drag",
      source: { kind: "text", text: "来源" },
      target: { kind: "text", text: "目标" },
      context: { frame: { selector: "iframe#view" } },
    };
    const wait: WaitAction = {
      kind: "wait",
      condition: { type: "locator-visible", locator: { kind: "text", text: "订单号" } },
      context: { frame: { selector: "iframe#view" } },
    };

    expect(observation).toEqual(result);
    expect(click.context?.frame?.selector).toBe("iframe#view");
    expect(drag.context?.frame?.selector).toBe("iframe#view");
    expect(wait.context?.frame?.selector).toBe("iframe#view");
  });
});
