import { describe, expect, it } from "vitest";
import { WEB_DRIVER_CAPABILITIES } from "../src/capabilities.js";

describe("web-driver capabilities", () => {
  it("advertises menuItem because the driver resolves menu-aware locators", () => {
    expect(WEB_DRIVER_CAPABILITIES.supportedLocatorKinds).toContain("menuItem");
  });
});
