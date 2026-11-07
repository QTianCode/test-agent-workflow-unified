import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { normalizeRecording } from "@ui-auto-agent/automation-script";
import { ManualRecorder, PageManager } from "../src/index.js";

let browser: Browser;

function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser.close();
});

describe("ManualRecorder", () => {
  it("captures pages created while start is installing existing pages", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "start-page-race",
      name: "start page race",
      startUrl: "http://localhost/start",
    });
    const internals = recorder as unknown as { installInPage(page: Page): Promise<void> };
    const originalInstall = internals.installInPage.bind(recorder);
    let pageDuringStart: Page | undefined;
    vi.spyOn(internals, "installInPage").mockImplementationOnce(async (existingPage) => {
      pageDuringStart = await context.newPage();
      await pageDuringStart.setContent(`<!doctype html><button>During start</button>`);
      await originalInstall(existingPage);
    });

    await recorder.start();
    await pageDuringStart!.getByRole("button", { name: "During start" }).click();
    const recording = await recorder.stop();
    const createdPageId = pageManager.getPageId(pageDuringStart!)!;

    expect(recording.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "click", context: { pageId: createdPageId } }),
    ]));
    await context.close();
  });

  it("rolls back a failed start so another recorder can start", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const failing = new ManualRecorder(context, pageManager, pageId, {
      id: "failed-start",
      name: "failed start",
      startUrl: "http://localhost/start",
    });
    vi.spyOn(failing as unknown as { installInPage(page: Page): Promise<void> }, "installInPage")
      .mockRejectedValueOnce(new Error("install failed"));

    await expect(failing.start()).rejects.toThrow("install failed");
    const retry = new ManualRecorder(context, pageManager, pageId, {
      id: "retry-start",
      name: "retry start",
      startUrl: "http://localhost/start",
    });
    await expect(retry.start()).resolves.toBeUndefined();
    await retry.stop();
    await context.close();
  });

  it("flushes a pending animation-frame scroll before stop returns", async () => {
    const context = await browser.newContext({ viewport: { width: 800, height: 400 } });
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    await page.setContent(`<!doctype html><body style="height:2000px"></body>`);
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "scroll-flush",
      name: "scroll flush",
      startUrl: "http://localhost/scroll",
    });

    await recorder.start();
    await page.evaluate(() => window.scrollTo(0, 500));
    const recording = await recorder.stop();

    expect(recording.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "scroll", dy: 500 }),
    ]));
    await context.close();
  });

  it("drains tasks added while stop is waiting", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "stable-drain",
      name: "stable drain",
      startUrl: "http://localhost/drain",
    });
    await recorder.start();
    const first = deferred();
    const second = deferred();
    const pending = (recorder as unknown as { pending: Set<Promise<void>> }).pending;
    const secondTask = second.promise.then(() => undefined);
    const firstTask = first.promise.then(() => {
      pending.add(secondTask);
      void secondTask.then(() => pending.delete(secondTask), () => pending.delete(secondTask));
    });
    pending.add(firstTask);
    void firstTask.then(() => pending.delete(firstTask), () => pending.delete(firstTask));

    let stopped = false;
    const stopping = recorder.stop().then((recording) => {
      stopped = true;
      return recording;
    });
    first.resolve(undefined);
    await firstTask;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopped).toBe(false);
    second.resolve(undefined);
    await stopping;
    expect(stopped).toBe(true);
    await context.close();
  });

  it("shares one stop operation across concurrent callers", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "concurrent-stop",
      name: "concurrent stop",
      startUrl: "http://localhost/stop",
    });
    await recorder.start();
    const cleanup = vi.fn();
    (recorder as unknown as { cleanups: Array<() => void> }).cleanups.push(cleanup);

    const first = recorder.stop();
    const second = recorder.stop();
    const [firstRecording, secondRecording] = await Promise.all([first, second]);

    expect(secondRecording).toBe(firstRecording);
    expect(cleanup).toHaveBeenCalledOnce();
    await context.close();
  });

  it("sanitizes startUrl and rejects non-http recording starts", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "safe-start-url",
      name: "safe start url",
      startUrl: "http://user:password@localhost/form?token=secret-query#secret-hash",
    });
    await recorder.start();
    const recording = await recorder.stop();

    expect(recording.startUrl).toBe("http://localhost/form");
    expect(JSON.stringify(recording)).not.toMatch(/password|secret-query|secret-hash/u);

    const rejected = new ManualRecorder(context, pageManager, pageId, {
      id: "unsafe-start-url",
      name: "unsafe start url",
      startUrl: "data:text/html,secret-inline-start",
    });
    await expect(rejected.start()).rejects.toThrow("manual recorder startUrl must use http or https");
    await expect(rejected.start()).rejects.not.toThrow("secret-inline-start");
    await context.close();
  });
  it("captures click and coalesced input events through the page bridge", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "raw-1",
      name: "form",
      startUrl: "http://localhost/form",
    });

    await page.setContent(`<!doctype html><input aria-label="Email"><button>Submit</button>`);
    await recorder.start();
    await page.getByLabel("Email").fill("a@example.com");
    await page.getByRole("button", { name: "Submit" }).click();
    const recording = await recorder.stop();

    expect(recording.events.map((event) => event.type)).toEqual(["input", "change", "click"]);
    expect(recording.events.find((event) => event.type === "input" || event.type === "change")).toMatchObject({
      context: { pageId },
      target: { ariaLabel: "Email" },
      value: "a@example.com",
    });
    await context.close();
  });

  it("marks password input as redacted", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "raw-2",
      name: "login",
      startUrl: "http://localhost/login",
    });

    await page.setContent(`<!doctype html><input aria-label="Password" type="password">`);
    await recorder.start();
    await page.getByLabel("Password").fill("secret");
    await page.getByLabel("Password").press("Tab");
    const recording = await recorder.stop();

    expect(recording.events.find((event) => event.type === "input" || event.type === "change")).toMatchObject({
      context: { pageId },
      value: { redacted: true },
    });
    expect(JSON.stringify(recording)).not.toContain("secret");
    await context.close();
  });

  it("reuses one context bridge across recording lifecycles", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    await page.setContent(`<!doctype html><button>Record</button>`);

    const first = new ManualRecorder(context, pageManager, pageId, {
      id: "repeat",
      name: "first",
      startUrl: "http://localhost/recording",
    });
    await first.start();
    await page.getByRole("button", { name: "Record" }).click();
    const firstRecording = await first.stop();
    expect(await first.stop()).toEqual(firstRecording);
    await expect(first.start()).rejects.toThrow("manual recorder has already stopped");

    const second = new ManualRecorder(context, pageManager, pageId, {
      id: "repeat",
      name: "second",
      startUrl: "http://localhost/recording",
    });
    await second.start();
    await page.getByRole("button", { name: "Record" }).click();
    const recording = await second.stop();

    expect(recording.events.map((event) => event.type)).toEqual(["click"]);
    await context.close();
  });

  it("cleans listeners after a failed stop and returns the recording on retry", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "failed-stop",
      name: "failed stop",
      startUrl: "http://localhost/recording",
    });
    await recorder.start();
    const stopError = new Error("pending recorder task failed");
    (recorder as unknown as { pending: Set<Promise<void>> }).pending.add(Promise.reject(stopError));

    await expect(recorder.stop()).rejects.toBe(stopError);
    await expect(recorder.stop()).resolves.toMatchObject({ id: "failed-stop" });

    const replacement = new ManualRecorder(context, pageManager, pageId, {
      id: "replacement",
      name: "replacement",
      startUrl: "http://localhost/recording",
    });
    await expect(replacement.start()).resolves.toBeUndefined();
    await replacement.stop();
    await context.close();
  });

  it("ignores focus activity until a page-open event is recorded", async () => {
    const context = await browser.newContext();
    const initialPage = await context.newPage();
    const pendingPage = await context.newPage();
    const pageManager = new PageManager(context);
    const initialPageId = pageManager.getPageId(initialPage)!;
    const pendingPageId = pageManager.getPageId(pendingPage)!;
    const recorder = new ManualRecorder(context, pageManager, initialPageId, {
      id: "pending-focus",
      name: "pending focus",
      startUrl: "http://localhost/recording",
    });
    await recorder.start();
    const internals = recorder as unknown as {
      pageStates: Map<string, { opened: boolean; closed: boolean }>;
      acceptFocus(source: { page: typeof pendingPage }): void;
    };
    internals.pageStates.set(pendingPageId, { opened: false, closed: false });

    internals.acceptFocus({ page: pendingPage });
    const recording = await recorder.stop();

    expect(recording.events).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "page-switch", context: { pageId: pendingPageId } }),
    ]));
    await context.close();
  });

  it("reports registered opener page IDs without exposing page handles", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const openerPageId = pageManager.getPageId(page)!;
    const popupPromise = context.waitForEvent("page");
    await page.evaluate(() => window.open("about:blank", "page-manager-popup"));
    const popup = await popupPromise;
    const popupPageId = pageManager.getPageId(popup)!;

    expect((await pageManager.listPages()).find((summary) => summary.pageId === popupPageId)).toMatchObject({
      pageId: popupPageId,
      openerPageId,
    });
    await context.close();
  });

  it("keeps an immutable opener identity after opener navigation and close", async () => {
    const context = await browser.newContext();
    const opener = await context.newPage();
    await opener.setContent(`<!doctype html><title>Original opener</title>`);
    const pageManager = new PageManager(context);
    const openerPageId = pageManager.getPageId(opener)!;
    const popupPromise = context.waitForEvent("page");
    await opener.evaluate(() => window.open("about:blank", "immutable-opener-popup"));
    const popup = await popupPromise;
    const popupPageId = pageManager.getPageId(popup)!;
    await opener.goto("data:text/html,<title>Changed opener</title>");
    await opener.close();

    expect((await pageManager.listPages()).find((summary) => summary.pageId === popupPageId)).toMatchObject({
      openerPageId,
      opener: {
        pageId: openerPageId,
        url: "about:blank",
        title: "Original opener",
      },
    });
    await context.close();
  });

  it("releases opener metadata when the child page closes", async () => {
    const context = await browser.newContext();
    const opener = await context.newPage();
    const pageManager = new PageManager(context);
    const metadata = (pageManager as unknown as { openerIdentities: Map<string, Promise<unknown>> }).openerIdentities;
    const baseline = metadata.size;

    for (let index = 0; index < 3; index += 1) {
      const popupPromise = context.waitForEvent("page");
      await opener.evaluate(() => window.open("about:blank"));
      const popup = await popupPromise;
      await expect.poll(() => metadata.size).toBe(baseline + 1);
      await popup.close();
      await expect.poll(() => metadata.size).toBe(baseline);
    }

    await context.close();
  });

  it("does not record character keys separately from editable input values", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    await page.setContent(`<!doctype html><input aria-label="Name"><input aria-label="Password" type="password">`);
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "editable-keys",
      name: "editable keys",
      startUrl: "http://localhost/recording",
    });

    await recorder.start();
    await page.getByLabel("Name").pressSequentially("ab");
    await page.getByLabel("Password").pressSequentially("s3");
    await page.getByLabel("Password").evaluate((password) => {
      password.dispatchEvent(new KeyboardEvent("keydown", { key: "@", ctrlKey: true, altKey: true, bubbles: true }));
    });
    const recording = await recorder.stop();

    expect(recording.events.filter((event) => event.type === "key")).toEqual([]);
    expect(JSON.stringify(recording)).not.toContain('"key":"s"');
    expect(JSON.stringify(recording)).not.toContain('"key":"3"');
    await context.close();
  });

  it("records final editable values without paste cut shift AltGraph or composition key noise", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    await page.setContent(`<!doctype html><input aria-label="Editor">`);
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "editable-shortcuts",
      name: "editable shortcuts",
      startUrl: "http://localhost/editor",
    });
    await recorder.start();
    const editor = page.getByLabel("Editor");

    await editor.focus();
    await page.keyboard.down("Control");
    await page.keyboard.press("a");
    await page.keyboard.up("Control");
    await editor.evaluate((input) => {
      const target = input as HTMLInputElement;
      const key = (value: string, init: KeyboardEventInit = {}): void => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, ...init }));
      };
      const keyUp = (value: string, init: KeyboardEventInit = {}): void => {
        target.dispatchEvent(new KeyboardEvent("keyup", { key: value, bubbles: true, ...init }));
      };
      const inputValue = (value: string, inputType: string): void => {
        target.value = value;
        target.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType }));
      };

      key("Control", { ctrlKey: true });
      key("v", { ctrlKey: true });
      inputValue("pasted", "insertFromPaste");
      keyUp("Control");
      key("Control", { ctrlKey: true });
      key("x", { ctrlKey: true });
      inputValue("", "deleteByCut");
      keyUp("Control");
      key("Shift", { shiftKey: true });
      key("A", { shiftKey: true });
      inputValue("A", "insertText");
      keyUp("Shift");
      key("Control", { ctrlKey: true, altKey: true });
      key("Alt", { ctrlKey: true, altKey: true });
      key("@", { ctrlKey: true, altKey: true });
      inputValue("A@", "insertText");
      keyUp("Alt", { ctrlKey: true });
      keyUp("Control");
      key("Process", { isComposing: true });
      inputValue("A@文", "insertCompositionText");
    });
    const recording = await recorder.stop();
    const keys = recording.events.filter((event) => event.type === "key");
    const inputs = recording.events.filter((event) => event.type === "input");

    expect(keys).toEqual([
      expect.objectContaining({ key: "Control", event: "down" }),
      expect.objectContaining({ key: "a", event: "press" }),
      expect.objectContaining({ key: "Control", event: "up" }),
    ]);
    expect(inputs.at(-1)).toMatchObject({ value: "A@文" });
    expect(JSON.stringify(keys)).not.toMatch(/"key":"(?:v|x|A|@|Process|Shift|Alt)"/u);
    await context.close();
  });

  it("closes an emitted modifier sequence when stop happens before keyup", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    await page.setContent(`<!doctype html><input aria-label="Editor">`);
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "modifier-stop",
      name: "modifier stop",
      startUrl: "http://localhost/editor",
    });

    await recorder.start();
    await page.getByLabel("Editor").focus();
    await page.keyboard.down("Control");
    await page.keyboard.press("a");
    const recording = await recorder.stop();
    const keys = recording.events.filter((event) => event.type === "key");
    const normalized = normalizeRecording(recording);

    expect(keys).toEqual([
      expect.objectContaining({ key: "Control", event: "down" }),
      expect.objectContaining({ key: "a", event: "press" }),
      expect.objectContaining({ key: "Control", event: "up" }),
    ]);
    expect(normalized.script.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({
        action: {
          kind: "key_sequence",
          keys: [
            { key: "Control", event: "down" },
            { key: "a", event: "press" },
            { key: "Control", event: "up" },
          ],
        },
      }),
    ]));
    await context.close();
  });

  it("records SPA navigation without duplicating a normal page load", async () => {
    const context = await browser.newContext();
    await context.route("http://recorder.test/**", async (route) => route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Recorder navigation</title>",
    }));
    const page = await context.newPage();
    await page.goto("http://recorder.test/start");
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "spa-navigation",
      name: "spa navigation",
      startUrl: page.url(),
    });

    await recorder.start();
    await page.evaluate(() => history.pushState({}, "", "/pushed"));
    await expect.poll(() => (recorder as unknown as { events: Array<{ type: string }> }).events.filter((event) => event.type === "navigate").length).toBe(1);
    await page.evaluate(() => { location.hash = "section"; });
    await expect.poll(() => (recorder as unknown as { events: Array<{ type: string }> }).events.filter((event) => event.type === "navigate").length).toBe(2);
    await page.goto("http://recorder.test/next");
    await expect.poll(() => (recorder as unknown as { events: Array<{ type: string }> }).events.filter((event) => event.type === "navigate").length).toBe(3);
    const recording = await recorder.stop();
    const navigations = recording.events.filter((event) => event.type === "navigate");

    expect(navigations.map((event) => event.url)).toEqual([
      "http://recorder.test/pushed",
      "http://recorder.test/pushed",
      "http://recorder.test/next",
    ]);
    await context.close();
  });

  it("drains rapid SPA history events before immediate stop", async () => {
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const context = await browser.newContext();
      await context.route("http://history.test/**", async (route) => route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>History drain</title>",
      }));
      const page = await context.newPage();
      await page.goto("http://history.test/start");
      const pageManager = new PageManager(context);
      const pageId = pageManager.getPageId(page)!;
      const recorder = new ManualRecorder(context, pageManager, pageId, {
        id: `history-drain-${iteration}`,
        name: "history drain",
        startUrl: page.url(),
      });

      await recorder.start();
      await page.evaluate(() => {
        history.pushState({}, "", "#a");
        history.pushState({}, "", "#b");
      });
      await Promise.all([
        page.waitForURL(/#a$/u),
        page.evaluate(() => history.back()),
      ]);
      const recording = await recorder.stop();
      const navigations = recording.events.filter((event) => event.type === "navigate");

      expect(navigations).toHaveLength(3);
      expect(navigations.map((event) => event.url)).toEqual([
        "http://history.test/start",
        "http://history.test/start",
        "http://history.test/start",
      ]);
      await context.close();
    }
  });

  it("drains synchronous DOM bridge events before immediate stop", async () => {
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.setContent(`<!doctype html><button>Immediate</button>`);
      const pageManager = new PageManager(context);
      const pageId = pageManager.getPageId(page)!;
      const recorder = new ManualRecorder(context, pageManager, pageId, {
        id: `dom-drain-${iteration}`,
        name: "DOM drain",
        startUrl: "http://localhost/dom-drain",
      });

      await recorder.start();
      await page.evaluate(() => {
        const button = document.querySelector("button")!;
        for (let index = 0; index < 10; index += 1) button.click();
      });
      const recording = await recorder.stop();

      expect(recording.events.filter((event) => event.type === "click")).toHaveLength(10);
      await context.close();
    }
  });

  it("reports a tracked lifecycle failure even after the task leaves pending", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "tracked-failure",
      name: "tracked failure",
      startUrl: "http://localhost/failure",
    });
    await recorder.start();
    const failure = new Error("tracked lifecycle failed");
    const release = deferred();
    const internals = recorder as unknown as {
      enqueuePageLifecycle(pageId: string, work: () => Promise<void>): void;
      pending: Set<Promise<void>>;
    };
    internals.enqueuePageLifecycle(pageId, async () => {
      await release.promise;
      throw failure;
    });
    release.resolve(undefined);
    await expect.poll(() => internals.pending.size).toBe(0);

    await expect(recorder.stop()).rejects.toBe(failure);
    await expect(recorder.stop()).resolves.toMatchObject({ id: "tracked-failure" });
    const replacement = new ManualRecorder(context, pageManager, pageId, {
      id: "tracked-failure-replacement",
      name: "tracked failure replacement",
      startUrl: "http://localhost/failure",
    });
    await replacement.start();
    await replacement.stop();
    await context.close();
  });

  it("serializes consecutive navigation lifecycle work in trigger order", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "navigation-order",
      name: "navigation order",
      startUrl: "http://localhost/navigation",
    });
    await recorder.start();
    const releaseFirstTitle = deferred();
    const internals = recorder as unknown as {
      recordNavigation(
        pageId: string,
        url: string,
        title: Promise<string>,
        token?: string,
        source?: "browser" | "frame",
      ): Promise<void>;
    };
    const originalRecordNavigation = internals.recordNavigation.bind(recorder);
    let delayFirst = true;
    vi.spyOn(internals, "recordNavigation").mockImplementation(async (targetPageId, url, titlePromise, token, source) => {
      const title = await titlePromise;
      if (title === "First" && delayFirst) {
        delayFirst = false;
        await releaseFirstTitle.promise;
      }
      await originalRecordNavigation(targetPageId, url, Promise.resolve(title), token, source);
    });

    await page.goto("data:text/html,<title>First</title>");
    await page.goto("data:text/html,<title>Second</title>");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const beforeRelease = (recorder as unknown as { events: Array<{ type: string; title?: string }> }).events;
    expect(beforeRelease.filter((event) => event.type === "navigate")).toEqual([]);
    releaseFirstTitle.resolve(undefined);
    await expect.poll(() => (recorder as unknown as { events: Array<{ type: string }> }).events.filter((event) => event.type === "navigate").length).toBe(2);
    const recording = await recorder.stop();

    expect(recording.events.filter((event) => event.type === "navigate").map((event) => "title" in event ? event.title : undefined)).toEqual(["First", "Second"]);
    await context.close();
  });

  it("rebuilds browser payloads from a strict whitelist", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "payload-whitelist",
      name: "payload whitelist",
      startUrl: "http://localhost/payload",
    });
    await recorder.start();
    const accept = (recorder as unknown as { acceptBrowserEvent(source: { page: Page }, payload: unknown): void }).acceptBrowserEvent.bind(recorder);

    accept({ page }, { type: "click", frame: null, target: { tag: "button", text: "Safe", injected: "secret-target" } });
    accept({ page }, { type: "input", frame: { url: "http://localhost/frame?secret=1", injected: "secret-frame" }, target: { tag: "input" }, value: { redacted: true, injected: "secret-value" } });
    accept({ page }, { type: "scroll", frame: null, dx: Number.POSITIVE_INFINITY, dy: 1 });
    accept({ page }, { type: "click", frame: null, target: { text: "missing-tag", injected: "secret-invalid" } });
    const recording = await recorder.stop();

    expect(recording.events.map((event) => event.type)).toEqual(["click", "input"]);
    expect(JSON.stringify(recording)).not.toContain("secret-");
    expect(recording.events.at(-1)).toMatchObject({ value: { redacted: true }, context: { frame: { url: "http://localhost/frame" } } });
    await context.close();
  });

  it("orders rapid popup open and close without switching to a closed page", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    await page.setContent(`<!doctype html><button onclick="const popup = window.open('about:blank'); popup.close()">Flash popup</button>`);
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "rapid-popup",
      name: "rapid popup",
      startUrl: "http://localhost/recording",
    });

    await recorder.start();
    await page.getByRole("button", { name: "Flash popup" }).click();
    await expect.poll(() => (recorder as unknown as { events: Array<{ type: string }> }).events.some((event) => event.type === "page-close")).toBe(true);
    const recording = await recorder.stop();
    const pageOpen = recording.events.find((event) => event.type === "page-open");
    const popupPageId = pageOpen !== undefined && "context" in pageOpen ? pageOpen.context.pageId : undefined;
    const openIndex = recording.events.findIndex((event) => event.type === "page-open");
    const closeIndex = recording.events.findIndex((event) => event.type === "page-close" && "context" in event && event.context.pageId === popupPageId);

    expect(popupPageId).toEqual(expect.any(String));
    expect(openIndex).toBeGreaterThanOrEqual(0);
    expect(closeIndex).toBeGreaterThan(openIndex);
    expect(recording.events.slice(closeIndex + 1)).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "page-switch", context: { pageId: popupPageId } }),
    ]));
    await context.close();
  });

  it("does not retain non-http URL payloads", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageManager = new PageManager(context);
    const pageId = pageManager.getPageId(page)!;
    const recorder = new ManualRecorder(context, pageManager, pageId, {
      id: "safe-url",
      name: "safe url",
      startUrl: "http://localhost/recording",
    });

    await recorder.start();
    const dataPage = await context.newPage();
    await dataPage.goto("data:text/html,<title>Data Page</title><p>sensitive-inline-payload</p>");
    await expect.poll(() => (recorder as unknown as { events: Array<{ type: string }> }).events.some((event) => event.type === "navigate")).toBe(true);
    const recording = await recorder.stop();

    expect(JSON.stringify(recording)).not.toContain("sensitive-inline-payload");
    await context.close();
  });
});
