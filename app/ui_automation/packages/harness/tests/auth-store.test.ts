import { describe, expect, it } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthStore, originAllowed, type AuthProfileRecord } from "../src/index.js";
import type { StorageState } from "../src/index.js";

function sampleState(): StorageState {
  return {
    cookies: [
      { name: "token", value: "abc123", domain: "test34-admin.rrzuji.com", path: "/", expires: 1893456000, httpOnly: true, secure: true, sameSite: "Lax" },
    ],
    origins: [
      { origin: "https://test34-admin.rrzuji.com", localStorage: [{ name: "user", value: "admin" }] },
    ],
  };
}

function sampleRecord(overrides: Partial<AuthProfileRecord> = {}): AuthProfileRecord {
  return {
    profile: "test34-admin-at-13535333555",
    origins: ["https://test34-admin.rrzuji.com", "https://test34-admin-vue.rrzuji.com"],
    account: "13535333555",
    capturedAt: "2026-09-01T08:00:00.000Z",
    expiresAt: "2026-09-01T16:00:00.000Z",
    capturedBy: "test34-order-query-20260828",
    state: sampleState(),
    ...overrides,
  };
}

async function makeStore(now = () => new Date("2026-09-01T09:00:00.000Z")): Promise<AuthStore> {
  const root = await mkdtemp(join(tmpdir(), "auth-store-"));
  return new AuthStore(root, { now });
}

describe("auth-store", () => {
  it("round-trips a profile record on disk", async () => {
    const store = await makeStore();
    const meta = await store.save(sampleRecord());
    expect(meta).not.toHaveProperty("state");
    expect(meta.profile).toBe("test34-admin-at-13535333555");

    const loaded = await store.load("test34-admin-at-13535333555");
    expect(loaded?.state.cookies[0]?.name).toBe("token");
    expect(loaded?.origins).toContain("https://test34-admin.rrzuji.com");
  });

  it("rejects path traversal and malformed profile keys", async () => {
    const store = await makeStore();
    await expect(store.load("../escape")).rejects.toThrow("INVALID_AUTH_PROFILE");
    await expect(store.save(sampleRecord({ profile: "Bad_KEY" }))).rejects.toThrow("INVALID_AUTH_PROFILE");
    await expect(store.invalidate("a/b")).rejects.toThrow("INVALID_AUTH_PROFILE");
  });

  it("rejects malformed storage state instead of persisting garbage", async () => {
    const store = await makeStore();
    await expect(store.save(sampleRecord({ state: { cookies: [], origins: "nope" } as unknown as StorageState }))).rejects.toThrow("INVALID_AUTH_STATE");
    await expect(store.save(sampleRecord({ origins: [] }))).rejects.toThrow("origins must not be empty");
    await expect(store.save(sampleRecord({ origins: ["ftp://evil.example"] }))).rejects.toThrow("not a valid http(s) origin");
  });

  it("flags expired profiles by the injected clock", async () => {
    const store = await makeStore(() => new Date("2026-09-01T17:00:00.000Z"));
    const record = sampleRecord();
    expect(store.isExpired(record)).toBe(true);
    const fresh = await makeStore(() => new Date("2026-09-01T09:00:00.000Z"));
    expect(fresh.isExpired(record)).toBe(false);
  });

  it("invalidate removes the file and reports existence", async () => {
    const store = await makeStore();
    await store.save(sampleRecord());
    expect(await store.invalidate("test34-admin-at-13535333555")).toBe(true);
    expect(await store.invalidate("test34-admin-at-13535333555")).toBe(false);
    expect(await store.load("test34-admin-at-13535333555")).toBeUndefined();
  });

  it("lists profiles with expiry flags and never exposes token values", async () => {
    const store = await makeStore(() => new Date("2026-09-01T17:00:00.000Z"));
    await store.save(sampleRecord());
    await store.save(sampleRecord({ profile: "other-site", origins: ["https://other.example.com"], expiresAt: "2026-09-02T16:00:00.000Z" }));
    const listed = await store.list();
    expect(listed).toHaveLength(2);
    expect(listed.find((item) => item.profile === "test34-admin-at-13535333555")?.expired).toBe(true);
    expect(listed.find((item) => item.profile === "other-site")?.expired).toBe(false);
    expect(JSON.stringify(listed)).not.toContain("abc123");
  });

  it("writes atomically without leaving temp files behind", async () => {
    const store = await makeStore();
    await store.save(sampleRecord());
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(store.authDir);
    expect(entries).toEqual(["test34-admin-at-13535333555.json"]);
    const raw = await readFile(join(store.authDir, "test34-admin-at-13535333555.json"), "utf8");
    expect(raw).toContain("token");
  });

  it("serializes concurrent writes to the same profile without corruption", async () => {
    const store = await makeStore();
    await Promise.all([
      store.save(sampleRecord({ account: "first" })),
      store.save(sampleRecord({ account: "second" })),
      store.save(sampleRecord({ account: "third" })),
    ]);
    const loaded = await store.load("test34-admin-at-13535333555");
    expect(loaded).toBeDefined();
    expect(["first", "second", "third"]).toContain(loaded?.account);
  });
});

describe("originAllowed", () => {
  const record = sampleRecord();

  it("allows the exact declared origins including cross-origin iframe hosts", () => {
    expect(originAllowed(record, "https://test34-admin.rrzuji.com/site/login")).toBe(true);
    expect(originAllowed(record, "https://test34-admin-vue.rrzuji.com/order/manage/admin-list")).toBe(true);
  });

  it("rejects undeclared origins instead of widening scope", () => {
    expect(originAllowed(record, "https://test34-admin.rrzuji.com.evil.example.com/")).toBe(false);
    expect(originAllowed(record, "http://test34-admin.rrzuji.com/")).toBe(false);
    expect(originAllowed(record, "https://other.rrzuji.com/")).toBe(false);
    expect(originAllowed(record, "not-a-url")).toBe(false);
  });
});
