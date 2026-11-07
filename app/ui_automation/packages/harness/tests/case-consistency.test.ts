import { describe, expect, it } from "vitest";
import { compareFrameTargets, validateActionCapability } from "../src/case-consistency.js";

describe("case consistency", () => {
  it("normalizes equivalent frame targets", () => {
    expect(compareFrameTargets({ selector: "iframe#view", urlPattern: "admin-list" }, { selector: "iframe#view" })).toEqual([
      { field: "urlPattern", left: "admin-list", right: "" },
    ]);
  });

  it("reports unsupported actions", () => {
    expect(validateActionCapability("wait", ["click"])).toMatchObject({ status: "blocked", action: "wait" });
    expect(validateActionCapability("click", ["click"])).toMatchObject({ status: "confirmed" });
  });
});
