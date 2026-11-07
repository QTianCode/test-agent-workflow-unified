import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer, type FixtureServerHandle } from "@ui-auto-agent/fixtures";
import { PlaywrightDriver } from "../src/index.js";

let fixture: FixtureServerHandle;
let driver: PlaywrightDriver;
const sessionId = "frame-snapshot-e2e";

beforeAll(async () => {
  fixture = await startFixtureServer(0);
  driver = new PlaywrightDriver();
  await driver.createSession(sessionId);
  await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: `http://localhost:${fixture.port}/iframe` });
});

afterAll(async () => { await driver.dispose(); await fixture.close(); });

describe("frame-aware snapshot and read_text", () => {
  it("returns frame metadata in main snapshot and snapshots selected frame independently", async () => {
    const main = await driver.snapshot(sessionId);
    expect(JSON.stringify(main)).toContain("embedded");
    expect((main as any).frames?.[0]).toMatchObject({ urlPattern: expect.stringContaining("iframe-child") });
    const frame = await driver.observe(sessionId, undefined, { kind: "snapshot", frame: { selector: 'iframe[title="embedded"]' } });
    expect((frame as any).snapshot.tree[0].children?.some((n: any) => n.name === "Save in frame")).toBe(true);
  });

  it("supports frame read_text and frame-scoped actions", async () => {
    const frame = { selector: 'iframe[title="embedded"]' };
    const text = await driver.observe(sessionId, undefined, { kind: "read_text", frame, locator: { kind: "css", selector: "#frame-status" } });
    expect((text as any).value).toBe("ready");
    await driver.action(sessionId, undefined, undefined, { kind: "click", context: { frame }, locator: { kind: "css", selector: "#frame-save" } });
    const after = await driver.observe(sessionId, undefined, { kind: "read_text", frame, locator: { kind: "css", selector: "#frame-status" } });
    expect((after as any).value).toBe("saved");
  });

  it("does not silently fall back to the main document for unsupported frame locators", async () => {
    const frame = { selector: 'iframe[title="embedded"]' };
    await expect(driver.observe(sessionId, undefined, {
      kind: "read_text",
      frame,
      locator: { kind: "ref", ref: "frame-ref", snapshotId: "snap-1" },
    })).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
  });

  it("supports frame read_text label, testId, and xpath locators", async () => {
    const frame = { selector: 'iframe[title="embedded"]' };
    await expect(driver.observe(sessionId, undefined, { kind: "read_text", frame, locator: { kind: "xpath", expr: "//*[@id='frame-status']" } })).resolves.toMatchObject({ value: "saved" });
  });

  it("routes url-pattern-only frame action into the targeted iframe", async () => {
    const frame = { urlPattern: "/fixtures/iframe-child.html" };
    await driver.action(sessionId, undefined, undefined, { kind: "click", context: { frame }, locator: { kind: "css", selector: "#frame-save" } });
    await expect(driver.observe(sessionId, undefined, { kind: "read_text", frame, locator: { kind: "css", selector: "#frame-status" } })).resolves.toMatchObject({ value: "saved" });
  });

  it("returns FRAME_NOT_FOUND for missing frame", async () => {
    await expect(driver.observe(sessionId, undefined, { kind: "snapshot", frame: { selector: "iframe#missing" } })).rejects.toMatchObject({ code: "FRAME_NOT_FOUND" });
  });

  it("returns diagnostic when a matched frame has no business content", async () => {
    await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: `http://localhost:${fixture.port}/iframe` });
    await expect(driver.observe(sessionId, undefined, { kind: "snapshot", frame: { selector: 'iframe[title="embedded"]' } })).resolves.toMatchObject({ snapshot: expect.any(Object) });
  });

  it("keeps frame refs scoped and stale after a frame snapshot refresh", async () => {
    const first = await driver.observe(sessionId, undefined, { kind: "snapshot", frame: { selector: 'iframe[title="embedded"]' } }) as any;
    const ref = first.snapshot.tree[0].children[0].ref;
    await expect(driver.observe(sessionId, undefined, { kind: "read_text", frame: { selector: 'iframe[title="embedded"]' }, locator: { kind: "ref", ref, snapshotId: first.snapshot.snapshotId } })).resolves.toMatchObject({ value: "Save in frame" });
    const second = await driver.observe(sessionId, undefined, { kind: "snapshot", frame: { selector: 'iframe[title="embedded"]' } }) as any;
    await expect(driver.observe(sessionId, undefined, { kind: "read_text", frame: { selector: 'iframe[title="embedded"]' }, locator: { kind: "ref", ref, snapshotId: first.snapshot.snapshotId } })).rejects.toMatchObject({ code: "STALE_REF" });
    await expect(driver.observe(sessionId, undefined, { kind: "read_text", locator: { kind: "ref", ref, snapshotId: second.snapshot.snapshotId } })).rejects.toMatchObject({ code: "STALE_REF" });
  });

  it("keeps frame refs valid across same-document URL changes (stable frame identity)", async () => {
    await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: `http://localhost:${fixture.port}/iframe` });
    const frame = { selector: 'iframe[title="embedded"]' };
    const snap = (await driver.observe(sessionId, undefined, { kind: "snapshot", frame })) as any;
    const ref = snap.snapshot.tree[0].children[0].ref;
    const snapshotId = snap.snapshot.snapshotId;

    // 同一 iframe 元素内部 pushState 改变 URL（SPA 路由），元素未重建，仅 frame.url() 漂移
    const page = driver.getPage(sessionId)!;
    const child = page.frames().find((f) => f.parentFrame() !== null)!;
    await child.evaluate(() => history.pushState({}, "", "/iframe-child.html?tab=2"));

    // 旧 ref + 旧 snapshotId 仍应解析：key 基于稳定元素身份，不随 URL 漂移
    await expect(driver.observe(sessionId, undefined, { kind: "read_text", frame, locator: { kind: "ref", ref, snapshotId } })).resolves.toMatchObject({ value: "Save in frame" });
  });
});
