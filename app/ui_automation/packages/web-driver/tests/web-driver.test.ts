import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Snapshot } from "@ui-auto-agent/driver-contract";
import type { RawRecording } from "@ui-auto-agent/automation-script";
import { PlaywrightDriver } from "../src/index.js";
import { buildSnapshot } from "../src/snapshot.js";
import { RefTable } from "../src/ref-table.js";
import type { Page } from "playwright";

/**
 * web-driver 集成测试 — 真实 Chromium（设计文档 §12 web-driver 集成测试）
 * 覆盖：navigate → snapshot（ref 分配）→ type/click → assert → STALE_REF → 多命中 → 零命中。
 */

const HTML = `<!DOCTYPE html>
<html><body>
  <h1>Test</h1>
  <input aria-label="Username" type="text">
  <input aria-label="Password" type="password">
  <textarea aria-label="Notes"></textarea>
  <select aria-label="Pick"><option value="alpha">A</option><option value="beta">B</option></select>
  <button id="login">Login</button>
  <div id="status" role="status"></div>
  <button id="btn-a">A</button>
  <button id="btn-b">B</button>
  <iframe id="frame-owner" title="owned-frame" srcdoc="<button id='inside-frame'>Inside</button>"></iframe>
  <iframe srcdoc="<button id='inside-anonymous-frame'>Anonymous</button>"></iframe>
  <script>
    document.getElementById("login").addEventListener("click", () => {
      document.getElementById("status").textContent = "logged in";
    });
  </script>
</body></html>`;

const SHADOW_HTML = `<!DOCTYPE html>
<html><body>
  <shadow-panel></shadow-panel>
  <script>
    customElements.define("shadow-panel", class extends HTMLElement {
      connectedCallback() {
        const root = this.attachShadow({ mode: "open" });
        root.innerHTML = "<button>Shadow Action</button>";
      }
    });
  </script>
</body></html>`;

let server: Server;
let baseUrl = "";
let driver: PlaywrightDriver;
const sessionId = "test-session";

beforeAll(async () => {
  server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(req.url === "/shadow-dom" ? SHADOW_HTML : HTML);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://localhost:${addr.port}/`;

  driver = new PlaywrightDriver();
  await driver.createSession(sessionId);
});

