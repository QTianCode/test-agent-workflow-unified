import { AppError, ErrorCode, isAppError, type ErrorCode as ErrorCodeType, type PageId } from "@ui-auto-agent/driver-contract";

export type PlaywrightErrorContext = {
  sessionId: string;
  pageId?: PageId;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorName(error: unknown): string {
  return typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
}

export function toAppError(error: unknown, context: PlaywrightErrorContext): AppError {
  if (isAppError(error)) return error;

  const message = errorMessage(error);
  const name = errorName(error);
  const text = `${name} ${message}`;
  let code: ErrorCodeType = ErrorCode.INTERNAL_ERROR;
  if (name === "TimeoutError" || /\b(?:timeout|timed out|time limit|exceeded)\b/i.test(text)) {
    code = ErrorCode.TIMEOUT;
  } else if (/(?:strict mode violation|resolved to \d+ elements|strict mode.*(?:multiple|\d+))/i.test(text)) {
    code = ErrorCode.AMBIGUOUS_LOCATOR;
  } else if (/(?:no element|no match|not found|locator.*missing)/i.test(text)) {
    code = ErrorCode.NOT_FOUND;
  } else if (/(?:detached|not attached to the DOM|frame has been detached|execution context was destroyed|target page.*closed)/i.test(text)) {
    code = ErrorCode.STALE_REF;
  } else if (/(?:\bERR_[A-Z0-9_]+\b|navigation.*(?:failed|error)|page\.goto)/i.test(text)) {
    code = ErrorCode.NAVIGATION_FAILED;
  }

  return new AppError(code, message, { sessionId: context.sessionId, cause: error });
}
