import { describe, expect, it, vi } from "vitest";
import { toPlaywrightLocator } from "../src/locate.js";

function locator(count: number) {
  return { count: vi.fn().mockResolvedValue(count) };
}

describe("menu-aware locator", () => {
  it("prefers an exact menuitem role and falls back to an exact link", async () => {
    const menuitem = locator(0);
    const link = locator(1);
    const page = {
      getByRole: vi.fn((role: string) => role === "menuitem" ? menuitem : link),
    } as any;
    const resolved = await toPlaywrightLocator(page, { kind: "menuItem", name: "订单" }, "s1");
    expect(page.getByRole).toHaveBeenNthCalledWith(1, "menuitem", { name: "订单", exact: true });
    expect(page.getByRole).toHaveBeenNthCalledWith(2, "link", { name: "订单", exact: true });
    expect(resolved).toBe(link);
  });

  it("resolves a menu item within an explicit menu scope", async () => {
    const scopedItem = locator(1);
    const scopedRoot = { getByRole: vi.fn().mockReturnValue(scopedItem) };
    scopedItem.count.mockResolvedValue(1);
    const page = { locator: vi.fn().mockReturnValue(scopedRoot) } as any;
    const resolved = await toPlaywrightLocator(page, {
      kind: "menuItem",
      name: "订单",
      menu: { kind: "css", selector: "#main-menu" },
    }, "s1");
    expect(page.locator).toHaveBeenCalledWith("#main-menu");
    expect(scopedRoot.getByRole).toHaveBeenCalledWith("menuitem", { name: "订单", exact: true });
    expect(resolved).toBe(scopedItem);
  });
});
