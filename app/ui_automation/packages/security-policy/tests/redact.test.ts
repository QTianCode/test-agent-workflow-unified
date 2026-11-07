import { describe, expect, it } from "vitest";
import { REDACTED_VALUE, redactValue } from "../src/redact.js";

describe("redactValue", () => {
  it("redacts sensitive field names", () => {
    expect(redactValue("Authorization", "secret")).toBe(REDACTED_VALUE);
    expect(redactValue("password", "secret")).toBe(REDACTED_VALUE);
    expect(redactValue("content-type", "text/plain")).toBe("text/plain");
  });
});
