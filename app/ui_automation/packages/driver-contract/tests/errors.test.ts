import { describe, it, expect } from "vitest";
import { AppError, ErrorCode, isAppError } from "../src/errors.js";

describe("errors", () => {
  it("STALE_REF means snapshotId is stale for the page", () => {
    const err = new AppError(
      ErrorCode.STALE_REF,
      "snapshot snap-001 is stale for page page-1",
      { sessionId: "s-1", stepRef: "step-3" },
    );
    expect(err.code).toBe(ErrorCode.STALE_REF);
    expect(err.sessionId).toBe("s-1");
    expect(err.stepRef).toBe("step-3");
    expect(err.screenshotRef).toBeUndefined();
  });

  it("AMBIGUOUS_PAGE means multiple pages and no pageId given", () => {
    const err = new AppError(
      ErrorCode.AMBIGUOUS_PAGE,
      "multiple pages open, pageId required",
      { sessionId: "s-1" },
    );
    expect(err.code).toBe("AMBIGUOUS_PAGE");
  });

  it("PAGE_NOT_FOUND identifies a missing semantic page", () => {
    const err = new AppError(
      ErrorCode.PAGE_NOT_FOUND,
      "semantic page matched no page",
      { sessionId: "session-fresh" },
    );
    expect(err.code).toBe("PAGE_NOT_FOUND");
    expect(err.sessionId).toBe("session-fresh");
  });

  it("carries optional screenshotRef", () => {
    const err = new AppError(ErrorCode.NOT_FOUND, "no element matched", {
      sessionId: "s-1",
      screenshotRef: "trace://s-1/step-5",
    });
    expect(err.screenshotRef).toBe("trace://s-1/step-5");
  });

  it("isAppError narrows unknown values", () => {
    const err = new AppError(ErrorCode.TIMEOUT, "timed out", {
      sessionId: "s-1",
    });
    expect(isAppError(err)).toBe(true);
    expect(isAppError(new Error("plain"))).toBe(false);
    expect(isAppError(null)).toBe(false);
  });
});
