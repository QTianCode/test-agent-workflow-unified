import { describe, expect, it } from "vitest";
import { normalizeCandidate } from "../src/index.js";

describe("vision coordinate normalization", () => {
  it("converts normalized_0_1000 point into viewport CSS pixels", () => {
    expect(normalizeCandidate({ x: 500, y: 250, kind: "point" }, {
      coordinateSpace: "normalized_0_1000",
      imageSize: { width: 1000, height: 500 },
      viewport: { width: 1280, height: 720 },
    })).toMatchObject({ x: 640, y: 180, kind: "point" });
  });

  it("converts normalized_0_1 fractions into viewport CSS pixels", () => {
    expect(normalizeCandidate({ x: 0.5, y: 0.25, kind: "point" }, {
      coordinateSpace: "normalized_0_1",
      imageSize: { width: 1000, height: 500 },
      viewport: { width: 1280, height: 720 },
    })).toMatchObject({ x: 640, y: 180, kind: "point" });
  });

  it("passes viewport_css_px coordinates through unchanged", () => {
    expect(normalizeCandidate({ x: 640, y: 180, kind: "point" }, {
      coordinateSpace: "viewport_css_px",
      viewport: { width: 1280, height: 720 },
    })).toMatchObject({ x: 640, y: 180, kind: "point" });
  });

  it("restores crop offsets before scaling", () => {
    expect(normalizeCandidate({ x: 100, y: 100, kind: "point" }, {
      coordinateSpace: "image_px",
      imageSize: { width: 1000, height: 1000 },
      viewport: { width: 1000, height: 1000 },
      cropX: 50,
      cropY: 20,
    })).toMatchObject({ x: 150, y: 120 });
  });

  it("applies deviceScaleFactor when viewport is absent", () => {
    expect(normalizeCandidate({ x: 200, y: 100, kind: "point" }, {
      coordinateSpace: "image_px",
      imageSize: { width: 2000, height: 1000 },
      deviceScaleFactor: 2,
    })).toMatchObject({ x: 100, y: 50 });
  });

  it("scales box dimensions without applying crop offsets", () => {
    expect(normalizeCandidate({ x: 100, y: 100, kind: "box", width: 200, height: 100 }, {
      coordinateSpace: "image_px",
      imageSize: { width: 1000, height: 1000 },
      viewport: { width: 2000, height: 2000 },
      cropX: 50,
      cropY: 20,
    })).toMatchObject({ x: 300, y: 240, width: 400, height: 200 });
  });

  it("rejects a coordinate space that is not viewport_css_px without image metadata", () => {
    expect(() => normalizeCandidate({ x: 1, y: 2 }, {
      coordinateSpace: "normalized_0_1000",
    })).toThrowError(/requires image metadata/);
  });

  it("throws for an unknown coordinate space", () => {
    expect(() => normalizeCandidate({ x: 1, y: 2 }, {
      coordinateSpace: "unknown_space" as never,
      imageSize: { width: 100, height: 100 },
    })).toThrowError(/coordinate space/);
  });
});
