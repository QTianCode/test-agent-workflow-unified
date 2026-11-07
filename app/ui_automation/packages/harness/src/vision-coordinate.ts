import { VisionProviderError } from "./openai-compatible-vision.js";

/**
 * 视觉坐标空间。模型输出坐标必须先归一化到 `viewport_css_px` 才能交给 Web Driver。
 *
 * - `viewport_css_px`：已经是浏览器 viewport CSS 像素，无需变换。
 * - `image_px`：截图图像的原始像素（可能包含 deviceScaleFactor 放大）。
 * - `normalized_0_1`：相对截图图像的 0..1 比例。
 * - `normalized_0_1000`：UI-TARS / Qwen3-VL 风格，0..1000 比例。
 */
export type CoordinateSpace =
  | "viewport_css_px"
  | "image_px"
  | "normalized_0_1"
  | "normalized_0_1000";

/** 截图图像元数据，用于把模型坐标换算回 viewport CSS 像素。 */
export type VisionImageMetadata = {
  width: number;
  height: number;
  cropX?: number;
  cropY?: number;
  scaleX?: number;
  scaleY?: number;
  deviceScaleFactor?: number;
};

/** 模型原始候选（未归一化），含可选 box 尺寸、标签和分数。 */
export type CoordinateInput = {
  x: number;
  y: number;
  kind?: "box" | "point";
  width?: number;
  height?: number;
  label?: string;
  score?: number;
};

/** 归一化到 viewport CSS 像素后的候选。 */
export type NormalizedCandidate = {
  x: number;
  y: number;
  kind: "box" | "point";
  width?: number;
  height?: number;
  label?: string;
  score?: number;
};

export type NormalizeContext = {
  coordinateSpace: CoordinateSpace;
  imageSize?: { width: number; height: number };
  viewport?: { width: number; height: number };
  cropX?: number;
  cropY?: number;
  scaleX?: number;
  scaleY?: number;
  deviceScaleFactor?: number;
};

function toImageLength(value: number, dimension: number, space: CoordinateSpace): number {
  switch (space) {
    case "image_px":
      return value;
    case "normalized_0_1":
      return value * dimension;
    case "normalized_0_1000":
      return (value / 1000) * dimension;
    case "viewport_css_px":
      return value;
    default:
      throw new VisionProviderError(`unsupported coordinate space '${space}'`);
  }
}

function resolveScale(fallback: number | undefined, imageDimension: number, viewportDimension: number | undefined, deviceScaleFactor: number | undefined): number {
  if (fallback !== undefined) return fallback;
  if (viewportDimension !== undefined && imageDimension > 0) return viewportDimension / imageDimension;
  if (deviceScaleFactor !== undefined && deviceScaleFactor > 0) return 1 / deviceScaleFactor;
  return 1;
}

/**
 * 把模型候选坐标归一化为 viewport CSS 像素。
 *
 * 计算顺序：模型坐标 → image px → 恢复 crop 偏移 → image 到 viewport 的缩放 → viewport CSS px。
 * 缩放优先级：显式 `scaleX/scaleY` > `viewport/imageSize` > `deviceScaleFactor`。
 * 未知坐标空间直接抛 `VisionProviderError`，不可自动执行。
 */
export function normalizeCandidate(input: CoordinateInput, context: NormalizeContext): NormalizedCandidate {
  const kind = input.kind ?? "point";

  if (context.coordinateSpace === "viewport_css_px") {
    return {
      x: input.x,
      y: input.y,
      kind,
      ...(input.width === undefined ? {} : { width: input.width }),
      ...(input.height === undefined ? {} : { height: input.height }),
      ...(input.label === undefined ? {} : { label: input.label }),
      ...(input.score === undefined ? {} : { score: input.score }),
    };
  }

  const imageSize = context.imageSize ?? context.viewport;
  if (imageSize === undefined || imageSize.width <= 0 || imageSize.height <= 0) {
    throw new VisionProviderError(`coordinate space '${context.coordinateSpace}' requires image metadata`);
  }

  let x = toImageLength(input.x, imageSize.width, context.coordinateSpace);
  let y = toImageLength(input.y, imageSize.height, context.coordinateSpace);

  x += context.cropX ?? 0;
  y += context.cropY ?? 0;

  const scaleX = resolveScale(context.scaleX, imageSize.width, context.viewport?.width, context.deviceScaleFactor);
  const scaleY = resolveScale(context.scaleY, imageSize.height, context.viewport?.height, context.deviceScaleFactor);
  x *= scaleX;
  y *= scaleY;

  const width = input.width === undefined ? undefined : toImageLength(input.width, imageSize.width, context.coordinateSpace) * scaleX;
  const height = input.height === undefined ? undefined : toImageLength(input.height, imageSize.height, context.coordinateSpace) * scaleY;

  return {
    x,
    y,
    kind,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(input.label === undefined ? {} : { label: input.label }),
    ...(input.score === undefined ? {} : { score: input.score }),
  };
}