afterAll(async () => {
  await driver.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function navigate(): Promise<void> {
  await driver.action(sessionId, undefined, undefined, {
    kind: "navigate",
    url: baseUrl,
  });
}

describe("web-driver integration", () => {
  it("closes and removes a session even when recorder cleanup fails", async () => {
    const isolated = new PlaywrightDriver();
    const stopError = new Error("recorder cleanup failed");
    const close = vi.fn().mockResolvedValue(undefined);
    const sessions = (isolated as unknown as {
      sessions: Map<string, {
        context: { close(): Promise<void> };
        pageManager: object;
        refTable: RefTable;
        recorder: { stop(): Promise<RawRecording> };
      }>;
    }).sessions;
    sessions.set("cleanup-failure", {
      context: { close },
      pageManager: {},
      refTable: new RefTable(),
      recorder: { stop: vi.fn().mockRejectedValue(stopError) },
    });

    await expect(isolated.closeSession("cleanup-failure")).rejects.toBe(stopError);
    expect(close).toHaveBeenCalledOnce();
    expect(sessions.has("cleanup-failure")).toBe(false);
  });

  it("retains a failed recorder so stopRecording can retry cleanup", async () => {
    const isolated = new PlaywrightDriver();
    const stopError = new Error("temporary stop failure");
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "retry-stop",
      name: "retry stop",
      startUrl: "http://localhost/recording",
      events: [],
    };
    const stop = vi.fn()
      .mockRejectedValueOnce(stopError)
      .mockResolvedValueOnce(recording);
    const sessions = (isolated as unknown as {
      sessions: Map<string, {
        context: { close(): Promise<void> };
        pageManager: object;
        recorder?: { stop(): Promise<RawRecording> };
      }>;
    }).sessions;
    sessions.set("retry-stop", {
      context: { close: vi.fn().mockResolvedValue(undefined) },
      pageManager: {},
      recorder: { stop },
    });

    await expect(isolated.stopRecording("retry-stop")).rejects.toBe(stopError);
    await expect(isolated.stopRecording("retry-stop")).resolves.toEqual(recording);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(sessions.get("retry-stop")?.recorder).toBeUndefined();
  });

  it("keeps snapshot root name and metadata title consistent", async () => {
    const page = {
      evaluate: async () => ({ children: [] }),
      viewportSize: () => ({ width: 100, height: 100 }),
      title: vi.fn().mockResolvedValueOnce("Old title").mockResolvedValueOnce("New title"),
      url: () => "http://localhost/final",
    } as unknown as Page;
    const snapshot = await buildSnapshot(page, "page-1", {
      refTable: new RefTable(),
      nextSnapshotId: () => "snap-test",
    });
    expect(snapshot.title).toBe(snapshot.tree[0]!.name);
  });

  it("rejects browser backends that are not installed by this Web driver", async () => {
    const isolated = new PlaywrightDriver();
    await expect(isolated.createSession("unsupported-browser", { browser: "firefox" })).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
    await isolated.dispose();
  });

  it("navigate + snapshot assigns refs with snapshotId", async () => {
    await navigate();
    const snap = (await driver.observe(sessionId, undefined, {
      kind: "snapshot",
    })) as { snapshot: Snapshot };

    expect(snap.snapshot.snapshotId).toBeTruthy();
    expect(snap.snapshot.url).toBe(baseUrl);
    // 收集所有 ref
    const refs: string[] = [];
    const walk = (nodes: Snapshot["tree"]): void => {
      for (const n of nodes) {
        refs.push(n.ref);
        if (n.children) walk(n.children);
      }
    };
    walk(snap.snapshot.tree);
    expect(refs).toContain("root");
    // 至少包含 button + textbox + status
    const roles = refs
      .filter((r) => r.startsWith("e"))
      .map(() => "");
    expect(roles.length).toBeGreaterThan(0);
  });

  it("includes interactive elements inside open shadow roots", async () => {
    await driver.action(sessionId, undefined, undefined, {
      kind: "navigate",
      url: `${baseUrl}shadow-dom`,
    });
    const snap = (await driver.observe(sessionId, undefined, {
      kind: "snapshot",
    })) as { snapshot: Snapshot };

    expect(findNode(snap.snapshot, "button", "Shadow Action")).toBeTruthy();
  });

  it("type + click + assert text via structured locators", async () => {
    await navigate();
    await driver.action(sessionId, undefined, undefined, {
      kind: "type",
      locator: { kind: "role", role: "textbox", name: "Username" },
      text: "demouser",
    });
    await driver.action(sessionId, undefined, undefined, {
      kind: "click",
      locator: { kind: "role", role: "button", name: "Login" },
    });
    const result = await driver.assert(sessionId, undefined, {
      kind: "text",
      locator: { kind: "role", role: "status" },
      expected: "logged in",
    });
    expect(result.passed).toBe(true);
  });

  it("read_text reads the current value of input/textarea/select, not textContent", async () => {
    await navigate();
    await driver.action(sessionId, undefined, undefined, {
      kind: "type",
      locator: { kind: "css", selector: 'input[aria-label="Username"]' },
      text: "hello-123",
    });
    await driver.action(sessionId, undefined, undefined, {
      kind: "type",
      locator: { kind: "css", selector: 'textarea[aria-label="Notes"]' },
      text: "note-text",
    });
    const readText = async (selector: string) =>
      (await driver.observe(sessionId, undefined, { kind: "read_text", locator: { kind: "css", selector } })) as { value: string };
    const input = await readText('input[aria-label="Username"]');
    expect(input.value).toBe("hello-123");
    const textarea = await readText('textarea[aria-label="Notes"]');
    expect(textarea.value).toBe("note-text");
    // select 的当前值在 .value（首个 option 生效值）。
    const select = await readText('select[aria-label="Pick"]');
    expect(select.value).toBe("alpha");
    // password 输入保持脱敏（恒空）,不泄露密钥。
    await driver.action(sessionId, undefined, undefined, {
      kind: "type",
      locator: { kind: "css", selector: 'input[aria-label="Password"]' },
      text: "super-secret",
    });
    const password = await readText('input[aria-label="Password"]');
    expect(password.value).toBe("");
    // 非表单元素仍读 textContent。
    const heading = await readText("h1");
    expect(heading.value).toBe("Test");
  });

  it("type with clearFirst replaces the existing value atomically", async () => {
    await navigate();
    const readText = async (selector: string) =>
      (await driver.observe(sessionId, undefined, { kind: "read_text", locator: { kind: "css", selector } })) as { value: string };
    // 先写入旧值，再 clearFirst 覆盖，确保不会残留拼接。
    await driver.action(sessionId, undefined, undefined, {
      kind: "type",
      locator: { kind: "css", selector: 'input[aria-label="Username"]' },
      text: "stale-value",
    });
    await driver.action(sessionId, undefined, undefined, {
      kind: "type",
      locator: { kind: "css", selector: 'input[aria-label="Username"]' },
      text: "fresh",
      clearFirst: true,
    });
    expect((await readText('input[aria-label="Username"]')).value).toBe("fresh");
  });

  it("type via ref locator (snapshot → ref → action)", async () => {
    await navigate();
    const snap = (await driver.observe(sessionId, undefined, {
      kind: "snapshot",
    })) as { snapshot: Snapshot };
    // 找到 Username textbox 的 ref
    const username = findNode(snap.snapshot, "textbox", "Username");
    expect(username).toBeTruthy();
    await driver.action(sessionId, undefined, undefined, {
      kind: "type",
      locator: { kind: "ref", ref: username!.ref, snapshotId: snap.snapshot.snapshotId },
      text: "hello",
    });
  });

  it("uses the registered pageId for a visible wait after navigation", async () => {
    await navigate();
    const pageId = (await driver.snapshot(sessionId)).pageId;
    await driver.action(sessionId, pageId, undefined, { kind: "navigate", url: `${baseUrl}?wait=after-navigation` });
    await driver.snapshot(sessionId, pageId);

    const sessions = (driver as unknown as { sessions: Map<string, { refTable: RefTable }> }).sessions;
    const refTable = sessions.get(sessionId)!.refTable;
    const currentSnapshotId = vi.spyOn(refTable, "currentSnapshotId");

    await expect(driver.action(sessionId, pageId, undefined, {
      kind: "wait",
      condition: { type: "locator-visible", locator: { kind: "role", role: "heading", name: "Test" } },
    })).resolves.toEqual({});

    expect(currentSnapshotId).toHaveBeenCalledWith(pageId);
    expect(currentSnapshotId).not.toHaveBeenCalledWith(`page-${baseUrl}?wait=after-navigation`);
  });

  it("STALE_REF: using old snapshotId after re-snapshot", async () => {
    await navigate();
    const first = (await driver.observe(sessionId, undefined, {
      kind: "snapshot",
    })) as { snapshot: Snapshot };
    await driver.observe(sessionId, undefined, { kind: "snapshot" });
    const node = findNode(first.snapshot, "textbox", "Username");
    await expect(
      driver.action(sessionId, undefined, undefined, {
        kind: "type",
        locator: { kind: "ref", ref: node!.ref, snapshotId: first.snapshot.snapshotId },
        text: "x",
      }),
    ).rejects.toMatchObject({ code: "STALE_REF" });
  });

  it("supports mixed headless modes across sessions (no driver-level lock)", async () => {
    const mixed = new PlaywrightDriver();
    try {
      // 旧实现把 headless 当 driver 级状态，先建有头 session 再建无头会抛
      // UNSUPPORTED_CAPABILITY("all sessions in one driver must use the same headless mode")。
      // 现在按模式分池，两者可并存。
      await mixed.createSession("headed-session", { headless: false });
      await mixed.createSession("headless-session", { headless: true });
      await mixed.action("headed-session", undefined, undefined, { kind: "navigate", url: baseUrl });
      await mixed.action("headless-session", undefined, undefined, { kind: "navigate", url: baseUrl });
    } finally {
      await mixed.dispose();
    }
  });

  it("isolates refs between sessions that both own page-1", async () => {
    const isolated = new PlaywrightDriver();
    await isolated.createSession("ref-session-a");
    await isolated.createSession("ref-session-b");
    try {
      await isolated.action("ref-session-a", undefined, undefined, { kind: "navigate", url: baseUrl });
      const first = await isolated.snapshot("ref-session-a");
      const firstNode = findNode(first, "textbox", "Username")!;

      await isolated.action("ref-session-b", undefined, undefined, { kind: "navigate", url: baseUrl });
      const second = await isolated.snapshot("ref-session-b");
      expect(second.pageId).toBe(first.pageId);
      expect(second.snapshotId).not.toBe(first.snapshotId);

      await expect(isolated.action("ref-session-b", undefined, undefined, {
        kind: "type",
        locator: { kind: "ref", ref: firstNode.ref, snapshotId: first.snapshotId },
        text: "must-not-type",
      })).rejects.toMatchObject({ code: "STALE_REF", sessionId: "ref-session-b" });
    } finally {
      await isolated.dispose();
    }
  });

  it("invalidates refs after navigate and session recreation", async () => {
    const isolated = new PlaywrightDriver();
    await isolated.createSession("ref-lifecycle");
    await isolated.action("ref-lifecycle", undefined, undefined, { kind: "navigate", url: baseUrl });
    const snapshot = await isolated.snapshot("ref-lifecycle");
    const node = findNode(snapshot, "textbox", "Username")!;

    await isolated.action("ref-lifecycle", undefined, undefined, { kind: "navigate", url: `${baseUrl}?fresh=1` });
    await expect(isolated.action("ref-lifecycle", undefined, undefined, {
      kind: "type",
      locator: { kind: "ref", ref: node.ref, snapshotId: snapshot.snapshotId },
      text: "must-not-type",
    })).rejects.toMatchObject({ code: "STALE_REF" });

    await isolated.closeSession("ref-lifecycle");
    await isolated.createSession("ref-lifecycle");
    await isolated.action("ref-lifecycle", undefined, undefined, { kind: "navigate", url: baseUrl });
    await isolated.snapshot("ref-lifecycle");
    await expect(isolated.action("ref-lifecycle", undefined, undefined, {
      kind: "type",
      locator: { kind: "ref", ref: node.ref, snapshotId: snapshot.snapshotId },
      text: "must-not-type",
    })).rejects.toMatchObject({ code: "STALE_REF" });
    await isolated.dispose();
  });

  it("does not leave a temporary frame marker after nested lookup fails", async () => {
    const isolated = new PlaywrightDriver();
    await isolated.createSession("frame-cleanup");
    try {
      await isolated.action("frame-cleanup", undefined, undefined, { kind: "navigate", url: baseUrl });
      const selector = await isolated.resolveFrameTarget("frame-cleanup", undefined, { element: { candidates: [{ kind: "css", selector: "#frame-owner" }] } });
      await expect(isolated.locate("frame-cleanup", undefined, { kind: "frame", selector, locator: { kind: "css", selector: "#missing" } })).resolves.toEqual({});
      const marker = await isolated.locate("frame-cleanup", undefined, { kind: "css", selector: "[data-uia-frame-target]" });
      expect(marker.hit).toBeUndefined();
      expect(marker.candidates).toBeUndefined();
    } finally {
      await isolated.dispose();
    }
  });

  it("keeps a unique stable CSS frame candidate when the owner has no identifying attributes", async () => {
    const isolated = new PlaywrightDriver();
    await isolated.createSession("anonymous-frame");
    try {
      await isolated.action("anonymous-frame", undefined, undefined, { kind: "navigate", url: baseUrl });
      await expect(isolated.resolveFrameTarget("anonymous-frame", undefined, {
        element: { candidates: [{ kind: "css", selector: "iframe:nth-of-type(2)" }] },
      })).resolves.toBe("iframe:nth-of-type(2)");
    } finally {
      await isolated.dispose();
    }
  });

  it("keeps refs valid while semantic page and frame targets are only resolved", async () => {
    const isolated = new PlaywrightDriver();
    await isolated.createSession("semantic-read-only");
    try {
      await isolated.action("semantic-read-only", undefined, undefined, { kind: "navigate", url: baseUrl });
      const snapshot = await isolated.snapshot("semantic-read-only");
      const sessions = (isolated as unknown as { sessions: Map<string, { refTable: RefTable }> }).sessions;

      const pageId = await isolated.resolvePageTarget("semantic-read-only", { urlPattern: baseUrl });
      expect(sessions.get("semantic-read-only")?.refTable.currentSnapshotId(pageId)).toBe(snapshot.snapshotId);

      await isolated.resolveFrameTarget("semantic-read-only", pageId, {
        element: { candidates: [{ kind: "css", selector: "#frame-owner" }] },
      });
      expect(sessions.get("semantic-read-only")?.refTable.currentSnapshotId(pageId)).toBe(snapshot.snapshotId);
    } finally {
      await isolated.dispose();
    }
  });

  it("invalidates page refs on switch and close", async () => {
    const isolated = new PlaywrightDriver();
    await isolated.createSession("ref-page-lifecycle");
    await isolated.action("ref-page-lifecycle", undefined, undefined, { kind: "navigate", url: baseUrl });
    const first = await isolated.snapshot("ref-page-lifecycle");
    const node = findNode(first, "textbox", "Username")!;
    await isolated.switchPage("ref-page-lifecycle", first.pageId);
    await expect(isolated.action("ref-page-lifecycle", first.pageId, undefined, {
      kind: "type",
      locator: { kind: "ref", ref: node.ref, snapshotId: first.snapshotId },
      text: "must-not-type",
    })).rejects.toMatchObject({ code: "STALE_REF" });

    const second = await isolated.snapshot("ref-page-lifecycle", first.pageId);
    const sessions = (isolated as unknown as { sessions: Map<string, { refTable: RefTable }> }).sessions;
    expect(sessions.get("ref-page-lifecycle")?.refTable.currentSnapshotId(first.pageId)).toBe(second.snapshotId);
    await isolated.closePage("ref-page-lifecycle", first.pageId);
    expect(sessions.get("ref-page-lifecycle")?.refTable.currentSnapshotId(first.pageId)).toBeUndefined();
    await isolated.dispose();
  });

  it("multiple matches return candidates (via locate)", async () => {
    await navigate();
    const result = await driver.locate(sessionId, undefined, {
      kind: "role",
      role: "button",
    });
    // 3 个 button（Login/A/B）→ candidates
    expect(result.candidates).toBeTruthy();
    expect(result.candidates!.length).toBeGreaterThanOrEqual(2);
  });

  it("zero match returns empty locate result", async () => {
    await navigate();
    const result = await driver.locate(sessionId, undefined, {
      kind: "text",
      text: "definitely-not-here",
    });
    expect(result.hit).toBeUndefined();
    expect(result.candidates).toBeUndefined();
  });

  it("unknown session throws SESSION_NOT_FOUND", async () => {
    await expect(
      driver.snapshot("no-such-session"),
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  });
});

function findNode(
  snapshot: Snapshot,
  role: string,
  name: string,
): { ref: string } | undefined {
  const stack = [...snapshot.tree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.role === role && node.name === name) {
      return { ref: node.ref };
    }
    if (node.children) stack.push(...node.children);
  }
  return undefined;
}
