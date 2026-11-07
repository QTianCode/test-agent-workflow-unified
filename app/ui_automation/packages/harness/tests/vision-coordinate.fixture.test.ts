import { describe, expect, it } from "vitest";
import { normalizeCandidate } from "../src/index.js";

// visual-grounding.html 的固定 viewport 尺寸（CSS 里写死 800x600）
const VIEWPORT = { width: 800, height: 600 };

describe("visual grounding coordinate calibration", () => {
  it("maps the normalized_0_1000 center target to viewport pixels", () => {
    // center 按钮中心 (400, 300) → normalized_0_1000 是 (500, 500)
    expect(normalizeCandidate({ x: 500, y: 500, kind: "point" }, {
      coordinateSpace: "normalized_0_1000",
      imageSize: { width: 800, height: 600 },
      viewport: VIEWPORT,
    })).toMatchObject({ x: 400, y: 300, kind: "point" });
  });

  it("maps normalized_0_1 fractions to viewport pixels", () => {
    expect(normalizeCandidate({ x: 0.5, y: 0.5, kind: "point" }, {
      coordinateSpace: "normalized_0_1",
      imageSize: { width: 800, height: 600 },
      viewport: VIEWPORT,
    })).toMatchObject({ x: 400, y: 300 });
  });

  it("maps image_px 1:1 captures to viewport pixels", () => {
    expect(normalizeCandidate({ x: 400, y: 300 }, {
      coordinateSpace: "image_px",
      imageSize: { width: 800, height: 600 },
      viewport: VIEWPORT,
    })).toMatchObject({ x: 400, y: 300 });
  });

  it("passes viewport_css_px through unchanged", () => {
    expect(normalizeCandidate({ x: 400, y: 300 }, {
      coordinateSpace: "viewport_css_px",
      viewport: VIEWPORT,
    })).toMatchObject({ x: 400, y: 300 });
  });

  it("maps the bottom-right image_px target back to viewport pixels", () => {
    // bottom-right 按钮中心 (700, 536)
    expect(normalizeCandidate({ x: 700, y: 536 }, {
      coordinateSpace: "image_px",
      imageSize: { width: 800, height: 600 },
      viewport: VIEWPORT,
    })).toMatchObject({ x: 700, y: 536 });
  });

  it("handles a deviceScaleFactor 2 capture", () => {
    // 2x 截图 1600x1200，center 中心在 image_px 里是 (800, 600)
    expect(normalizeCandidate({ x: 800, y: 600 }, {
      coordinateSpace: "image_px",
      imageSize: { width: 1600, height: 1200 },
      deviceScaleFactor: 2,
    })).toMatchObject({ x: 400, y: 300 });
  });

  it("restores crop offsets for a cropped capture", () => {
    // 裁剪右下象限（400x300 从 (400,300) 起），bottom-right 裁剪内坐标 (300, 236)
    expect(normalizeCandidate({ x: 300, y: 236 }, {
      coordinateSpace: "image_px",
      imageSize: { width: 400, height: 300 },
      cropX: 400,
      cropY: 300,
    })).toMatchObject({ x: 700, y: 536 });
  });
});
