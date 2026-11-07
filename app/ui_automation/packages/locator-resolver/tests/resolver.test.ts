import { describe, it, expect } from "vitest";
import {
  AppError,
  ErrorCode,
  type AssertionResult,
  type ActionResult,
  type Driver,
  type DriverCapabilities,
  type LocateResult,
  type Locator,
  type ObservationResult,
  type Snapshot,
} from "@ui-auto-agent/driver-contract";
import { resolveLocator } from "../src/index.js";

function mockDriver(overrides: {
  locate?: (locator: Locator) => LocateResult | Promise<LocateResult>;
} = {}): Driver {
  const capabilities: DriverCapabilities = {
    core: [],
    extensions: [],
    supportedLocatorKinds: ["ref", "coord"],
  };
  const locate = overrides.locate ?? (() => ({}));
  return {
    capabilities,
    snapshot: () => Promise.resolve({} as Snapshot),
    locate: (_sessionId: string, _pageId: string | undefined, locator: Locator) =>
      locate(locator),
    action: () => Promise.resolve({} as ActionResult),
    observe: () => Promise.resolve({} as ObservationResult),
    assert: () => Promise.resolve({} as AssertionResult),
  } as unknown as Driver;
}

describe("resolveLocator", () => {
  it("gates nl to UNSUPPORTED_CAPABILITY", async () => {
    const driver = mockDriver();
    await expect(
      resolveLocator("sess-1", undefined, { kind: "nl", description: "login" }, driver),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
  });

  it("passes through a unique hit", async () => {
    const driver = mockDriver({
      locate: () => ({ hit: { ref: "btn-1", snapshotId: "snap-1" } }),
    });
    const out = await resolveLocator(
      "sess-1",
      undefined,
      { kind: "text", text: "Login" },
      driver,
    );
    expect(out.hit).toEqual({ ref: "btn-1", snapshotId: "snap-1" });
  });

  it("maps candidates to AMBIGUOUS_LOCATOR", async () => {
    const driver = mockDriver({
      locate: () => ({
        candidates: [
          { ref: "a", snapshotId: "snap-1" },
          { ref: "b", snapshotId: "snap-1" },
        ],
      }),
    });
    await expect(
      resolveLocator("sess-1", undefined, { kind: "role", role: "button" }, driver),
    ).rejects.toMatchObject({ code: "AMBIGUOUS_LOCATOR" });
  });

  it("maps empty result to NOT_FOUND", async () => {
    const driver = mockDriver({ locate: () => ({}) });
    await expect(
      resolveLocator("sess-1", undefined, { kind: "text", text: "Nope" }, driver),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("passes through driver-thrown STALE_REF", async () => {
    const driver = mockDriver({
      locate: () => {
        throw new AppError(ErrorCode.STALE_REF, "stale", { sessionId: "sess-1" });
      },
    });
    await expect(
      resolveLocator(
        "sess-1",
        undefined,
        { kind: "ref", ref: "btn-1", snapshotId: "old" },
        driver,
      ),
    ).rejects.toMatchObject({ code: "STALE_REF" });
  });
});
