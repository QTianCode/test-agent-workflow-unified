/** 错误码 — 设计文档 §8 */
export const ErrorCode = {
  SESSION_NOT_FOUND: "SESSION_NOT_FOUND",
  STALE_REF: "STALE_REF",
  AMBIGUOUS_LOCATOR: "AMBIGUOUS_LOCATOR",
  AMBIGUOUS_PAGE: "AMBIGUOUS_PAGE",
  PAGE_NOT_FOUND: "PAGE_NOT_FOUND",
  NOT_FOUND: "NOT_FOUND",
  FRAME_NOT_FOUND: "FRAME_NOT_FOUND",
  FRAME_CONTENT_UNAVAILABLE: "FRAME_CONTENT_UNAVAILABLE",
  LOCATOR_UNRESOLVED: "LOCATOR_UNRESOLVED",
  UNSUPPORTED_CAPABILITY: "UNSUPPORTED_CAPABILITY",
  TIMEOUT: "TIMEOUT",
  NAVIGATION_FAILED: "NAVIGATION_FAILED",
  ASSERTION_FAILED: "ASSERTION_FAILED",
  INTERNAL_ERROR: "INTERNAL_ERROR",
  UNAUTHORIZED: "UNAUTHORIZED",
  CONFLICT: "CONFLICT",
  INVALID_SCRIPT: "INVALID_SCRIPT",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** AppError 构造参数 */
export interface AppErrorOptions {
  sessionId: string;
  stepRef?: string;
  screenshotRef?: string;
  cause?: unknown;
  diagnostic?: unknown;
}

/** 统一错误类型 — 不透传 driver 原始错误给 agent */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly sessionId: string;
  readonly stepRef?: string;
  readonly screenshotRef?: string;
  readonly diagnostic?: unknown;

  constructor(code: ErrorCode, message: string, opts: AppErrorOptions) {
    super(message, { cause: opts.cause });
    this.name = "AppError";
    this.code = code;
    this.sessionId = opts.sessionId;
    if (opts.stepRef !== undefined) this.stepRef = opts.stepRef;
    if (opts.screenshotRef !== undefined)
      this.screenshotRef = opts.screenshotRef;
    if (opts.diagnostic !== undefined) this.diagnostic = opts.diagnostic;
  }
}

/** 类型守卫 */
export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
