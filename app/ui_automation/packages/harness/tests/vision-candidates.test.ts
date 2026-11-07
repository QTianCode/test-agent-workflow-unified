import { describe, expect, it } from "vitest";
import { isHighRiskStep, resolveVisionCandidate, type VisionResult } from "../src/index.js";

function result(partial: Partial<VisionResult> & Pick<VisionResult, "candidates">): VisionResult {
  return { provider: "fake", model: "v1", confidence: 0.9, coordinateSpace: "viewport_css_px", ...partial };
}

describe("resolveVisionCandidate", () => {
  it("filters candidates whose kind is not allowed", () => {
    const resolution = resolveVisionCandidate({
      result: result({ candidates: [
        { x: 10, y: 10, kind: "box" },
        { x: 20, y: 20, kind: "point", score: 0.8 },
      ] }),
      allowedCandidateKinds: ["point"],
      autoExecuteConfidence: 0.9,
    });
    expect(resolution).toMatchObject({ kind: "execute", candidate: { x: 20, y: 20 } });
  });

  it("filters candidates normalized outside the viewport", () => {
    const resolution = resolveVisionCandidate({
      result: result({ candidates: [
        { x: 9999, y: 10 },
        { x: 20, y: 20 },
      ] }),
      autoExecuteConfidence: 0.9,
      viewport: { width: 100, height: 100 },
    });
    expect(resolution).toMatchObject({ kind: "execute", candidate: { x: 20, y: 20 } });
  });

  it("blocks when every candidate is out of viewport", () => {
    const resolution = resolveVisionCandidate({
      result: result({ candidates: [{ x: 9999, y: 9999 }] }),
      autoExecuteConfidence: 0.9,
      viewport: { width: 100, height: 100 },
    });
    expect(resolution).toEqual({ kind: "blocked", reason: "VISION_OUT_OF_VIEWPORT" });
  });

  it("orders by score first and global confidence second", () => {
    const resolution = resolveVisionCandidate({
      result: result({ confidence: 0.5, candidates: [
        { x: 1, y: 1, score: 0.5 },
        { x: 2, y: 2, score: 0.99 },
        { x: 3, y: 3 },
      ] }),
      autoExecuteConfidence: 0.9,
    });
    expect(resolution).toMatchObject({ candidate: { x: 2, y: 2 } });
  });

  it("requires confirmation when the top two candidates are ambiguous", () => {
    const resolution = resolveVisionCandidate({
      result: result({ candidates: [
        { x: 1, y: 1, score: 0.92 },
        { x: 2, y: 2, score: 0.90 },
      ] }),
      autoExecuteConfidence: 0.9,
      ambiguityMargin: 0.1,
    });
    expect(resolution).toMatchObject({ kind: "confirmation-required" });
  });

  it("auto-executes when the top candidate is unambiguous and confident", () => {
    const resolution = resolveVisionCandidate({
      result: result({ confidence: 0.95, candidates: [
        { x: 1, y: 1, score: 0.95 },
        { x: 2, y: 2, score: 0.5 },
      ] }),
      autoExecuteConfidence: 0.9,
      ambiguityMargin: 0.1,
    });
    expect(resolution).toMatchObject({ kind: "execute", candidate: { x: 1, y: 1 } });
  });

  it("requires confirmation for high-risk steps even with high confidence", () => {
    const resolution = resolveVisionCandidate({
      result: result({ confidence: 0.99, candidates: [{ x: 1, y: 2, score: 0.99 }] }),
      autoExecuteConfidence: 0.9,
      highRisk: true,
    });
    expect(resolution).toMatchObject({ kind: "confirmation-required" });
  });

  it("blocks when the coordinate space is unknown", () => {
    const resolution = resolveVisionCandidate({
      result: result({ coordinateSpace: "normalized_0_1000", candidates: [{ x: 1, y: 2 }] }),
      autoExecuteConfidence: 0.9,
    });
    expect(resolution).toEqual({ kind: "blocked", reason: "VISION_UNKNOWN_SPACE" });
  });

  it("blocks when the coordinate space is missing", () => {
    const resolution = resolveVisionCandidate({
      result: { provider: "fake", model: "v1", confidence: 0.99, candidates: [{ x: 1, y: 2 }] },
      autoExecuteConfidence: 0.9,
    });
    expect(resolution).toEqual({ kind: "blocked", reason: "VISION_UNKNOWN_SPACE" });
  });

  it("blocks when there are no candidates", () => {
    const resolution = resolveVisionCandidate({
      result: result({ candidates: [] }),
      autoExecuteConfidence: 0.9,
    });
    expect(resolution).toEqual({ kind: "blocked", reason: "VISION_NO_CANDIDATE" });
  });

  it("requires confirmation when confidence is below the auto-execute threshold", () => {
    const resolution = resolveVisionCandidate({
      result: result({ confidence: 0.7, candidates: [{ x: 1, y: 2 }] }),
      autoExecuteConfidence: 0.9,
    });
    expect(resolution).toMatchObject({ kind: "confirmation-required" });
  });
});

describe("isHighRiskStep", () => {
  it("flags write and payment side effects", () => {
    expect(isHighRiskStep({ sideEffect: "write" })).toBe(true);
    expect(isHighRiskStep({ sideEffect: "payment" })).toBe(true);
  });

  it("does not flag read or none side effects", () => {
    expect(isHighRiskStep({ sideEffect: "read" })).toBe(false);
    expect(isHighRiskStep({ sideEffect: "none" })).toBe(false);
    expect(isHighRiskStep({})).toBe(false);
  });

  it("flags destructive action kinds", () => {
    expect(isHighRiskStep({ action: { kind: "delete" } })).toBe(true);
    expect(isHighRiskStep({ action: { kind: "submit" } })).toBe(true);
    expect(isHighRiskStep({ action: { kind: "click" } })).toBe(false);
  });
});
