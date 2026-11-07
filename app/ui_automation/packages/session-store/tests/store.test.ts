import { describe, it, expect, vi } from "vitest";
import { InMemorySessionStore } from "../src/index.js";

describe("InMemorySessionStore", () => {
  it("create + get + list", () => {
    const store = new InMemorySessionStore();
    store.create("sess-1", { browser: true });
    expect(store.get("sess-1")?.status).toBe("active");
    expect(store.get("sess-1")?.pageCount).toBe(1);
    expect(store.list()).toHaveLength(1);
  });

  it("get returns undefined for unknown id", () => {
    const store = new InMemorySessionStore();
    expect(store.get("nope")).toBeUndefined();
  });

  it("touch refreshes lastTouchedAt and reactivates idle", async () => {
    const store = new InMemorySessionStore({ idleTimeoutMs: 1000 });
    store.create("sess-1", {});
    const before = store.get("sess-1")!.lastTouchedAt;

    store.markIdle("sess-1");
    expect(store.get("sess-1")?.status).toBe("idle");

    await new Promise((r) => setTimeout(r, 5));
    store.touch("sess-1");
    expect(store.get("sess-1")?.status).toBe("active");
    expect(store.get("sess-1")!.lastTouchedAt).toBeGreaterThanOrEqual(before);
  });

  it("reaps idle sessions and calls onClose", async () => {
    const onClose = vi.fn().mockResolvedValue(undefined);
    const store = new InMemorySessionStore({ idleTimeoutMs: 100, onClose });
    store.create("sess-1", {});
    store.create("sess-2", {});

    // 模拟时间流逝
    await new Promise((r) => setTimeout(r, 120));
    await store.reapIdle();

    expect(store.get("sess-1")).toBeUndefined();
    expect(store.get("sess-2")).toBeUndefined();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("does not reap recently touched sessions", async () => {
    const onClose = vi.fn().mockResolvedValue(undefined);
    const store = new InMemorySessionStore({ idleTimeoutMs: 100, onClose });
    store.create("sess-1", {});
    await new Promise((r) => setTimeout(r, 50));
    store.touch("sess-1");
    await store.reapIdle(Date.now());
    expect(store.get("sess-1")).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("close is idempotent", async () => {
    const onClose = vi.fn().mockResolvedValue(undefined);
    const store = new InMemorySessionStore({ onClose });
    store.create("sess-1", {});
    await store.close("sess-1");
    await store.close("sess-1");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("dispose clears timer", () => {
    const store = new InMemorySessionStore();
    store.create("sess-1", {});
    store.dispose();
    // 不应抛错
    expect(store.list()).toHaveLength(1);
  });
});
