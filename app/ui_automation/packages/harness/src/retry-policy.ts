export type RetryPolicyConfig = {
  maxAttemptsPerStep: number;
  maxFlowRestarts: number;
  visualMaxAttempts: number;
  baseBackoffMs: number;
};

export type RetryDecision = {
  retry: boolean;
  reason: string;
  nextAttempt: number;
  backoffMs: number;
};

/**
 * 可重试的瞬时错误码。
 * frame 类失败在 SPA / 跨域 iframe 场景下多为渐进渲染造成的时序问题,
 * 驱动层轮询预算耗尽后仍可能因异步注入更晚而失败,故纳入重试。
 *
 * `NOT_FOUND` 有意排除:它是 flow-executor 视觉 fallback 的触发信号
 * (见 flow-executor.ts 的 visual 门控,位于重试循环之后),
 * 纳入重试会先耗尽 step 预算并触发 flow restart,使视觉路径无法进入。
 *
 * 非幂等副作用步骤仍由下方 sideEffect 门控优先拦截,不受此集合影响。
 */
const TRANSIENT_CODES = new Set([
  "TIMEOUT",
  "TEMPORARILY_NOT_VISIBLE",
  "STALE_REF",
  "FRAME_NOT_FOUND",
  "FRAME_CONTENT_UNAVAILABLE",
]);

export function defaultRetryConfig(): RetryPolicyConfig {
  return { maxAttemptsPerStep: 3, maxFlowRestarts: 1, visualMaxAttempts: 2, baseBackoffMs: 200 };
}

export function buildRetryDecision(options: {
  code: string;
  attempt: number;
  sideEffect: "none" | "read" | "write" | "payment";
  idempotent: boolean;
  config: RetryPolicyConfig;
}): RetryDecision {
  if (options.sideEffect !== "none" && options.sideEffect !== "read" && !options.idempotent) {
    return { retry: false, reason: "side-effect-not-idempotent", nextAttempt: options.attempt, backoffMs: 0 };
  }
  if (!TRANSIENT_CODES.has(options.code)) {
    return { retry: false, reason: `non-retryable:${options.code}`, nextAttempt: options.attempt, backoffMs: 0 };
  }
  if (options.attempt >= options.config.maxAttemptsPerStep) {
    return { retry: false, reason: "step-attempt-budget-exhausted", nextAttempt: options.attempt, backoffMs: 0 };
  }
  return {
    retry: true,
    reason: `transient:${options.code}`,
    nextAttempt: options.attempt + 1,
    backoffMs: options.config.baseBackoffMs * (2 ** (options.attempt - 1)),
  };
}
