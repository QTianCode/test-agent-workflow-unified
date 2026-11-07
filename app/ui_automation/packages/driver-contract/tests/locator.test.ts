import { describe, it, expect } from "vitest";
import type { Locator, LocatorKind } from "../src/locator.js";

describe("Locator", () => {
  it("ref kind requires snapshotId, no pageId", () => {
    const loc: Locator = { kind: "ref", ref: "btn-1", snapshotId: "snap-001" };
    expect(loc.kind).toBe("ref");
    expect("pageId" in loc).toBe(false);
  });

  it("coord kind is core capability", () => {
    const loc: Locator = { kind: "coord", x: 10, y: 20 };
    expect(loc.kind).toBe("coord");
  });

  it("role kind carries optional name", () => {
    const loc: Locator = { kind: "role", role: "button", name: "Login" };
    expect(loc.kind).toBe("role");
  });

  it("nl kind is reserved for M1.5", () => {
    const loc: Locator = { kind: "nl", description: "the login button" };
    expect(loc.kind).toBe("nl");
  });
});

describe("LocatorKind", () => {
  it("core kinds are ref and coord", () => {
    const coreKinds: LocatorKind[] = ["ref", "coord"];
    expect(coreKinds).toContain("ref");
    expect(coreKinds).toContain("coord");
  });

  it("web extension kinds are css, xpath, testId", () => {
    const webExt: LocatorKind[] = ["css", "xpath", "testId"];
    expect(webExt).toHaveLength(3);
  });
});
