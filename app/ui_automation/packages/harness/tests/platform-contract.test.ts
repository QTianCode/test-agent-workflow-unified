import { describe, expect, it } from "vitest";
import { parsePlatformKind, type CapabilitySet, type Target } from "../src/index.js";

describe("platform contract", () => {
  it("accepts supported platforms and rejects unknown values", () => {
    expect(parsePlatformKind("web")).toBe("web");
    expect(parsePlatformKind("desktop")).toBe("desktop");
    expect(parsePlatformKind("mobile")).toBe("mobile");
    expect(() => parsePlatformKind("unknown")).toThrow("INVALID_PLATFORM");
  });

  it("models platform targets without leaking platform-specific fields", () => {
    const targets: Target[] = [
      { kind: "web", locator: { kind: "role", value: "button" } },
      { kind: "desktop", locator: { kind: "accessibility", value: "Save" } },
      { kind: "mobile", locator: { kind: "accessibility", value: "Save" } },
      { kind: "visual", description: "the save button", candidateKinds: ["box", "point"] },
    ];
    const capabilities: CapabilitySet = {
      platform: "web",
      actions: ["click"],
      assertions: ["text"],
      observations: ["screenshot"],
      extensions: { browser: "chromium" },
    };
    expect(targets).toHaveLength(4);
    expect(capabilities.extensions).toEqual({ browser: "chromium" });
  });
});
