import type { FrameTarget, Locator } from "./locator.js";

export type AssertionKind =
  | "visible"
  | "enabled"
  | "text"
  | "exists"
  | "value"
  | "url";

export interface VisibleAssertion {
  kind: "visible";
  locator: Locator;
  expected: boolean;
  frame?: FrameTarget;
}

export interface EnabledAssertion {
  kind: "enabled";
  locator: Locator;
  expected: boolean;
  frame?: FrameTarget;
}

export interface TextAssertion {
  kind: "text";
  locator: Locator;
  expected: string;
  frame?: FrameTarget;
}

export interface ExistsAssertion {
  kind: "exists";
  locator: Locator;
  expected: boolean;
  frame?: FrameTarget;
}

export interface ValueAssertion {
  kind: "value";
  locator: Locator;
  expected: string;
  frame?: FrameTarget;
}

/**
 * URL 匹配模式。
 * - `exact`（默认）：全等，保持既有 Case 行为不变
 * - `contains`：子串包含，适合带动态 query 参数的落地页
 * - `glob`：通配符匹配，与 `wait` 的 url 条件（Playwright waitForURL）语义一致
 */
export type UrlMatchMode = "exact" | "contains" | "glob";

export interface UrlAssertion {
  kind: "url";
  expected: string;
  match?: UrlMatchMode;
}

export type AssertionReq =
  | VisibleAssertion
  | EnabledAssertion
  | TextAssertion
  | ExistsAssertion
  | ValueAssertion
  | UrlAssertion;
