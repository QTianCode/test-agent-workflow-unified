import type { CoordinateSpace, VisionImageMetadata } from "./vision-coordinate.js";
import { resolveVisionCandidate } from "./vision-candidates.js";

export type ResponseFormatMode = "json_schema" | "json_object" | "prompt_only";

export type VisionRequest = {
  screenshotPath: string;
  targetDescription: string;
  viewport?: { width: number; height: number };
  allowedCandidateKinds?: Array<"box" | "point">;
  image?: VisionImageMetadata;
  coordinateSpace?: CoordinateSpace;
  responseFormat?: ResponseFormatMode;
  providerHints?: Record<string, unknown>;
};

export type VisionCandidate = {
  x: number;
  y: number;
  kind?: "box" | "point";
  width?: number;
  height?: number;
  label?: string;
  score?: number;
};

export type VisionResult = {
  provider: string;
  model: string;
  confidence: number;
  candidates: VisionCandidate[];
  coordinateSpace?: CoordinateSpace;
  image?: VisionImageMetadata;
  rawCandidateCount?: number;
};

export interface VisionProvider {
  /** 配置的模型名。报告在视觉回退未触发时也要记录它,因此不能只依赖 VisionResult.model。 */
  readonly model?: string | undefined;
  identify(request: VisionRequest): Promise<VisionResult>;
}

export type VisionDecision =
  | { kind: "not-needed" }
  | { kind: "execute"; candidate: VisionCandidate; confidence: number; result: VisionResult }
  | { kind: "confirmation-required"; candidate: VisionCandidate; confidence: number; result: VisionResult }
  | { kind: "agent-vision-required"; request: VisionRequest }
  | { kind: "blocked"; reason: "VISION_UNAVAILABLE" | "VISION_NO_CANDIDATE" | "VISION_OUT_OF_VIEWPORT" | "VISION_UNKNOWN_SPACE" };

export async function decideVisionFallback(options: {
  structuredLocatorFailed: boolean;
  provider?: VisionProvider;
  agentVisionAvailable: boolean;
  autoExecuteConfidence: number;
  request: VisionRequest;
  highRisk?: boolean;
  ambiguityMargin?: number;
}): Promise<VisionDecision> {
  if (!options.structuredLocatorFailed) return { kind: "not-needed" };
  if (options.provider === undefined) {
    return options.agentVisionAvailable
      ? { kind: "agent-vision-required", request: options.request }
      : { kind: "blocked", reason: "VISION_UNAVAILABLE" };
  }
  let result: VisionResult;
  try {
    result = await options.provider.identify(options.request);
  } catch {
    return options.agentVisionAvailable
      ? { kind: "agent-vision-required", request: options.request }
      : { kind: "blocked", reason: "VISION_UNAVAILABLE" };
  }
  const resolution = resolveVisionCandidate({
    result,
    ...(options.request.allowedCandidateKinds === undefined ? {} : { allowedCandidateKinds: options.request.allowedCandidateKinds }),
    autoExecuteConfidence: options.autoExecuteConfidence,
    ...(options.ambiguityMargin === undefined ? {} : { ambiguityMargin: options.ambiguityMargin }),
    ...(options.highRisk === undefined ? {} : { highRisk: options.highRisk }),
    ...(options.request.viewport === undefined ? {} : { viewport: options.request.viewport }),
  });
  if (resolution.kind === "execute" || resolution.kind === "confirmation-required") return resolution;
  return options.agentVisionAvailable
    ? { kind: "agent-vision-required", request: options.request }
    : { kind: "blocked", reason: resolution.reason };
}
