/**
 * 视觉验证（有限 Observe → Act → Verify 闭环中的 Verify 环节）。
 * 第一阶段只支持截图前后对比与目标区域状态确认，不把整页像素差异当作唯一成功标准。
 */

export type VisualVerificationOutcome = "passed" | "unavailable" | "mismatch";

export type VisualVerificationEvidence = {
  beforeScreenshotPath?: string;
  afterScreenshotPath?: string;
  targetStateConfirmed?: boolean;
  expectedState?: string;
  actualState?: string;
};

/**
 * 根据视觉动作前后的证据，判断动作是否生效。
 *
 * - 缺少前后截图 → `unavailable`（无法验证，交给 Host Agent 或明确 blocked）。
 * - 目标区域状态被显式确认 → `passed`。
 * - 提供了预期/实际状态文本 → 相等 `passed`，不等 `mismatch`。
 * - 只有截图但没有状态证据 → `unavailable`：第一阶段不把整页像素差异或「动作执行成功」当作验证通过。
 */
export function classifyVisualVerification(evidence: VisualVerificationEvidence): VisualVerificationOutcome {
  if (evidence.beforeScreenshotPath === undefined || evidence.afterScreenshotPath === undefined) {
    return "unavailable";
  }
  if (evidence.targetStateConfirmed === true) return "passed";
  if (evidence.expectedState !== undefined && evidence.actualState !== undefined) {
    return evidence.expectedState === evidence.actualState ? "passed" : "mismatch";
  }
  return "unavailable";
}
