import { describe, expect, it } from "vitest";
import { AppError, ErrorCode } from "@ui-auto-agent/driver-contract";
import { toAppError } from "../src/playwright-errors.js";

describe("Playwright error mapping", () => {
  it("maps timeout errors to TIMEOUT", () => {
    const error = Object.assign(new Error("locator.waitFor: Timeout 1000ms exceeded."), { name: "TimeoutError" });
    expect(toAppError(error, { sessionId: "session-1", pageId: "page-1" })).toMatchObject({
      code: ErrorCode.TIMEOUT,
      sessionId: "session-1",
      message: error.message,
      cause: error,
    });
  });

  it("maps missing locators to NOT_FOUND and strict locators to AMBIGUOUS_LOCATOR", () => {
    expect(toAppError(new Error("locator.click: no element matches selector"), { sessionId: "session-1", pageId: "page-1" }).code).toBe(ErrorCode.NOT_FOUND);
    expect(toAppError(new Error("locator.click: strict mode violation: resolved to 2 elements"), { sessionId: "session-1", pageId: "page-1" }).code).toBe(ErrorCode.AMBIGUOUS_LOCATOR);
  });

  it("maps detached element and frame errors to STALE_REF", () => {
    expect(toAppError(new Error("Element is not attached to the DOM"), { sessionId: "session-1", pageId: "page-1" }).code).toBe(ErrorCode.STALE_REF);
    expect(toAppError(new Error("Frame has been detached"), { sessionId: "session-1", pageId: "page-1" }).code).toBe(ErrorCode.STALE_REF);
  });

  it("maps navigation failures to NAVIGATION_FAILED", () => {
    expect(toAppError(new Error("page.goto: net::ERR_CONNECTION_REFUSED at http://localhost"), { sessionId: "session-1", pageId: "page-1" }).code).toBe(ErrorCode.NAVIGATION_FAILED);
  });

  it("preserves explicit AppError and maps unknown errors to INTERNAL_ERROR", () => {
    const explicit = new AppError(ErrorCode.CONFLICT, "already exists", { sessionId: "session-1" });
    expect(toAppError(explicit, { sessionId: "other-session", pageId: "page-1" })).toBe(explicit);
    expect(toAppError(new Error("unexpected browser failure"), { sessionId: "session-1", pageId: "page-1" })).toMatchObject({ code: ErrorCode.INTERNAL_ERROR, message: "unexpected browser failure" });
  });
});
