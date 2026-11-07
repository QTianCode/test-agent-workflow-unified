import { describe, expect, it } from "vitest";
import { parseCsvInput } from "../src/index.js";

describe("CSV input", () => {
  it("parses quoted commas, multiline values, BOM and preserves source rows", () => {
    const result = parseCsvInput("\ufeffusername,password\nuser,\"line1\nline2\"\n");
    expect(result.rows).toEqual([{ rowNumber: 2, values: { username: "user", password: "line1\nline2" } }]);
  });

  it("rejects duplicate/empty headers and missing required inputs", () => {
    expect(() => parseCsvInput("a,a\n1,2")).toThrow("DUPLICATE_HEADER");
    expect(() => parseCsvInput(",b\n1,2")).toThrow("EMPTY_HEADER");
    expect(() => parseCsvInput("a\n1", { requiredInputs: ["password"] })).toThrow("MISSING_INPUT");
  });
});
