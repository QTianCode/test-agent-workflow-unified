import type { Locator as PlaywrightLocator, Page } from "playwright";
import {
  AppError,
  ErrorCode,
  type AssertionReq,
  type AssertionResult,
  type PageId,
} from "@ui-auto-agent/driver-contract";
import { locate, toFrameScopedLocator, toPlaywrightLocator, type LocatorWait } from "./locate.js";
import type { RefTable } from "./ref-table.js";
import { resolveFrame } from "./frame-utils.js";

/**
 * Assertion 实现 — 设计文档 §5.3
 * 返回 passed + actual；不通过时 tool layer 转 ASSERTION_FAILED。
 */

export interface AssertDeps {
  refTable: RefTable;
  nextRef: () => string;
  locatorWait?: LocatorWait;
}

async function resolve(
  page: Page,
  pageId: PageId,
  locator: Parameters<typeof locate>[2],
  sessionId: string,
  deps: AssertDeps,
  frameTarget?: import("@ui-auto-agent/driver-contract").FrameTarget,
  traceStepRef?: string,
): Promise<PlaywrightLocator | undefined> {
  if (locator.kind === "frame") {
    return toPlaywrightLocator(page, locator, sessionId);
  }
  if (frameTarget !== undefined) {
    const frame = await resolveFrame(page, frameTarget, sessionId, traceStepRef);
    return toFrameScopedLocator(frame, locator, sessionId);
  }
  const result = await locate(page, pageId, locator, sessionId, deps);
  if (result.candidates !== undefined) {
    throw new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "assertion locator matched multiple elements", { sessionId, diagnostic: { candidates: result.candidateDetails ?? result.candidates } });
  }
  if (!result.hit) return undefined;
  return page.locator(`[data-uia-ref="${result.hit.ref}"]`);
}

async function runTextAssertion(
  page: Page,
  pageId: PageId,
  req: Extract<AssertionReq, { kind: "text" | "value" }>,
  sessionId: string,
  deps: AssertDeps,
  frameTarget?: import("@ui-auto-agent/driver-contract").FrameTarget,
): Promise<AssertionResult> {
  const el = await resolve(page, pageId, req.locator, sessionId, deps, frameTarget, (req as AssertionReq & { traceStepRef?: string }).traceStepRef);
  if (!el) {
    return { passed: false };
  }
  const actual =
    req.kind === "value"
      ? ((await el.inputValue().catch(() => null)) ?? (await el.textContent()))
      : await el.textContent();
  const passed = actual === req.expected;
  if (actual !== undefined && actual !== null) {
    return { passed, actual };
  }
  return { passed };
}

/**
 * 将 glob 模式编译为正则 — 对齐 Playwright `waitForURL` 的字符串语义，
 * 使 `assert{kind:url}` 与 `wait{type:url}` 在同一份 Case 中行为一致。
 * `**` 跨路径段匹配，`*` 不跨 `/`，`?` 匹配单个非 `/` 字符。
 */
function globToRegExp(pattern: string): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        source += ".*";
        index += 1;
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      continue;
    }
    source += char.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
  }
  return new RegExp(`^${source}$`, "u");
}

function urlMatches(actual: string, expected: string, match: "exact" | "contains" | "glob"): boolean {
  if (match === "contains") return actual.includes(expected);
  if (match === "glob") return globToRegExp(expected).test(actual);
  return actual === expected;
}

export async function runAssertion(
  page: Page,
  pageId: PageId,
  req: AssertionReq,
  sessionId: string,
  deps: AssertDeps,
): Promise<AssertionResult> {
  switch (req.kind) {
    case "text":
    case "value":
      return runTextAssertion(page, pageId, req, sessionId, deps, req.frame);
    case "visible":
    case "enabled":
    case "exists": {
      const el = await resolve(page, pageId, req.locator, sessionId, deps, req.frame, (req as AssertionReq & { traceStepRef?: string }).traceStepRef);
      if (!el) {
        return { passed: !req.expected };
      }
      let actual: boolean;
      if (req.kind === "visible") actual = await el.isVisible();
      else if (req.kind === "enabled") actual = await el.isEnabled();
      else actual = (await el.count()) > 0;
      return { passed: actual === req.expected, actual: String(actual) };
    }
    case "url": {
      const actual = page.url();
      return { passed: urlMatches(actual, req.expected, req.match ?? "exact"), actual };
    }
  }
}
