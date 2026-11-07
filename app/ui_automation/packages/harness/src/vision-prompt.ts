import type { CoordinateSpace } from "./vision-coordinate.js";
import type { ResponseFormatMode } from "./vision.js";

/**
 * 稳定的视觉 grounding Prompt 与 JSON Schema。
 * system message 根据 coordinateSpace 动态声明坐标协议；user message 以 JSON 参数 + 截图承载任务。
 * 示例输出固定，便于模型遵循一致的坐标/字段语义。
 */

const COORDINATE_PROTOCOL: Record<CoordinateSpace, { rule: string; xDoc: string; yDoc: string }> = {
  viewport_css_px: {
    rule: "Coordinates are in viewport CSS pixels. The origin (0,0) is the top-left corner of the viewport.",
    xDoc: "viewport CSS px x",
    yDoc: "viewport CSS px y",
  },
  image_px: {
    rule: "Coordinates are in raw image pixels. The origin (0,0) is the top-left corner of the image.",
    xDoc: "image px x",
    yDoc: "image px y",
  },
  normalized_0_1: {
    rule: "Coordinates are normalized 0-1 fractions of the image. The origin (0,0) is the top-left corner and (1,1) is the bottom-right corner.",
    xDoc: "0-1 normalized x",
    yDoc: "0-1 normalized y",
  },
  normalized_0_1000: {
    rule: "Coordinates use the 0-1000 normalized grid (UI-TARS style). The origin (0,0) is the top-left corner and (1000,1000) is the bottom-right corner.",
    xDoc: "0-1000 normalized x",
    yDoc: "0-1000 normalized y",
  },
};

export function buildSystemPrompt(coordinateSpace: CoordinateSpace): string {
  const protocol = COORDINATE_PROTOCOL[coordinateSpace];
  return `You are a UI grounding assistant. Given a screenshot and a target description, locate the target element and respond with JSON only.

Protocol:
- Output a single JSON object only. No prose, no markdown fences, no commentary.
- ${protocol.rule}
- A "point" candidate is a single clickable point described by x and y. A "box" candidate is a bounding box described by top-left x, y plus width and height.
- Only return candidate kinds listed in allowedCandidateKinds. If the target is not visible, return an empty candidates array and a low confidence.
- Never include passwords, tokens, API keys, or full input values.

Return this schema:
{
  "confidence": number,      // 0..1 overall confidence
  "candidates": [            // ordered best-first
    {
      "x": number,           // ${protocol.xDoc}
      "y": number,           // ${protocol.yDoc}
      "kind": "point" | "box",
      "label": string,       // short human-readable label
      "score": number        // 0..1 per-candidate confidence
    }
  ]
}

Example:
{"confidence":0.91,"candidates":[{"x":642,"y":388,"kind":"point","label":"保存按钮","score":0.91}]}`;
}

export type VisionChatMessage = {
  role: "system" | "user";
  content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
};

export type BuildVisionMessagesInput = {
  targetDescription: string;
  imageUrl: string;
  viewport?: { width: number; height: number };
  allowedCandidateKinds?: Array<"box" | "point">;
  coordinateSpace?: CoordinateSpace;
};

export function buildVisionMessages(input: BuildVisionMessagesInput): VisionChatMessage[] {
  const coordinateSpace = input.coordinateSpace ?? "normalized_0_1000";
  const userParams: Record<string, unknown> = { target: input.targetDescription, coordinateSpace };
  if (input.viewport !== undefined) userParams.viewport = input.viewport;
  if (input.allowedCandidateKinds !== undefined) userParams.allowedCandidateKinds = input.allowedCandidateKinds;
  return [
    { role: "system", content: buildSystemPrompt(coordinateSpace) },
    {
      role: "user",
      content: [
        { type: "text", text: JSON.stringify(userParams) },
        { type: "image_url", image_url: { url: input.imageUrl } },
      ],
    },
  ];
}

/** 严格 schema：只允许 confidence、candidates 和已声明字段。candidates 允许为空（表示未找到目标）。 */
export const VISION_RESPONSE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["confidence", "candidates"],
  properties: {
    confidence: { type: "number", minimum: 0, maximum: 1 },
    candidates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["x", "y"],
        properties: {
          x: { type: "number" },
          y: { type: "number" },
          kind: { type: "string", enum: ["box", "point"] },
          width: { type: "number", minimum: 0 },
          height: { type: "number", minimum: 0 },
          label: { type: "string" },
          score: { type: "number", minimum: 0, maximum: 1 },
        },
      },
    },
  },
} as const;

/** 仅在配置明确要求时发送 response_format；否则 prompt-only 降级。 */
export function buildResponseFormat(mode: ResponseFormatMode | undefined): Record<string, unknown> | undefined {
  if (mode === undefined || mode === "prompt_only") return undefined;
  if (mode === "json_object") return { type: "json_object" };
  return {
    type: "json_schema",
    json_schema: {
      name: "vision_grounding",
      strict: true,
      schema: VISION_RESPONSE_JSON_SCHEMA,
    },
  };
}
