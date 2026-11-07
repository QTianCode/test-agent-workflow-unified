import { describe, expect, it } from "vitest";
import {
  normalizeRecording,
  parseScript,
  type RawRecording,
} from "../src/index.js";

const inputTarget = {
  tag: "input",
  type: "text",
  label: "Email",
  ariaLabel: "Email",
};

describe("raw recording normalization", () => {
  it("coalesces input events and orders stable locator candidates", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-1",
      name: "login",
      startUrl: "http://localhost/login",
      events: [
        { seq: 1, type: "input", pageId: "page-1", target: inputTarget, value: "a" },
        { seq: 2, type: "input", pageId: "page-1", target: inputTarget, value: "a@" },
        { seq: 3, type: "change", pageId: "page-1", target: inputTarget, value: "a@example.com" },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps).toHaveLength(1);
    expect(result.script.steps[0]?.action).toMatchObject({
      kind: "type",
      value: { kind: "literal", value: "a@example.com" },
    });
    expect(result.script.steps[0]?.action).toMatchObject({
      target: {
        candidates: [
          { kind: "label", label: "Email" },
          { kind: "role", role: "textbox", name: "Email" },
        ],
      },
    });
  });

  it("turns a password event into a required secret input", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-2",
      name: "login",
      startUrl: "http://localhost/login",
      events: [
        {
          seq: 1,
          type: "change",
          pageId: "page-1",
          target: { tag: "input", type: "password", label: "Password" },
          value: { redacted: true },
        },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.inputs).toEqual([
      { name: "password_1", secret: true, required: true },
    ]);
    expect(result.script.steps[0]?.action).toMatchObject({
      kind: "type",
      secret: true,
      value: { kind: "input", name: "password_1", secret: true },
    });
  });

  it("converts click and navigation events into ordered script steps", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-3",
      name: "submit",
      startUrl: "http://localhost/form",
      events: [
        { seq: 1, type: "click", pageId: "page-1", target: { tag: "button", role: "button", text: "Submit" } },
        { seq: 2, type: "navigate", pageId: "page-1", url: "http://localhost/done" },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps.map((step) => step.action.kind)).toEqual(["click", "navigate"]);
    expect(result.script.steps[1]?.action).toEqual({
      kind: "navigate",
      url: "http://localhost/done",
      waitUntil: "domcontentloaded",
    });
  });

  it("coalesces mixed legacy and context events while isolating pages", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-mixed-context",
      name: "mixed context inputs",
      startUrl: "http://localhost/form",
      events: [
        {
          seq: 1,
          type: "input",
          context: { pageId: "page-1" },
          target: inputTarget,
          value: "a",
        },
        {
          seq: 2,
          type: "input",
          pageId: "page-1",
          target: inputTarget,
          value: "ab",
        },
        {
          seq: 3,
          type: "input",
          context: { pageId: "page-2" },
          target: inputTarget,
          value: "x",
        },
        {
          seq: 4,
          type: "change",
          pageId: "page-2",
          target: inputTarget,
          value: "xy",
        },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps).toHaveLength(2);
    expect(result.script.steps.map((step) => step.action)).toMatchObject([
      { kind: "type", value: { kind: "literal", value: "ab" } },
      { kind: "type", value: { kind: "literal", value: "xy" } },
    ]);
  });

  it("normalizes keyboard, viewport scrolling, pages, and frame context", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-complex",
      name: "complex contexts",
      startUrl: "http://localhost/recording-contexts.html",
      events: [
        { seq: 1, type: "key", context: { pageId: "page-1" }, key: "Control", event: "down" },
        { seq: 2, type: "key", context: { pageId: "page-1" }, key: "a", event: "press" },
        { seq: 3, type: "key", context: { pageId: "page-1" }, key: "Control", event: "up" },
        { seq: 4, type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: 100 },
        { seq: 5, type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: 120 },
        {
          seq: 6,
          type: "page-open",
          context: { pageId: "page-2" },
          page: {
            urlPattern: "/popup-login-form.html",
            title: "Popup Login",
            opener: { urlPattern: "/recording-contexts.html" },
          },
        },
        {
          seq: 7,
          type: "click",
          context: {
            pageId: "page-1",
            frame: {
              url: "/iframe-child.html",
              element: { tag: "iframe", title: "embedded" },
            },
          },
          target: { tag: "button", text: "Frame action" },
        },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps).toMatchObject([
      {
        action: {
          kind: "key_sequence",
          keys: [
            { key: "Control", event: "down" },
            { key: "a", event: "press" },
            { key: "Control", event: "up" },
          ],
        },
      },
      { action: { kind: "scroll", dx: 0, dy: 220 } },
      {
        action: {
          kind: "wait_page",
          target: { title: "Popup Login" },
        },
      },
      {
        context: {
          frame: {
            urlPattern: "/iframe-child.html",
            element: {
              candidates: [{ kind: "css", selector: "iframe[title=\"embedded\"]" }],
            },
          },
        },
        action: {
          kind: "click",
          target: {
            candidates: [
              { kind: "role", role: "button", name: "Frame action" },
              { kind: "text", text: "Frame action", exact: true },
            ],
          },
        },
      },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("normalizes page switching, closing, and contextual navigation", () => {
    const page = { urlPattern: "/popup-login-form.html", title: "Popup Login" };
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-page-lifecycle",
      name: "page lifecycle",
      startUrl: "http://localhost/recording-contexts.html",
      events: [
        { seq: 1, type: "page-switch", context: { pageId: "page-2" }, page },
        { seq: 2, type: "navigate", context: { pageId: "page-2" }, url: "http://localhost/account", title: "Account" },
        { seq: 3, type: "page-close", context: { pageId: "page-2" }, page },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps.map((step) => step.action)).toEqual([
      { kind: "switch_page", target: page },
      { kind: "navigate", url: "http://localhost/account", waitUntil: "domcontentloaded" },
      { kind: "close_page", target: page },
    ]);
  });

  it("keeps viewport actions bound to the active semantic page after a popup opens", () => {
    const main = { urlPattern: "http://localhost/recording-contexts", title: "Recording Contexts" };
    const popup = { urlPattern: "/popup-login-form.html", title: "Popup Login", opener: main };
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-popup-context",
      name: "popup context",
      startUrl: "http://localhost/recording-contexts",
      events: [
        { seq: 1, type: "navigate", context: { pageId: "page-1" }, url: "http://localhost/recording-contexts", title: "Recording Contexts" },
        { seq: 2, type: "page-open", context: { pageId: "page-2" }, page: popup },
        { seq: 3, type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: 120 },
      ],
    };

    const result = normalizeRecording(recording);
    expect(result.script.steps.at(-1)).toMatchObject({
      context: { page: main },
      action: { kind: "scroll", dx: 0, dy: 120 },
    });
  });

  it("binds actions recorded before the first page lifecycle event to the start page", () => {
    const main = { urlPattern: "http://localhost/recording-contexts", title: "Recording Contexts" };
    const popup = { urlPattern: "/popup-login-form.html", title: "Popup Login", opener: main };
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-initial-page-context",
      name: "initial page context",
      startUrl: "http://localhost/recording-contexts",
      events: [
        { seq: 1, type: "key", context: { pageId: "page-1" }, key: "Control", event: "down" },
        { seq: 2, type: "key", context: { pageId: "page-1" }, key: "a", event: "press" },
        { seq: 3, type: "key", context: { pageId: "page-1" }, key: "Control", event: "up" },
        { seq: 4, type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: 500 },
        { seq: 5, type: "click", context: { pageId: "page-1" }, target: { tag: "button", role: "button", text: "Open popup" } },
        { seq: 6, type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: -500 },
        { seq: 7, type: "page-open", context: { pageId: "page-2" }, page: popup },
        { seq: 8, type: "page-close", context: { pageId: "page-2" }, page: popup },
        { seq: 9, type: "page-switch", context: { pageId: "page-1" }, page: main },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps.slice(0, 4).map((step) => step.context?.page?.urlPattern)).toEqual([
      recording.startUrl,
      recording.startUrl,
      recording.startUrl,
      recording.startUrl,
    ]);
    expect(result.script.steps.slice(0, 4).every((step) => step.context?.page !== undefined)).toBe(true);
    expect(result.script.steps.slice(0, 4).every((step) => step.context?.page?.urlPattern === recording.startUrl)).toBe(true);
  });

  it("flushes independent buffers in global sequence order across context and target changes", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-buffer-order",
      name: "buffer order",
      startUrl: "http://localhost/form",
      events: [
        { seq: 1, type: "input", context: { pageId: "page-1" }, target: inputTarget, value: "first" },
        { seq: 2, type: "key", context: { pageId: "page-1" }, key: "Tab", event: "press" },
        { seq: 3, type: "scroll", context: { pageId: "page-1" }, target: { tag: "div", id: "one" }, dx: 0, dy: 10 },
        { seq: 4, type: "scroll", context: { pageId: "page-1" }, target: { tag: "div", id: "two" }, dx: 0, dy: 20 },
        { seq: 5, type: "click", context: { pageId: "page-1" }, target: { tag: "button", text: "Done" } },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps.map((step) => step.action)).toMatchObject([
      { kind: "type", value: { kind: "literal", value: "first" } },
      { kind: "key_sequence", keys: [{ key: "Tab", event: "press" }] },
      { kind: "scroll", dy: 10, target: { candidates: [{ kind: "css", selector: "#one" }] } },
      { kind: "scroll", dy: 20, target: { candidates: [{ kind: "css", selector: "#two" }] } },
      { kind: "click" },
    ]);
  });

  it("does not coalesce scroll events when an active axis reverses", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-scroll-direction",
      name: "scroll direction",
      startUrl: "http://localhost/list",
      events: [
        { seq: 1, type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: 200 },
        { seq: 2, type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: -200 },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps.map((step) => step.action)).toEqual([
      { kind: "scroll", dx: 0, dy: 200 },
      { kind: "scroll", dx: 0, dy: -200 },
    ]);
  });

  it("does not coalesce scroll events outside the short time window", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-scroll-window",
      name: "scroll window",
      startUrl: "http://localhost/list",
      events: [
        { seq: 1, timestamp: "2026-08-20T07:00:00.000Z", type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: 100 },
        { seq: 2, timestamp: "2026-08-20T07:00:00.501Z", type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: 120 },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps.map((step) => step.action)).toEqual([
      { kind: "scroll", dx: 0, dy: 100 },
      { kind: "scroll", dx: 0, dy: 120 },
    ]);
  });

  it("rejects actions with explicitly unstable frame and scroll targets", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-unstable-targets",
      name: "unstable targets",
      startUrl: "http://localhost/form",
      events: [
        {
          seq: 1,
          type: "click",
          context: { pageId: "page-1", frame: { element: { tag: "iframe" } } },
          target: { tag: "button", text: "Stable action" },
        },
        {
          seq: 2,
          type: "scroll",
          context: { pageId: "page-1" },
          target: { tag: "div" },
          dx: 0,
          dy: 100,
        },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps).toEqual([]);
    expect(result.warnings).toEqual([
      "event seq 1 click omitted: frame context has no stable signal",
      "event seq 2 scroll omitted: target has no stable locator candidate",
    ]);
    expect(parseScript(result.script)).toEqual(result.script);
  });

  it("rejects buffered events with unstable frame context without polluting later events", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-unstable-buffered-context",
      name: "unstable buffered context",
      startUrl: "http://localhost/form",
      events: [
        {
          seq: 1,
          type: "input",
          context: { pageId: "page-1", frame: { element: { tag: "iframe" } } },
          target: inputTarget,
          value: "unsafe",
        },
        {
          seq: 2,
          type: "key",
          context: { pageId: "page-1", frame: { element: { tag: "iframe" } } },
          key: "Enter",
          event: "press",
        },
        {
          seq: 3,
          type: "scroll",
          context: { pageId: "page-1", frame: { element: { tag: "iframe" } } },
          dx: 0,
          dy: 100,
        },
        {
          seq: 4,
          type: "click",
          context: { pageId: "page-1" },
          target: { tag: "button", text: "Safe main action" },
        },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps.map((step) => step.action.kind)).toEqual(["click"]);
    expect(result.warnings).toEqual([
      "event seq 1 input omitted: frame context has no stable signal",
      "event seq 2 key omitted: frame context has no stable signal",
      "event seq 3 scroll omitted: frame context has no stable signal",
    ]);
  });

  it("keeps normal main-page clicks and viewport scrolls", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-main-viewport",
      name: "main page viewport",
      startUrl: "http://localhost/form",
      events: [
        { seq: 1, type: "click", context: { pageId: "page-1" }, target: { tag: "button", text: "Main action" } },
        { seq: 2, type: "scroll", context: { pageId: "page-1" }, dx: 0, dy: 100 },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps.map((step) => step.action.kind)).toEqual(["click", "scroll"]);
    expect(result.warnings).toEqual([]);
  });

  it("sanitizes frame URLs before identity matching or persistence", () => {
    const firstSecret = "frame-password-one";
    const secondSecret = "frame-password-two";
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-frame-url-sanitize",
      name: "frame URL sanitize",
      startUrl: "http://localhost/form",
      events: [
        {
          seq: 1,
          type: "scroll",
          context: {
            pageId: "page-1",
            frame: { url: `https://user:${firstSecret}@a.example/iframe-child.html?token=${firstSecret}#secret` },
          },
          dx: 0,
          dy: 100,
        },
        {
          seq: 2,
          type: "scroll",
          context: {
            pageId: "page-1",
            frame: { url: `https://other:${secondSecret}@a.example/iframe-child.html?signature=${secondSecret}#private` },
          },
          dx: 0,
          dy: 120,
        },
      ],
    };

    const result = normalizeRecording(recording);
    const serialized = JSON.stringify(result);

    expect(result.script.steps).toMatchObject([
      {
        context: { frame: { urlPattern: "https://a.example/iframe-child.html" } },
        action: { kind: "scroll", dx: 0, dy: 220 },
      },
    ]);
    expect(result.script.steps).toHaveLength(1);
    expect(serialized).not.toContain(firstSecret);
    expect(serialized).not.toContain(secondSecret);
    expect(serialized).not.toContain("user:");
    expect(parseScript(result.script)).toEqual(result.script);
  });

  it("does not coalesce absolute frame URLs across origins", () => {
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-frame-origin",
      name: "frame origins",
      startUrl: "http://localhost/form",
      events: [
        {
          seq: 1,
          type: "scroll",
          context: { pageId: "page-1", frame: { url: "https://a.example/embed?token=first" } },
          dx: 0,
          dy: 100,
        },
        {
          seq: 2,
          type: "scroll",
          context: { pageId: "page-1", frame: { url: "https://b.example/embed?token=second" } },
          dx: 0,
          dy: 120,
        },
      ],
    };

    const result = normalizeRecording(recording);

    expect(result.script.steps).toMatchObject([
      { context: { frame: { urlPattern: "https://a.example/embed" } }, action: { kind: "scroll", dy: 100 } },
      { context: { frame: { urlPattern: "https://b.example/embed" } }, action: { kind: "scroll", dy: 120 } },
    ]);
  });

  it("rejects unsafe absolute and non-http frame URL schemes without leaking credentials", () => {
    const secret = "unsafe-frame-password";
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-frame-scheme",
      name: "unsafe frame schemes",
      startUrl: "http://localhost/form",
      events: [
        {
          seq: 1,
          type: "scroll",
          context: { pageId: "page-1", frame: { url: `https://user:${secret}@ bad.example/embed?token=${secret}` } },
          dx: 0,
          dy: 100,
        },
        {
          seq: 2,
          type: "scroll",
          context: { pageId: "page-1", frame: { url: `ftp://user:${secret}@example.test/embed?token=${secret}` } },
          dx: 0,
          dy: 120,
        },
      ],
    };

    const result = normalizeRecording(recording);
    const serialized = JSON.stringify(result);

    expect(result.script.steps).toEqual([]);
    expect(result.warnings).toEqual([
      "event seq 1 scroll omitted: frame context has no stable signal",
      "event seq 2 scroll omitted: frame context has no stable signal",
    ]);
    expect(serialized).not.toContain(secret);
  });

  it("rejects partial frame identities when any explicit signal is unstable", () => {
    const secret = "partial-frame-password";
    const stableFrameElement = { tag: "iframe", title: "embedded" };
    const target = { tag: "button", text: "Frame action" };
    const recording: RawRecording = {
      schemaVersion: "m2.raw.v1",
      id: "raw-partial-frame",
      name: "partial frame identities",
      startUrl: "http://localhost/form",
      events: [
        {
          seq: 1,
          type: "click",
          context: {
            pageId: "page-1",
            frame: { url: "https://a.example/embed", element: { tag: "iframe" } },
          },
          target,
        },
        {
          seq: 2,
          type: "click",
          context: {
            pageId: "page-1",
            frame: { name: "checkout", element: stableFrameElement, url: `https://user:${secret}@ bad.example/embed` },
          },
          target,
        },
        {
          seq: 3,
          type: "click",
          context: {
            pageId: "page-1",
            frame: { name: "checkout", element: stableFrameElement, url: `ftp://user:${secret}@example.test/embed` },
          },
          target,
        },
        {
          seq: 4,
          type: "click",
          context: { pageId: "page-1", frame: { name: "   ", url: "https://a.example/embed" } },
          target,
        },
        {
          seq: 5,
          type: "click",
          context: { pageId: "page-1", frame: { name: "checkout", url: "   " } },
          target,
        },
        {
          seq: 6,
          type: "click",
          context: { pageId: "page-1", frame: {} },
          target,
        },
      ],
    };

    const result = normalizeRecording(recording);
    const serialized = JSON.stringify(result);

    expect(result.script.steps).toEqual([]);
    expect(result.warnings).toEqual([
      "event seq 1 click omitted: frame context has no stable signal",
      "event seq 2 click omitted: frame context has no stable signal",
      "event seq 3 click omitted: frame context has no stable signal",
      "event seq 4 click omitted: frame context has no stable signal",
      "event seq 5 click omitted: frame context has no stable signal",
      "event seq 6 click omitted: frame context has no stable signal",
    ]);
    expect(serialized).not.toContain(secret);
  });
});
