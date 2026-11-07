import {
  AppError,
  ErrorCode,
  type Driver,
  type HitRef,
  type Locator,
} from "@ui-auto-agent/driver-contract";

export interface ResolveOutcome {
  hit: HitRef;
}

/**
 * 解析流水线 — 设计文档 §7（澄清见 M1 计划 §0.1）
 * - nl → UNSUPPORTED_CAPABILITY（M1 不启用，M1.5 视基准决定）
 * - 其余 → driver.locate（STALE_REF 由 driver 在内部校验并抛出，此处透传）
 * - {} → NOT_FOUND；{candidates} → AMBIGUOUS_LOCATOR 附候选；{hit} → 透传
 */
export async function resolveLocator(
  sessionId: string,
  pageId: string | undefined,
  locator: Locator,
  driver: Driver,
): Promise<ResolveOutcome> {
  if (locator.kind === "nl") {
    throw new AppError(
      ErrorCode.UNSUPPORTED_CAPABILITY,
      "natural-language locator ('nl') is not enabled in M1",
      { sessionId },
    );
  }
  const result = await driver.locate(sessionId, pageId, locator);
  if (result.hit) return { hit: result.hit };
  if (result.candidates && result.candidates.length > 0) {
    throw new AppError(
      ErrorCode.AMBIGUOUS_LOCATOR,
      `locator matched ${result.candidates.length} elements`,
      { sessionId },
    );
  }
  throw new AppError(ErrorCode.NOT_FOUND, "locator matched no element", {
    sessionId,
  });
}
