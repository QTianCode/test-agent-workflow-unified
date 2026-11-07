import { describe, expect, it } from "vitest";
import { classifyVisualVerification } from "../src/index.js";

describe("classifyVisualVerification", () => {
  it("returns unavailable without both before and after screenshots", () => {
    expect(classifyVisualVerification({ beforeScreenshotPath: "before.png" })).toBe("unavailable");
    expect(classifyVisualVerification({ afterScreenshotPath: "after.png" })).toBe("unavailable");
  });

  it("returns passed when the target region state is confirmed", () => {
    expect(classifyVisualVerification({ beforeScreenshotPath: "b.png", afterScreenshotPath: "a.png", targetStateConfirmed: true })).toBe("passed");
  });

  it("returns passed when the expected state matches the actual state", () => {
    expect(classifyVisualVerification({
      beforeScreenshotPath: "b.png",
      afterScreenshotPath: "a.png",
      expectedState: "clicked:center",
      actualState: "clicked:center",
    })).toBe("passed");
  });

  it("returns mismatch when the expected state differs from the actual state", () => {
    expect(classifyVisualVerification({
      beforeScreenshotPath: "b.png",
      afterScreenshotPath: "a.png",
      expectedState: "clicked:center",
      actualState: "idle",
    })).toBe("mismatch");
  });

  it("returns unavailable when screenshots exist but no state evidence is present", () => {
    expect(classifyVisualVerification({ beforeScreenshotPath: "b.png", afterScreenshotPath: "a.png" })).toBe("unavailable");
  });
});
