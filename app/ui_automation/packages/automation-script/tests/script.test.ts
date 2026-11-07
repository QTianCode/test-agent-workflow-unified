import { describe, expect, it } from "vitest";
import {
  parseScript,
  serializeScript,
  type AutomationScript,
} from "../src/index.js";

const stableClick = {
  kind: "click" as const,
  target: {
    candidates: [
      { kind: "testId" as const, id: "submit" },
      { kind: "role" as const, role: "button", name: "Submit" },
    ],
  },
};

describe("automation script schema", () => {
  it("round-trips an m2.v1 script without snapshot refs", () => {
    const script: AutomationScript = {
      schemaVersion: "m2.v1",
      id: "script-1",
      name: "submit form",
      source: "manual-recording",
      startUrl: "http://localhost/form",
      inputs: [],
      steps: [{ id: "step-1", action: stableClick }],
      metadata: { warnings: [] },
    };

    const parsed = parseScript(JSON.parse(serializeScript(script)));

    expect(parsed).toEqual(script);
    expect(parsed.steps[0]?.action.kind).toBe("click");
  });

  it("rejects a ref locator because snapshot refs are not replay-stable", () => {
    const script = {
      schemaVersion: "m2.v1",
      id: "script-1",
      name: "invalid",
      source: "manual-recording",
      startUrl: "http://localhost/form",
      inputs: [],
      steps: [
        {
          id: "step-1",
          action: {
            kind: "click",
            target: { candidates: [{ kind: "ref", ref: "button", snapshotId: "snap-1" }] },
          },
        },
      ],
      metadata: { warnings: [] },
    };

    expect(() => parseScript(script)).toThrow(/ref|snapshot/i);
  });

  it("requires secret inputs to use a variable reference", () => {
    const script = {
      schemaVersion: "m2.v1",
      id: "script-1",
      name: "secret input",
      source: "manual-recording",
      startUrl: "http://localhost/login",
      inputs: [],
      steps: [
        {
          id: "step-1",
          action: {
            kind: "type",
            target: { candidates: [{ kind: "label", label: "Password" }] },
            value: { kind: "literal", value: "secret" },
            secret: true,
          },
        },
      ],
      metadata: { warnings: [] },
    };

    expect(() => parseScript(script)).toThrow(/secret|input/i);
  });

  it("rejects unknown schema versions", () => {
    expect(() => parseScript({ schemaVersion: "m3.v1" })).toThrow(/schema/i);
  });

  it("parses semantic page actions and a frame-scoped click", () => {
    const popupTarget = {
      urlPattern: "/popup-login-form.html",
      title: "Popup Login",
    };
    const script = {
      schemaVersion: "m2.v1",
      id: "script-pages-and-frames",
      name: "popup frame flow",
      source: "manual-recording",
      startUrl: "http://localhost:3011/start",
      inputs: [],
      steps: [
        {
          id: "wait-popup",
          action: { kind: "wait_page", target: popupTarget },
        },
        {
          id: "switch-popup",
          action: { kind: "switch_page", target: popupTarget },
        },
        {
          id: "click-frame-action",
          context: {
            page: popupTarget,
            frame: {
              urlPattern: "/iframe-child.html",
              element: {
                candidates: [
                  { kind: "css", selector: "iframe[title=embedded]" },
                ],
              },
            },
          },
          action: {
            kind: "click",
            target: {
              candidates: [
                { kind: "role", role: "button", name: "Frame action" },
              ],
            },
          },
        },
      ],
      metadata: { warnings: [] },
    };

    const parsed = parseScript(script);

    expect(parsed.steps).toHaveLength(3);
    expect(parsed.steps[2]?.context?.frame?.urlPattern).toBe(
      "/iframe-child.html",
    );
  });

  it("requires page and frame contexts to contain stable signals", () => {
    const baseScript = {
      schemaVersion: "m2.v1",
      id: "script-invalid-context",
      name: "invalid context",
      source: "manual-recording",
      startUrl: "http://localhost:3011/start",
      inputs: [],
      metadata: { warnings: [] },
    };

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [
          {
            id: "wait-page",
            action: { kind: "wait_page", target: {} },
          },
        ],
      }),
    ).toThrow(/page|stable|signal/i);

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [
          {
            id: "empty-frame",
            context: { frame: {} },
            action: stableClick,
          },
        ],
      }),
    ).toThrow(/frame|candidate|signal/i);
  });

  it("parses close-page and mixed key-sequence actions", () => {
    const script = {
      schemaVersion: "m2.v1",
      id: "script-close-and-keys",
      name: "close popup with keyboard",
      source: "manual-recording",
      startUrl: "http://localhost:3011/start",
      inputs: [],
      steps: [
        {
          id: "press-shortcut",
          action: {
            kind: "key_sequence",
            keys: [
              "Control",
              { key: "A", event: "press" },
            ],
          },
        },
        {
          id: "close-popup",
          action: {
            kind: "close_page",
            target: { title: "Popup Login" },
          },
        },
      ],
      metadata: { warnings: [] },
    };

    expect(parseScript(script).steps).toHaveLength(2);
  });

  it("rejects a bare string key-sequence value", () => {
    const script = {
      schemaVersion: "m2.v1",
      id: "script-invalid-keys",
      name: "invalid keys",
      source: "manual-recording",
      startUrl: "http://localhost:3011/start",
      inputs: [],
      steps: [
        {
          id: "press-shortcut",
          action: { kind: "key_sequence", keys: "Control+W" },
        },
      ],
      metadata: { warnings: [] },
    };

    expect(() => parseScript(script)).toThrow(/keys|array/i);
  });

  it.each([
    { label: "css without selector", candidates: [{ kind: "css" }] },
    {
      label: "role without role",
      candidates: [{ kind: "role", name: "Frame action" }],
    },
  ])("rejects incomplete frame element candidates: $label", ({ candidates }) => {
    const script = {
      schemaVersion: "m2.v1",
      id: "script-invalid-frame-element",
      name: "invalid frame element",
      source: "manual-recording",
      startUrl: "http://localhost:3011/start",
      inputs: [],
      steps: [
        {
          id: "click-frame",
          context: { frame: { element: { candidates } } },
          action: stableClick,
        },
      ],
      metadata: { warnings: [] },
    };

    expect(() => parseScript(script)).toThrow(/candidate|selector|role/i);
  });

  it.each([-1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid wait-page timeout %s",
    (timeoutMs) => {
      const script = {
        schemaVersion: "m2.v1",
        id: "script-invalid-timeout",
        name: "invalid wait timeout",
        source: "manual-recording",
        startUrl: "http://localhost:3011/start",
        inputs: [],
        steps: [
          {
            id: "wait-popup",
            action: {
              kind: "wait_page",
              target: { title: "Popup Login" },
              timeoutMs,
            },
          },
        ],
        metadata: { warnings: [] },
      };

      expect(() => parseScript(script)).toThrow(/timeout|positive|integer/i);
    },
  );

  it("round-trips the 7 extended driver action kinds", () => {
    const target = {
      candidates: [{ kind: "testId" as const, id: "el-1" }],
    };
    const script: AutomationScript = {
      schemaVersion: "m2.v1",
      id: "script-extended-actions",
      name: "extended actions",
      source: "manual-recording",
      startUrl: "http://localhost:3011/start",
      inputs: [],
      steps: [
        { id: "hover-el", action: { kind: "hover", target } },
        { id: "toggle-el", action: { kind: "toggle", target, checked: true, force: true } },
        { id: "scroll-into-view", action: { kind: "scroll_until_visible", target, maxScrolls: 3, stepY: 120 } },
        { id: "upload-el", action: { kind: "upload", target, filePath: ["/tmp/a.txt", "/tmp/b.txt"] } },
        { id: "download-el", action: { kind: "download", target, suggestedName: "report.csv" } },
        { id: "drag-el", action: { kind: "drag", source: target, target } },
        { id: "history-back", action: { kind: "navigation_history", direction: "back" } },
      ],
      metadata: { warnings: [] },
    };

    const parsed = parseScript(JSON.parse(serializeScript(script)));

    expect(parsed).toEqual(script);
    expect(parsed.steps.map((step) => step.action.kind)).toEqual([
      "hover",
      "toggle",
      "scroll_until_visible",
      "upload",
      "download",
      "drag",
      "navigation_history",
    ]);
  });

  it("rejects extended actions with invalid fields", () => {
    const baseScript = {
      schemaVersion: "m2.v1",
      id: "script-invalid-extended",
      name: "invalid extended actions",
      source: "manual-recording",
      startUrl: "http://localhost:3011/start",
      inputs: [],
      metadata: { warnings: [] },
    };
    const elTarget = { candidates: [{ kind: "testId", id: "el-1" }] };

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [{ id: "toggle-missing-checked", action: { kind: "toggle", target: elTarget } }],
      }),
    ).toThrow(/checked/i);

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [{ id: "toggle-bad-force", action: { kind: "toggle", target: elTarget, checked: true, force: "yes" } }],
      }),
    ).toThrow(/force/i);

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [{ id: "hover-no-target", action: { kind: "hover" } }],
      }),
    ).toThrow(/target|candidate/i);

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [{ id: "scroll-bad-max", action: { kind: "scroll_until_visible", target: elTarget, maxScrolls: 0, stepY: 100 } }],
      }),
    ).toThrow(/maxScrolls|positive|integer/i);

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [{ id: "upload-bad-path", action: { kind: "upload", target: elTarget, filePath: 42 } }],
      }),
    ).toThrow(/filePath/i);

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [{ id: "download-empty-name", action: { kind: "download", target: elTarget, suggestedName: "" } }],
      }),
    ).toThrow(/suggestedName/i);

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [{ id: "drag-no-target", action: { kind: "drag", source: elTarget } }],
      }),
    ).toThrow(/target|candidate/i);

    expect(() =>
      parseScript({
        ...baseScript,
        steps: [{ id: "nav-bad-direction", action: { kind: "navigation_history", direction: "sideways" } }],
      }),
    ).toThrow(/direction/i);
  });
});
