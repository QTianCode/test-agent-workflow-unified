import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import { PlaywrightDriver } from "../src/index.js";

let fixture: FixtureServerHandle;
let driver: PlaywrightDriver;
const sessionId = "drag-keyboard-e2e";

beforeAll(async () => {
  fixture = await startFixtureServer(0);
  driver = new PlaywrightDriver();
  await driver.createSession(sessionId);
  await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: `http://localhost:${fixture.port}/drag-keyboard` });
});

afterAll(async () => {
  await driver.dispose();
  await fixture.close();
});

describe("complex action fixture E2E", () => {
  it("drags structured source and target locators without coordinates", async () => {
    await driver.action(sessionId, undefined, undefined, {
      kind: "drag",
      source: { kind: "css", selector: "#drag-source" },
      target: { kind: "css", selector: "#drop-target" },
    });
    const result = await driver.assert(sessionId, undefined, {
      kind: "text",
      locator: { kind: "role", role: "status" },
      expected: "Dropped:fixture",
    });
    expect(result.passed).toBe(true);
  });

  it("returns NOT_FOUND when either drag endpoint is missing", async () => {
    await expect(driver.action(sessionId, undefined, undefined, {
      kind: "drag",
      source: { kind: "css", selector: "#missing-source" },
      target: { kind: "css", selector: "#drop-target" },
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("preserves explicit keydown, modifier press and keyup ordering", async () => {
    await driver.action(sessionId, undefined, undefined, {
      kind: "click",
      locator: { kind: "label", label: "Keyboard target" },
    });
    await driver.action(sessionId, undefined, undefined, {
      kind: "key_sequence",
      keys: [
        { key: "Control", event: "down" },
        { key: "a", event: "press" },
        { key: "Control", event: "up" },
      ],
    });
    const result = await driver.assert(sessionId, undefined, {
      kind: "text",
      locator: { kind: "css", selector: "#keyboard-status" },
      expected: "Control:down,a:down,a:up,Control:up",
    });
    expect(result.passed).toBe(true);
  });
});
