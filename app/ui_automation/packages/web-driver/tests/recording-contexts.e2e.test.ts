import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import type { RawEvent } from "@ui-auto-agent/automation-script";
import { ManualRecorder, PageManager } from "../src/index.js";

let browser: Browser;
let fixture: FixtureServerHandle;

beforeAll(async () => {
  fixture = await startFixtureServer(0);
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser.close();
  await fixture.close();
});

describe("ManualRecorder browser-context E2E", () => {
  it("resolves a popup from its frozen opener after the opener navigates and closes", async () => {
    const context = await browser.newContext();
    const opener = await context.newPage();
    await opener.goto(`http://localhost:${fixture.port}/recording-contexts`);
    const pageManager = new PageManager(context);
    const popupPromise = context.waitForEvent("page");
    await opener.evaluate(() => window.open("/popup-login-form.html", "frozen-opener-popup"));
    const popup = await popupPromise;
    await popup.waitForLoadState();
    const popupPageId = pageManager.getPageId(popup)!;
    const target = {
      urlPattern: "/popup-login-form.html",
      opener: { urlPattern: "/recording-contexts", title: "Recording Contexts" },
    };

    await opener.goto(`http://localhost:${fixture.port}/recording-contexts?after=1`);
    await expect(pageManager.resolveTarget(target)).resolves.toBe(popupPageId);
    await opener.close();
    await expect(pageManager.resolveTarget(target)).resolves.toBe(popupPageId);
    await context.close();
  });

  it("records page switches from focus without a following DOM action", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 600 } });
    const page = await context.newPage();
    await page.goto(`http://localhost:${fixture.port}/recording-contexts`);
    const pageManager = new PageManager(context);
    const initialPageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, initialPageId, {
      id: "recording-focus",
      name: "Recording Focus",
      startUrl: page.url(),
    });

    await recorder.start();
    const popupPromise = context.waitForEvent("page");
    await page.evaluate(() => window.open("/popup-login-form.html", "recording-focus-popup"));
    const popup = await popupPromise;
    await popup.waitForLoadState();
    const popupPageId = pageManager.getPageId(popup)!;
    const lastSwitchPageId = (): string | undefined => {
      const events = (recorder as unknown as { events: RawEvent[] }).events;
      const event = events.filter((candidate) => candidate.type === "page-switch" && "context" in candidate).at(-1);
      return event !== undefined && "context" in event ? event.context.pageId : undefined;
    };
    await popup.bringToFront();
    await popup.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
    await expect.poll(lastSwitchPageId).toBe(popupPageId);
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
    await expect.poll(lastSwitchPageId).toBe(initialPageId);
    const recording = await recorder.stop();
    const switches = recording.events.filter((event) => event.type === "page-switch" && "context" in event);

    expect(switches.at(-1)).toMatchObject({ context: { pageId: initialPageId } });
    expect(recording.events.some((event) => event.type === "click")).toBe(false);
    await context.close();
  }, 15_000);

  it("records keyboard scroll popup and iframe activity with stable context", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 600 } });
    const page = await context.newPage();
    await page.goto(`http://localhost:${fixture.port}/recording-contexts`);
    const pageManager = new PageManager(context);
    const initialPageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, initialPageId, {
      id: "recording-contexts",
      name: "Recording Contexts",
      startUrl: page.url(),
    });

    await recorder.start();
    await page.goto(`http://localhost:${fixture.port}/recording-contexts?recorded=1`);
    await page.getByLabel("Keyboard target").focus();
    await page.keyboard.down("Control");
    await page.keyboard.press("a");
    await page.keyboard.up("Control");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.locator("#scroll-status").textContent()).toBe("scrolled");

    const popupPromise = context.waitForEvent("page");
    await page.getByRole("button", { name: "Open popup" }).click();
    const popup = await popupPromise;
    await popup.waitForLoadState();
    await popup.getByLabel("Password").fill("never-store-this-password");
    await popup.close();

    await page.bringToFront();
    const frame = page.frameLocator('iframe[title="embedded"]');
    await frame.getByRole("button", { name: "Frame action" }).click();
    await expect.poll(() => frame.locator("#frame-action-result").textContent()).toBe("frame-action-complete");
    await expect.poll(() => {
      const events = (recorder as unknown as { events: RawEvent[] }).events;
      return events.some((event) => event.type === "click" && "context" in event && event.context.frame !== undefined);
    }).toBe(true);
    const recording = await recorder.stop();

    const eventTypes = recording.events.map((event) => event.type);
    expect(eventTypes).toEqual(expect.arrayContaining(["key", "scroll", "navigate", "page-open", "page-switch", "page-close", "click"]));
    expect(recording.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "key", key: "Control", event: "down" }),
      expect.objectContaining({ type: "key", key: "a", event: "press" }),
      expect.objectContaining({ type: "key", key: "Control", event: "up" }),
    ]));
    expect(recording.events.find((event) => event.type === "page-open")).toMatchObject({
      context: { pageId: expect.any(String) },
      page: {
        urlPattern: `http://localhost:${fixture.port}/popup-login-form.html`,
        opener: {
          urlPattern: `http://localhost:${fixture.port}/recording-contexts`,
          title: "Recording Contexts",
        },
      },
    });
    expect(recording.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "click",
        target: expect.objectContaining({ text: "Frame action" }),
        context: expect.objectContaining({
          frame: expect.objectContaining({
            url: expect.stringContaining("iframe-child.html"),
            element: expect.objectContaining({ title: "embedded" }),
          }),
        }),
      }),
    ]));
    expect(JSON.stringify(recording)).not.toContain("never-store-this-password");
    await context.close();
  }, 15_000);
});
