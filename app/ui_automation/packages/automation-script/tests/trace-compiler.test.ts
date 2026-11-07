import { describe, expect, it } from "vitest";
import { compileTrace, type AgentTraceStep } from "../src/index.js";

describe("agent trace compiler", () => {
  it("compiles action requests into a replayable script", () => {
    const trace: AgentTraceStep[] = [
      {
        ref: "step-1",
        sessionId: "session-1",
        tool: "navigate",
        ok: true,
        durationMs: 1,
        request: { kind: "navigate", url: "http://localhost/form", waitUntil: "domcontentloaded" },
      },
      {
        ref: "step-2",
        sessionId: "session-1",
        tool: "click",
        ok: true,
        durationMs: 1,
        request: { kind: "click", locator: { kind: "role", role: "button", name: "Submit" } },
      },
      {
        ref: "step-3",
        sessionId: "session-1",
        tool: "type",
        ok: true,
        durationMs: 1,
        request: { kind: "type", locator: { kind: "label", label: "Email" }, text: "a@example.com" },
      },
    ];

    const result = compileTrace(trace, "agent flow", "http://localhost/form");

    expect(result.script.source).toBe("agent-trace");
    expect(result.script.steps.map((step) => step.action.kind)).toEqual(["navigate", "click", "type"]);
    expect(result.script.steps[2]?.action).toMatchObject({
      kind: "type",
      value: { kind: "literal", value: "a@example.com" },
    });
  });

  it("does not persist a ref locator and reports a warning", () => {
    const result = compileTrace([
      {
        ref: "step-1",
        sessionId: "session-1",
        tool: "click",
        ok: true,
        durationMs: 1,
        request: { kind: "click", locator: { kind: "ref", ref: "button-1", snapshotId: "snap-1" } },
      },
    ], "ref flow", "http://localhost/form");

    expect(result.script.steps).toHaveLength(0);
    expect(result.warnings[0]).toMatch(/ref|stable locator/i);
  });

  it("compiles keyboard, viewport scroll, and frame locators without transient state", () => {
    const trace: AgentTraceStep[] = [
      {
        ref: "step-1",
        sessionId: "session-complex",
        tool: "key_sequence",
        ok: true,
        durationMs: 1,
        request: {
          kind: "key_sequence",
          keys: [
            { key: "Control", event: "down" },
            { key: "a", event: "press" },
            { key: "Control", event: "up" },
          ],
        },
      },
      {
        ref: "step-2",
        sessionId: "session-complex",
        tool: "scroll",
        ok: true,
        durationMs: 1,
        request: { kind: "scroll", target: { kind: "coord", x: 12, y: 34 }, dx: 0, dy: 220 },
      },
      {
        ref: "step-3",
        sessionId: "session-complex",
        tool: "click",
        ok: true,
        durationMs: 1,
        request: {
          kind: "click",
          locator: {
            kind: "frame",
            selector: "iframe[title=\"embedded\"]",
            locator: { kind: "role", role: "button", name: "Frame action" },
          },
        },
      },
    ];

    const result = compileTrace(trace, "complex agent flow", "http://localhost/recording-contexts.html");

    expect(result.warnings).toEqual([]);
    expect(result.script.steps).toEqual([
      {
        id: "step-1",
        action: {
          kind: "key_sequence",
          keys: [
            { key: "Control", event: "down" },
            { key: "a", event: "press" },
            { key: "Control", event: "up" },
          ],
        },
      },
      { id: "step-2", action: { kind: "scroll", dx: 0, dy: 220 } },
      {
        id: "step-3",
        context: {
          frame: {
            element: {
              candidates: [{ kind: "css", selector: "iframe[title=\"embedded\"]" }],
            },
          },
        },
        action: {
          kind: "click",
          target: {
            candidates: [{ kind: "role", role: "button", name: "Frame action" }],
          },
        },
      },
    ]);
    expect(JSON.stringify(result.script)).not.toMatch(/snapshotId|"kind":"ref"|"kind":"coord"|"x":12|"y":34/);
  });

  it("compiles the extended driver actions hover/toggle/scroll_until_visible/upload/download/drag/navigation_history", () => {
    const trace: AgentTraceStep[] = [
      {
        ref: "step-hover",
        sessionId: "session-ext",
        tool: "hover",
        ok: true,
        durationMs: 1,
        request: { kind: "hover", locator: { kind: "css", selector: "#save-btn" } },
      },
      {
        ref: "step-toggle",
        sessionId: "session-ext",
        tool: "toggle",
        ok: true,
        durationMs: 1,
        request: { kind: "toggle", locator: { kind: "role", role: "checkbox", name: "Accept" }, checked: true, force: true },
      },
      {
        ref: "step-scroll-until",
        sessionId: "session-ext",
        tool: "scroll_until_visible",
        ok: true,
        durationMs: 1,
        request: { kind: "scroll_until_visible", locator: { kind: "role", role: "button", name: "Load more" }, maxScrolls: 5, stepY: 300 },
      },
      {
        ref: "step-upload",
        sessionId: "session-ext",
        tool: "upload",
        ok: true,
        durationMs: 1,
        request: { kind: "upload", locator: { kind: "css", selector: "input[type=\"file\"]" }, filePath: "C:/reports/q3.xlsx" },
      },
      {
        ref: "step-download",
        sessionId: "session-ext",
        tool: "download",
        ok: true,
        durationMs: 1,
        request: { kind: "download", locator: { kind: "role", role: "link", name: "export.csv" }, suggestedName: "export.csv" },
      },
      {
        ref: "step-drag",
        sessionId: "session-ext",
        tool: "drag",
        ok: true,
        durationMs: 1,
        request: {
          kind: "drag",
          source: { kind: "css", selector: "#source-item" },
          target: { kind: "css", selector: "#drop-zone" },
        },
      },
      {
        ref: "step-nav-history",
        sessionId: "session-ext",
        tool: "navigation_history",
        ok: true,
        durationMs: 1,
        request: { kind: "navigation_history", direction: "back" },
      },
    ];

    const result = compileTrace(trace, "extended flow", "http://localhost/form");

    expect(result.warnings).toEqual([]);
    expect(result.script.steps).toEqual([
      {
        id: "step-hover",
        action: { kind: "hover", target: { candidates: [{ kind: "css", selector: "#save-btn" }] } },
      },
      {
        id: "step-toggle",
        action: {
          kind: "toggle",
          target: { candidates: [{ kind: "role", role: "checkbox", name: "Accept" }] },
          checked: true,
          force: true,
        },
      },
      {
        id: "step-scroll-until",
        action: {
          kind: "scroll_until_visible",
          target: { candidates: [{ kind: "role", role: "button", name: "Load more" }] },
          maxScrolls: 5,
          stepY: 300,
        },
      },
      {
        id: "step-upload",
        action: {
          kind: "upload",
          target: { candidates: [{ kind: "css", selector: "input[type=\"file\"]" }] },
          filePath: "C:/reports/q3.xlsx",
        },
      },
      {
        id: "step-download",
        action: {
          kind: "download",
          target: { candidates: [{ kind: "role", role: "link", name: "export.csv" }] },
          suggestedName: "export.csv",
        },
      },
      {
        id: "step-drag",
        action: {
          kind: "drag",
          source: { candidates: [{ kind: "css", selector: "#source-item" }] },
          target: { candidates: [{ kind: "css", selector: "#drop-zone" }] },
        },
      },
      {
        id: "step-nav-history",
        action: { kind: "navigation_history", direction: "back" },
      },
    ]);
  });

  it("preserves menu item role fallback, exactness, and menu scope for replay", () => {
    const result = compileTrace([
      {
        ref: "menu-step",
        sessionId: "session-menu",
        tool: "click",
        ok: true,
        durationMs: 1,
        request: {
          kind: "click",
          locator: {
            kind: "menuItem",
            name: "订单",
            exact: true,
            menu: { kind: "css", selector: "#main-menu" },
          },
        },
      },
    ], "menu flow", "http://localhost/orders");

    expect(result.warnings).toEqual([]);
    expect(result.script.steps[0]?.action).toMatchObject({
      kind: "click",
      target: {
        candidates: [{
          kind: "menuItem",
          name: "订单",
          exact: true,
          menu: { kind: "css", selector: "#main-menu" },
        }],
      },
    });
  });
});
