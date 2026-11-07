import { describe, expect, it } from "vitest";
import { ACTION_KINDS } from "@ui-auto-agent/driver-contract";
import { WebHarnessDriverAdapter, type AotaWebDriver } from "../src/harness-adapter.js";

function fakeDriver(events: unknown[]): AotaWebDriver {
  return {
    createSession: async (id, options) => { events.push(["create", id, options]); },
    closeSession: async (id) => { events.push(["close", id]); },
    action: async (id, pageId, locator, action) => { events.push(["action", id, pageId, locator, action]); return {}; },
    assert: async (id, pageId, assertion) => { events.push(["assert", id, pageId, assertion]); return { passed: true }; },
    screenshot: async () => ({ imageContent: {}, metadata: { width: 1, height: 1 } }),
  };
}

describe("WebHarnessDriverAdapter", () => {
  it("maps Harness target/value actions to the existing AOTA driver", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession({ startUrl: "http://localhost/login" });
    await adapter.executeAction(session, { kind: "type", target: { kind: "label", value: "密码" }, value: "fixture-secret" });

    expect(events).toEqual([
      ["create", "flow-session", { headless: true }],
      ["action", "flow-session", undefined, { kind: "label", label: "密码" }, { kind: "type", locator: { kind: "label", label: "密码" }, text: "fixture-secret" }],
    ]);
  });

  it("maps a text-presence success assertion without exposing Playwright", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();
    await expect(adapter.executeAssertion(session, { kind: "text", expected: "欢迎回来" })).resolves.toMatchObject({ status: "passed" });
    expect(events[1]).toEqual(["assert", "flow-session", undefined, { kind: "visible", locator: { kind: "text", text: "欢迎回来" }, expected: true }]);
  });

  it("maps menuItem targets with exact role policy and menu scope", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();
    await adapter.executeAction(session, {
      kind: "click",
      target: { kind: "menuItem", name: "订单", menu: { kind: "css", selector: "#main-menu" } },
    });
    expect(events[1]).toEqual([
      "action",
      "flow-session",
      undefined,
      { kind: "menuItem", name: "订单", exact: true, menu: { kind: "css", selector: "#main-menu" } },
      { kind: "click", locator: { kind: "menuItem", name: "订单", exact: true, menu: { kind: "css", selector: "#main-menu" } } },
    ]);
  });

  it("maps an explicit Harness URL wait to the AOTA wait action", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();

    await expect(adapter.executeAction(session, {
      kind: "wait",
      condition: { type: "url", url: "https://example.test/home" },
    })).resolves.toMatchObject({ status: "passed" });

    expect(events[1]).toEqual([
      "action",
      "flow-session",
      undefined,
      undefined,
      { kind: "wait", condition: { type: "url", url: "https://example.test/home" } },
    ]);
  });

  it("maps toggle intent with checked state and force", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();
    await adapter.executeAction(session, { kind: "toggle", target: { kind: "css", selector: "input[type=checkbox]" }, checked: true, force: true });
    expect(events[1]).toEqual([
      "action", "flow-session", undefined,
      { kind: "css", selector: "input[type=checkbox]" },
      { kind: "toggle", locator: { kind: "css", selector: "input[type=checkbox]" }, checked: true, force: true },
    ]);
  });

  it("maps viewport scroll to the non-clicking coordinate sentinel", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();

    await expect(adapter.executeAction(session, { kind: "scroll", dx: 12, dy: 240 })).resolves.toMatchObject({ status: "passed" });
    expect(events[1]).toEqual([
      "action",
      "flow-session",
      undefined,
      { kind: "coord", x: 0, y: 0 },
      { kind: "scroll", target: { kind: "coord", x: 0, y: 0 }, dx: 12, dy: 240 },
    ]);
  });

  it("maps Playwright timeout failures to TIMEOUT", async () => {
    const events: unknown[] = [];
    const driver = fakeDriver(events);
    driver.action = async () => { throw Object.assign(new Error("locator.waitFor: Timeout 1000ms exceeded."), { name: "TimeoutError" }); };
    const adapter = new WebHarnessDriverAdapter(driver, { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();

    await expect(adapter.executeAction(session, { kind: "click", target: { kind: "role", role: "button", name: "Submit" } }))
      .resolves.toMatchObject({ status: "failed", error: { code: "TIMEOUT" } });
  });

  it("maps missing Playwright locators to NOT_FOUND", async () => {
    const events: unknown[] = [];
    const driver = fakeDriver(events);
    driver.action = async () => { throw new Error("locator.click: no element matches selector"); };
    const adapter = new WebHarnessDriverAdapter(driver, { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();

    await expect(adapter.executeAction(session, { kind: "click", target: { kind: "role", role: "button", name: "Missing" } }))
      .resolves.toMatchObject({ status: "failed", error: { code: "NOT_FOUND" } });
  });

  it("keeps frame diagnostics on unavailable frame failures", async () => {
    const events: unknown[] = [];
    const driver = fakeDriver(events);
    driver.action = async () => {
      throw Object.assign(new Error("frame content unavailable"), {
        code: "FRAME_CONTENT_UNAVAILABLE",
        diagnostic: { target: { selector: "iframe#app" }, frameUrl: "about:blank" },
      });
    };
    const adapter = new WebHarnessDriverAdapter(driver, { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();
    await expect(adapter.executeAction(session, { kind: "click", context: { frame: { selector: "iframe#app" } }, target: { kind: "css", selector: "#submit" } }))
      .resolves.toMatchObject({ status: "failed", error: { code: "FRAME_CONTENT_UNAVAILABLE" }, evidence: [{ kind: "frame-diagnostic" }] });
  });

  it("reports an unsupported locator kind as UNSUPPORTED_CAPABILITY with the supported set", async () => {
    // 回归：`kind: link` 此前被归类为 INTERNAL_ERROR，误导为驱动内部故障。
    const adapter = new WebHarnessDriverAdapter(fakeDriver([]), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();
    const result = await adapter.executeAction(session, { kind: "click", target: { kind: "link", value: "订单列表-v4" } });
    expect(result).toMatchObject({ status: "failed", error: { code: "UNSUPPORTED_CAPABILITY" } });
    expect(result.error?.message).toContain("unsupported Harness locator 'link'");
    expect(result.error?.message).toContain("role");
  });

  it("normalizes the press alias to the canonical press_key action", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();

    await adapter.executeAction(session, { kind: "press", key: "Enter" });
    await adapter.executeAction(session, { kind: "press_key", key: "Enter" });

    expect(events.slice(1)).toEqual([
      ["action", "flow-session", undefined, undefined, { kind: "press_key", key: "Enter" }],
      ["action", "flow-session", undefined, undefined, { kind: "press_key", key: "Enter" }],
    ]);
  });

  it("maps navigation_history direction to the canonical action", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();

    await adapter.executeAction(session, { kind: "navigation_history", direction: "back" });

    expect(events[1]).toEqual([
      "action", "flow-session", undefined, undefined,
      { kind: "navigation_history", direction: "back" },
    ]);
  });

  it("declares all ACTION_KINDS in adapter capabilities", async () => {
    const adapter = new WebHarnessDriverAdapter(fakeDriver([]), { sessionIdFactory: () => "flow-session" });
    expect(adapter.capabilities.actions).toEqual([...ACTION_KINDS]);
    expect(adapter.capabilities.actions).toHaveLength(ACTION_KINDS.length);
  });

  it("passes the url match mode through to the driver assertion", async () => {
    const events: unknown[] = [];
    const adapter = new WebHarnessDriverAdapter(fakeDriver(events), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();

    await expect(adapter.executeAssertion(session, { kind: "url", expected: "**/super/**", match: "glob" })).resolves.toMatchObject({ status: "passed" });
    expect(events[1]).toEqual(["assert", "flow-session", undefined, { kind: "url", expected: "**/super/**", match: "glob" }]);

    await adapter.executeAssertion(session, { kind: "url", expected: "https://app.test/super" });
    expect(events[2]).toEqual(["assert", "flow-session", undefined, { kind: "url", expected: "https://app.test/super" }]);
  });

  it("rejects an unknown url match mode", async () => {
    const adapter = new WebHarnessDriverAdapter(fakeDriver([]), { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();
    await expect(adapter.executeAssertion(session, { kind: "url", expected: "x", match: "regex" }))
      .resolves.toMatchObject({ status: "failed", error: { code: "UNSUPPORTED_CAPABILITY" } });
  });

  it("keeps expected and actual in a failed assertion message", async () => {
    // 回归：Case 路径此前只有 "assertion did not pass"，看不到实际 URL。
    const events: unknown[] = [];
    const driver = fakeDriver(events);
    driver.assert = async () => ({ passed: false, actual: "https://app.test/super?page_id=42" });
    const adapter = new WebHarnessDriverAdapter(driver, { sessionIdFactory: () => "flow-session" });
    const session = await adapter.createSession();

    const result = await adapter.executeAssertion(session, { kind: "url", expected: "https://app.test/super" });
    expect(result).toMatchObject({ status: "failed", error: { code: "ASSERTION_FAILED" } });
    expect(result.error?.message).toContain("expected: https://app.test/super");
    expect(result.error?.message).toContain("actual: https://app.test/super?page_id=42");
    expect(result.error?.message).toContain("match: exact");
  });

});
