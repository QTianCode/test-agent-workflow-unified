import { describe, expect, it } from "vitest";
import { getReplayCandidates, materializeScriptValue, type ScriptTarget } from "../src/index.js";

describe("replay helpers", () => {
  it("converts every stable script locator candidate to an AOTA locator", () => {
    const target: ScriptTarget = {
      candidates: [
        { kind: "testId", id: "submit" },
        { kind: "role", role: "button", name: "Submit" },
      ],
    };

    expect(getReplayCandidates(target)).toEqual(target.candidates);
  });

  it("resolves literal and injected input values without accepting missing secrets", () => {
    expect(materializeScriptValue({ kind: "literal", value: "demo" }, {})).toBe("demo");
    expect(materializeScriptValue({ kind: "input", name: "password_1", secret: true }, { password_1: "secret" })).toBe("secret");
    expect(() => materializeScriptValue({ kind: "input", name: "password_1", secret: true }, {})).toThrow(/password_1|required/i);
  });
});
