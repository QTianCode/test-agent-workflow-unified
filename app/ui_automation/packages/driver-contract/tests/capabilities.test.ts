import { describe, it, expect } from "vitest";
import {
  CORE_CAPABILITIES,
  validateCapabilities,
} from "../src/capabilities.js";
import type { DriverCapabilities } from "../src/capabilities.js";

describe("DriverCapabilities", () => {
  it("core capabilities include snapshot/navigate/click/type", () => {
    expect(CORE_CAPABILITIES).toContain("snapshot");
    expect(CORE_CAPABILITIES).toContain("navigate");
    expect(CORE_CAPABILITIES).toContain("click");
    expect(CORE_CAPABILITIES).toContain("type");
    expect(CORE_CAPABILITIES).toContain("read_text");
  });

  it("validates that supportedLocatorKinds includes ref and coord", () => {
    const valid: DriverCapabilities = {
      core: [...CORE_CAPABILITIES],
      extensions: [],
      supportedLocatorKinds: ["ref", "coord", "role", "text"],
    };
    const result = validateCapabilities(valid);
    expect(result.ok).toBe(true);
  });

  it("rejects when supportedLocatorKinds missing ref", () => {
    const invalid: DriverCapabilities = {
      core: [...CORE_CAPABILITIES],
      extensions: [],
      supportedLocatorKinds: ["coord"],
    };
    const result = validateCapabilities(invalid);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("ref");
  });

  it("rejects when supportedLocatorKinds missing coord", () => {
    const invalid: DriverCapabilities = {
      core: [...CORE_CAPABILITIES],
      extensions: [],
      supportedLocatorKinds: ["ref"],
    };
    const result = validateCapabilities(invalid);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("coord");
  });
});
