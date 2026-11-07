import { describe, expect, it } from "vitest";
import { buildRetryDecision, defaultRetryConfig } from "../src/index.js";

describe("retry policy", () => {
  it.each(["TIMEOUT", "TEMPORARILY_NOT_VISIBLE", "STALE_REF", "FRAME_NOT_FOUND", "FRAME_CONTENT_UNAVAILABLE"])("retries transient error %s within budget", (code) => {
    expect(buildRetryDecision({ code, attempt: 1, sideEffect: "none", idempotent: false, config: defaultRetryConfig() }))
      .toEqual({ retry: true, reason: `transient:${code}`, nextAttempt: 2, backoffMs: 200 });
  });

  it("does not retry NOT_FOUND so the visual fallback gate stays reachable", () => {
    expect(buildRetryDecision({ code: "NOT_FOUND", attempt: 1, sideEffect: "none", idempotent: false, config: defaultRetryConfig() }))
      .toMatchObject({ retry: false, reason: "non-retryable:NOT_FOUND" });
  });

  it.each(["FRAME_NOT_FOUND", "FRAME_CONTENT_UNAVAILABLE"])("keeps the side-effect gate ahead of transient %s", (code) => {
    expect(buildRetryDecision({ code, attempt: 1, sideEffect: "payment", idempotent: false, config: defaultRetryConfig() }))
      .toMatchObject({ retry: false, reason: "side-effect-not-idempotent" });
  });

  it.each(["INVALID_CASE", "MISSING_INPUT", "ASSERTION_FAILED"])("does not retry permanent error %s", (code) => {
    expect(buildRetryDecision({ code, attempt: 1, sideEffect: "none", idempotent: false, config: defaultRetryConfig() }).retry).toBe(false);
  });

  it("does not automatically replay side-effect steps unless explicitly idempotent", () => {
    expect(buildRetryDecision({ code: "TIMEOUT", attempt: 1, sideEffect: "write", idempotent: false, config: defaultRetryConfig() }))
      .toMatchObject({ retry: false, reason: "side-effect-not-idempotent" });
    expect(buildRetryDecision({ code: "TIMEOUT", attempt: 1, sideEffect: "write", idempotent: true, config: defaultRetryConfig() }).retry).toBe(true);
  });

  it("stops when the per-step attempt budget is exhausted", () => {
    expect(buildRetryDecision({ code: "TIMEOUT", attempt: 3, sideEffect: "none", idempotent: false, config: defaultRetryConfig() }))
      .toEqual({ retry: false, reason: "step-attempt-budget-exhausted", nextAttempt: 3, backoffMs: 0 });
  });
});
