import { describe, expect, it } from "vitest";
import type { AssertionReq } from "../src/assertions.js";
import type { FrameTarget } from "../src/locator.js";

describe("assertion contracts", () => {
  it("allows locator assertions to target a frame", () => {
    const frame: FrameTarget = { selector: "iframe#view" };
    const request: AssertionReq = {
      kind: "text",
      locator: { kind: "text", text: "订单号" },
      expected: "订单号-001",
      frame,
    };

    expect(request.frame).toEqual(frame);
  });
});
