import { CASE_LOCATOR_KINDS, type Locator, type MenuScopeLocator } from "@ui-auto-agent/driver-contract";

export type LocatorFailure = "NOT_FOUND" | "AMBIGUOUS_LOCATOR" | "STALE_REF" | "FRAME_NOT_FOUND" | "PAGE_CLOSED";

export type LocatorPolicyInput =
  | Locator
  | { kind: "menuItem"; name: string; exact?: boolean; menu?: MenuScopeLocator };

export type NormalizedLocator =
  | Exclude<Locator, { kind: "menuItem" }>
  | { kind: "menuItem"; name: string; exact: boolean; roles: ["menuitem", "link"]; menu?: MenuScopeLocator };

/**
 * 校验 locator kind 是否可用于静态 Case 定义。
 * 与 driver adapter 共用 CASE_LOCATOR_KINDS，避免 dry-run 放行、运行时才失败。
 */
export function assertSupportedLocatorKind(kind: unknown): void {
  if (typeof kind !== "string" || !(CASE_LOCATOR_KINDS as string[]).includes(kind)) {
    throw new Error(`unsupported locator kind '${String(kind)}'; supported kinds: ${CASE_LOCATOR_KINDS.join(", ")}`);
  }
}

/** Apply semantic defaults while preserving ordinary text locator behavior. */
export function normalizeLocator(locator: LocatorPolicyInput): NormalizedLocator {
  assertSupportedLocatorKind(locator.kind);
  if (locator.kind === "frame") assertSupportedLocatorKind((locator as { locator?: { kind?: unknown } }).locator?.kind);
  if (locator.kind !== "menuItem") return locator as Exclude<Locator, { kind: "menuItem" }>;
  return {
    kind: "menuItem",
    name: locator.name,
    exact: locator.exact ?? true,
    roles: ["menuitem", "link"],
    ...(locator.menu === undefined ? {} : { menu: locator.menu }),
  };
}

export function classifyLocatorFailure(message: string): LocatorFailure { const value = message.toLowerCase(); if (value.includes("ambiguous")) return "AMBIGUOUS_LOCATOR"; if (value.includes("stale")) return "STALE_REF"; if (value.includes("frame")) return "FRAME_NOT_FOUND"; if (value.includes("closed")) return "PAGE_CLOSED"; return "NOT_FOUND"; }
export function locatorRecoveryPolicy(failure: LocatorFailure): { action: "retry-safe-only" | "vision" | "confirmation" | "blocked" } { if (failure === "AMBIGUOUS_LOCATOR") return { action: "confirmation" }; if (failure === "STALE_REF") return { action: "retry-safe-only" }; if (failure === "NOT_FOUND") return { action: "vision" }; return { action: "blocked" }; }
