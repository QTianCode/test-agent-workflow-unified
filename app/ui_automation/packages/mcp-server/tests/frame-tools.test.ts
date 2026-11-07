import { describe, expect, it } from "vitest";
import { ToolSchemas } from "../src/tools.js";
import { handleAssert, handleClick, handleReadAttr, handleReadText, handleScrollUntilVisible, handleSnapshot, handleToggle, type HandlerContext } from "../src/handlers.js";

function contextWithDriver(observe: (sessionId: string, pageId: string | undefined, request: any) => Promise<any>): HandlerContext {
  const sessionStore = {
    get: (id: string) => id === "s1" ? { id, status: "active", createdAt: 0, lastTouchedAt: 0, context: {}, pageCount: 1 } : undefined,
    touch: () => undefined,
  } as any;
  return {
    driver: {
      capabilities: { core: [], assertions: [], observations: [] },
      observe,
    } as any,
    sessionStore,
    traceStore: { append: () => undefined } as any,
    allowlist: {} as any,
    scripts: new Map(),
    workspaceRoot: process.cwd(),
  };
}

function contextWithAssert(assert: (sessionId: string, pageId: string | undefined, request: any) => Promise<any>): HandlerContext {
  const ctx = contextWithDriver(async () => ({}));
  (ctx.driver as any).assert = assert;
  return ctx;
}

