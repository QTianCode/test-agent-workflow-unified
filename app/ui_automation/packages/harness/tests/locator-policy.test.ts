import { describe, expect, it } from "vitest";
import { assertSupportedLocatorKind, classifyLocatorFailure, locatorRecoveryPolicy, normalizeLocator } from "../src/index.js";

describe("locator recovery policy", () => {
  it("classifies failures and never auto-selects ambiguous results", () => {
    expect(classifyLocatorFailure("strict target ambiguous")).toBe("AMBIGUOUS_LOCATOR");
    expect(locatorRecoveryPolicy("AMBIGUOUS_LOCATOR")).toEqual({ action: "confirmation" });
    expect(locatorRecoveryPolicy("STALE_REF")).toEqual({ action: "retry-safe-only" });
  });

  it("normalizes menu items to exact role candidates without changing text semantics", () => {
    const menu = normalizeLocator({ kind: "menuItem", name: "订单" });
    expect(menu).toEqual({
      kind: "menuItem",
      name: "订单",
      exact: true,
      roles: ["menuitem", "link"],
    });

    const text = normalizeLocator({ kind: "text", text: "订单" });
    expect(text).toEqual({ kind: "text", text: "订单" });
  });

  it("preserves an explicit menu scope for menu item resolution", () => {
    const menu = normalizeLocator({
      kind: "menuItem",
      name: "订单",
      menu: { kind: "css", selector: "#main-menu" },
    });
    expect(menu).toMatchObject({ exact: true, menu: { kind: "css", selector: "#main-menu" } });
  });

  it("rejects locator kinds that the driver adapter cannot resolve", () => {
    // `link` 是常见误写（正确写法是 role: link）；此前只在运行时报 INTERNAL_ERROR。
    expect(() => assertSupportedLocatorKind("link")).toThrow(/unsupported locator kind 'link'/);
    expect(() => assertSupportedLocatorKind("link")).toThrow(/supported kinds:.*role/);
    // ref 是运行时 snapshot 产物，不能写进静态 Case。
    expect(() => assertSupportedLocatorKind("ref")).toThrow(/unsupported locator kind 'ref'/);
    expect(() => assertSupportedLocatorKind(undefined)).toThrow(/unsupported locator kind/);
  });

  it("validates the inner locator of a frame locator", () => {
    expect(() => normalizeLocator({ kind: "frame", selector: "iframe#view", locator: { kind: "link" } } as never))
      .toThrow(/unsupported locator kind 'link'/);
    expect(() => normalizeLocator({ kind: "frame", selector: "iframe#view", locator: { kind: "css", selector: "#a" } } as never))
      .not.toThrow();
  });
});
