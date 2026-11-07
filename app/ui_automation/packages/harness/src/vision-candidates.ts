import type { VisionCandidate, VisionResult } from "./vision.js";

const HIGH_RISK_ACTION_KINDS = new Set(["delete", "submit", "send", "grant", "revoke", "payment"]);

/**
 * 高风险步骤不能走视觉自动执行：支付、删除、提交订单、发送消息、权限变更等
 * sideEffect 步骤必须 confirmation，或由结构化 locator 成功后的既有风险策略处理。
 */
export function isHighRiskStep(step: { sideEffect?: "none" | "read" | "write" | "payment" | undefined; action?: { kind?: unknown } }): boolean {
  if (step.sideEffect === "write" || step.sideEffect === "payment") return true;
  const kind = step.action?.kind;
  return typeof kind === "string" && HIGH_RISK_ACTION_KINDS.has(kind);
}

/**
 * 候选决策结果：`execute`（自动执行）、`confirmation-required`（请求确认）、
 * `blocked`（不可自动执行，原因区分）。
 */
export type VisionResolution =
  | { kind: "execute"; candidate: VisionCandidate; confidence: number; result: VisionResult }
  | { kind: "confirmation-required"; candidate: VisionCandidate; confidence: number; result: VisionResult }
  | { kind: "blocked"; reason: "VISION_NO_CANDIDATE" | "VISION_OUT_OF_VIEWPORT" | "VISION_UNKNOWN_SPACE" };

export type ResolveVisionCandidateOptions = {
  result: VisionResult;
  allowedCandidateKinds?: Array<"box" | "point">;
  autoExecuteConfidence: number;
  ambiguityMargin?: number;
  highRisk?: boolean;
  viewport?: { width: number; height: number };
};

/**
 * 从视觉结果中选出一个可执行的候选，并施加安全门控。
 *
 * 规则顺序：
 * 1. 结果必须已归一化到 viewport CSS 像素，否则不可自动执行。
 * 2. 过滤不允许的 kind。
 * 3. 过滤归一化后超出 viewport 的候选。
 * 4. 按 score 优先、全局 confidence 其次降序排列。
 * 5. 最高与第二候选差距小于 `ambiguityMargin` 时返回确认。
 * 6. 高风险步骤不能自动执行。
 * 7. confidence 达到 `autoExecuteConfidence` 才自动执行，否则请求确认。
 */
export function resolveVisionCandidate(options: ResolveVisionCandidateOptions): VisionResolution {
  const result = options.result;
  const ambiguityMargin = options.ambiguityMargin ?? 0.1;
  const allowedKinds = options.allowedCandidateKinds ?? ["box", "point"];

  // 结果必须显式声明已归一化到 viewport_css_px；缺失或未知坐标空间一律不可自动执行。
  if (result.coordinateSpace !== "viewport_css_px") {
    return { kind: "blocked", reason: "VISION_UNKNOWN_SPACE" };
  }

  const raw = result.candidates;
  if (raw.length === 0) {
    return { kind: "blocked", reason: "VISION_NO_CANDIDATE" };
  }

  const kindFiltered = raw.filter((candidate) => allowedKinds.includes(candidate.kind ?? "point"));
  if (kindFiltered.length === 0) {
    return { kind: "blocked", reason: "VISION_NO_CANDIDATE" };
  }

  const viewport = options.viewport;
  const inViewport = viewport === undefined
    ? kindFiltered
    : kindFiltered.filter((candidate) =>
      candidate.x >= 0 && candidate.y >= 0 && candidate.x <= viewport.width && candidate.y <= viewport.height);
  if (inViewport.length === 0) {
    return { kind: "blocked", reason: "VISION_OUT_OF_VIEWPORT" };
  }

  const sorted = [...inViewport].sort((a, b) => (b.score ?? result.confidence) - (a.score ?? result.confidence));
  const best = sorted[0]!;
  const second = sorted[1];

  if (second !== undefined) {
    const bestScore = best.score ?? result.confidence;
    const secondScore = second.score ?? result.confidence;
    if (bestScore - secondScore < ambiguityMargin) {
      return { kind: "confirmation-required", candidate: best, confidence: result.confidence, result };
    }
  }

  if (options.highRisk === true) {
    return { kind: "confirmation-required", candidate: best, confidence: result.confidence, result };
  }

  if (result.confidence >= options.autoExecuteConfidence) {
    return { kind: "execute", candidate: best, confidence: result.confidence, result };
  }

  return { kind: "confirmation-required", candidate: best, confidence: result.confidence, result };
}