describe("MCP frame observations", () => {
  it("registers read_text and accepts frame on snapshot", () => {
    expect(ToolSchemas.read_text).toBeDefined();
    expect(ToolSchemas.snapshot.safeParse({ session_id: "s1", frame: { selector: "iframe#view" } }).success).toBe(true);
    expect(ToolSchemas.read_text.safeParse({ session_id: "s1", frame: { selector: "iframe#view" }, locator: { kind: "css", selector: "#order" } }).success).toBe(true);
    expect(ToolSchemas.read_attr.safeParse({ session_id: "s1", frame: { name: "content" }, locator: { kind: "css", selector: "#order" }, attrs: ["id"] }).success).toBe(true);
    expect(ToolSchemas.click.safeParse({ session_id: "s1", locator: { kind: "menuItem", name: "订单", menu: { kind: "css", selector: "#menu" } } }).success).toBe(true);
  });

  it("accepts structured (non-css) nested locators inside a frame locator", () => {
    const frame = (locator: unknown) => ({ session_id: "s1", locator: { kind: "frame", selector: "iframe#view", locator } });
    expect(ToolSchemas.click.safeParse(frame({ kind: "role", role: "button", name: "查询" })).success).toBe(true);
    expect(ToolSchemas.click.safeParse(frame({ kind: "text", text: "订单号" })).success).toBe(true);
    expect(ToolSchemas.type.safeParse({ ...frame({ kind: "label", label: "手机号" }), text: "13535920789" }).success).toBe(true);
    expect(ToolSchemas.click.safeParse(frame({ kind: "testId", id: "order-id" })).success).toBe(true);
    expect(ToolSchemas.click.safeParse(frame({ kind: "xpath", expr: "//button[@id='save']" })).success).toBe(true);
    // ref/coord/nl 在 frame 内仍应被拒绝（driver 会抛 STALE_REF）
    expect(ToolSchemas.click.safeParse(frame({ kind: "ref", ref: "e1", snapshotId: "snap-1" })).success).toBe(false);
  });

  it("passes menuItem locators through click handler", async () => {
    const seen: any[] = [];
    const ctx = contextWithDriver(async () => ({}));
    (ctx.driver as any).locate = async (_sessionId: string, _pageId: string | undefined, locator: unknown) => { seen.push(["locate", locator]); return { hit: { ref: "r1", snapshotId: "s1" } }; };
    (ctx.driver as any).action = async (_sessionId: string, _pageId: string | undefined, _locator: unknown, request: unknown) => { seen.push(["action", request]); return {}; };
    await handleClick(ctx, { session_id: "s1", locator: { kind: "menuItem", name: "订单", menu: { kind: "css", selector: "#menu" } } } as any);
    expect(seen[0]).toEqual(["locate", { kind: "menuItem", name: "订单", menu: { kind: "css", selector: "#menu" } }]);
    expect(seen[1]).toEqual(["action", { kind: "click", locator: { kind: "menuItem", name: "订单", menu: { kind: "css", selector: "#menu" } }, traceStepRef: expect.any(String) }]);
  });

  it("passes frame to snapshot and returns read_text value with trace reference", async () => {
    const seen: any[] = [];
    const ctx = contextWithDriver(async (_sessionId, _pageId, request) => {
      seen.push(request);
      return request.kind === "read_text" ? { value: "ORD-001" } : { snapshot: { tree: [] } };
    });

    const snapshot = await handleSnapshot(ctx, { session_id: "s1", frame: { selector: "iframe#view" } });
    const text = await handleReadText(ctx, { session_id: "s1", frame: { selector: "iframe#view" }, locator: { kind: "css", selector: "#order" } });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ kind: "snapshot", frame: { selector: "iframe#view" }, traceStepRef: expect.any(String) });
    expect(seen[1]).toMatchObject({ kind: "read_text", frame: { selector: "iframe#view" }, locator: { kind: "css", selector: "#order" }, traceStepRef: expect.any(String) });
    expect((snapshot as any).traceStepRef).toBe(seen[0].traceStepRef);
    expect((text as any).traceStepRef).toBe(seen[1].traceStepRef);
    expect(text).toMatchObject({ ok: true, data: { value: "ORD-001" }, traceStepRef: expect.any(String) });
    expect(snapshot).toMatchObject({ ok: true, traceStepRef: expect.any(String) });
  });

  it("injects the outer trace ref into read_attr requests", async () => {
    const seen: any[] = [];
    const ctx = contextWithDriver(async (_sessionId, _pageId, request) => { seen.push(request); return { values: { id: "order" } }; });
    const response = await handleReadAttr(ctx, { session_id: "s1", frame: { selector: "iframe#view" }, locator: { kind: "css", selector: "#order" }, attrs: ["id"] });
    expect(seen[0]).toMatchObject({ kind: "read_attr", traceStepRef: expect.any(String) });
    expect((response as any).traceStepRef).toBe(seen[0].traceStepRef);
  });

  it("injects the outer trace ref into frame assertion requests", async () => {
    const seen: any[] = [];
    const ctx = contextWithAssert(async (_sessionId, _pageId, request) => { seen.push(request); throw new Error("frame failure"); });
    const response = await handleAssert(ctx, { session_id: "s1", kind: "text", frame: { selector: "iframe#view" }, locator: { kind: "css", selector: "#order" }, expected: "ORD-001" } as any);
    expect(seen[0]).toMatchObject({ kind: "text", frame: { selector: "iframe#view" }, traceStepRef: expect.any(String) });
    expect((response as any).traceStepRef).toBe(seen[0].traceStepRef);
  });

  it("dispatches toggle and scroll_until_visible actions with correct request shape", async () => {
    const seen: any[] = [];
    const ctx = contextWithDriver(async () => ({}));
    (ctx.driver as any).locate = async () => ({ hit: { ref: "r1", snapshotId: "s1" } });
    (ctx.driver as any).action = async (_s: string, _p: string | undefined, _l: unknown, request: unknown) => { seen.push(request); return {}; };

    await handleToggle(ctx, { session_id: "s1", locator: { kind: "css", selector: "#ck" }, checked: true, force: true } as any);
    await handleScrollUntilVisible(ctx, { session_id: "s1", locator: { kind: "css", selector: "#list" }, maxScrolls: 8, stepY: 120 } as any);

    expect(seen[0]).toMatchObject({ kind: "toggle", locator: { kind: "css", selector: "#ck" }, checked: true, force: true });
    expect(seen[1]).toMatchObject({ kind: "scroll_until_visible", locator: { kind: "css", selector: "#list" }, maxScrolls: 8, stepY: 120 });
  });
});
