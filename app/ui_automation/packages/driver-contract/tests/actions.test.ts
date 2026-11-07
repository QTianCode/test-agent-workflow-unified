import { describe, expect, it } from "vitest";
import { ACTION_KINDS } from "../src/actions.js";
import type { ActionReq } from "../src/actions.js";
import { EXTENDED_ACTION_CAPABILITIES } from "../src/capabilities.js";

describe("intent actions", () => {
  it("supports a checked-state toggle intent", () => {
    const action: ActionReq = { kind: "toggle", locator: { kind: "css", selector: "input[type=checkbox]" }, checked: true, force: true };
    expect(action.kind).toBe("toggle");
    expect(action.checked).toBe(true);
  });
});

describe("ACTION_KINDS 单一事实源", () => {
  // 核心 8 动作（对应 CORE_CAPABILITIES 中的动作部分）
  const CORE_ACTION_KINDS = [
    "navigate", "click", "type", "select", "scroll", "hover", "press_key", "wait",
  ];

  it("is the union of core 8 + extended 7, without drift", () => {
    expect(ACTION_KINDS).toHaveLength(15);
    expect(ACTION_KINDS).not.toContain("press");
    const combined = [...new Set([...CORE_ACTION_KINDS, ...EXTENDED_ACTION_CAPABILITIES])];
    expect([...combined].sort()).toEqual([...ACTION_KINDS].sort());
  });
});
