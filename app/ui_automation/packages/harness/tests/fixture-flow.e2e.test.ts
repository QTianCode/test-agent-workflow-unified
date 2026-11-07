import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import { parseAllowlist } from "@ui-auto-agent/security-policy";
import { PlaywrightDriver, WebHarnessDriverAdapter } from "@ui-auto-agent/web-driver";
import { HarnessFacade } from "../src/index.js";

const workspaceRoot = resolve(import.meta.dirname, "../../..");
let server: FixtureServerHandle;
let driver: PlaywrightDriver;

beforeAll(async () => {
  server = await startFixtureServer(3011);
  driver = new PlaywrightDriver({ allowlist: parseAllowlist(["localhost"]) });
});

afterAll(async () => {
  await driver.dispose();
  await server.close();
});

describe("fixture-login Harness E2E", () => {
  it("executes the real Playwright fixture and persists a redacted report", async () => {
    const reportsRoot = await mkdtemp(join(tmpdir(), "fixture-harness-"));
    const facade = new HarnessFacade({ workspaceRoot, reportsRoot, driver: new WebHarnessDriverAdapter(driver) });

    const report = await facade.runFlow({
      caseName: "fixture-login",
      source: "example",
      inputs: { username: "demouser", password: "demopass" },
      flowRunId: "fixture-login-e2e",
    });

    expect(report.status).toBe("passed");
    expect(report.steps.every((step) => step.status === "passed")).toBe(true);
    expect(report.assertions.every((step) => step.status === "passed")).toBe(true);
    expect(JSON.stringify(await facade.getFlowReport(report.flowRunId))).not.toContain("demopass");
  }, 30_000);
});
