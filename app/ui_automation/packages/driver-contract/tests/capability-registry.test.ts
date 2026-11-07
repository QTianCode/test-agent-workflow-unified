import { describe, expect, it } from "vitest";
import { CORE_CAPABILITIES, validateCapabilities } from "../src/capabilities.js";
import { createWebDriverCapabilities } from "../src/capability-registry.js";

describe("capability registry", () => {
  it("derives web capabilities from the contract core list", () => {
    const caps = createWebDriverCapabilities();
    expect(caps.core).toEqual([...CORE_CAPABILITIES]);
    expect(caps.core).toContain("wait");
    expect(validateCapabilities(caps).ok).toBe(true);
  });
});
