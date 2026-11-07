import { describe, expect, it } from "vitest";
import { buildTargetDescription, mergeCandidates } from "../src/index.js";

describe("target description and candidate merge", () => {
  it("keeps semantic target separate from executable locator", () => {
    expect(buildTargetDescription({ kind: "web", locator: { kind: "role", value: "button" } })).toMatchObject({ platform: "web", description: "button" });
  });
  it("merges DOM and visual candidates with source and evidence", () => {
    const result = mergeCandidates([{ source: "dom", confidence: 1, value: { kind: "ref", ref: "r1" } }], [{ source: "vision", confidence: 0.9, value: { kind: "point", x: 1, y: 2 }, evidence: "shot.png" }]);
    expect(result).toHaveLength(2); expect(result[1]).toMatchObject({ source: "vision", evidence: "shot.png" });
  });
});
