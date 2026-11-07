import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import { PlaywrightDriver } from "../src/index.js";

let fixture: FixtureServerHandle;
let driver: PlaywrightDriver;
const sessionId = "frame-e2e";

beforeAll(async () => {
  fixture = await startFixtureServer(0);
  driver = new PlaywrightDriver();
  await driver.createSession(sessionId);
  await driver.action(sessionId, undefined, undefined, {
    kind: "navigate",
    url: `http://localhost:${fixture.port}/iframe`,
  });
});

afterAll(async () => {
  await driver.dispose();
  await fixture.close();
});

describe("frame fixture E2E", () => {
  it("runs an action only inside the explicitly selected frame", async () => {
    await driver.action(sessionId, undefined, undefined, {
      kind: "click",
      locator: {
        kind: "frame",
        selector: 'iframe[title="embedded"]',
        locator: { kind: "css", selector: "#frame-save" },
      },
    });

    const result = await driver.assert(sessionId, undefined, {
      kind: "text",
      locator: {
        kind: "frame",
        selector: 'iframe[title="embedded"]',
        locator: { kind: "css", selector: "#frame-status" },
      },
      expected: "saved",
    });
    expect(result.passed).toBe(true);
  });

  it("returns FRAME_NOT_FOUND when the selected frame does not exist", async () => {
    await expect(driver.action(sessionId, undefined, undefined, {
      kind: "click",
      locator: {
        kind: "frame",
        selector: 'iframe[title="missing"]',
        locator: { kind: "css", selector: "#frame-save" },
      },
    })).rejects.toMatchObject({ code: "FRAME_NOT_FOUND" });
  });
});
