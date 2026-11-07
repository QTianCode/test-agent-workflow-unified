import { describe, expect, it } from "vitest";
import { dryRunCase, type DryRunResult } from "../src/dry-run.js";
import { parseCaseDefinition, type CaseDefinition } from "../src/case-schema.js";

function baseCase(overrides: Partial<CaseDefinition> = {}): CaseDefinition {
  return {
    schemaVersion: "case.v1",
    name: "dry-run-case",
    title: "Dry run",
    description: "dry run fixture",
    platform: "web",
    driver: { kind: "playwright", browser: "chromium" },
    entry: { url: "http://localhost:3011/fixtures/login.html" },
    requiredInputs: [{ name: "username", secret: false, required: true }],
    successAssertions: [],
    status: "active",
    steps: [{
      id: "navigate",
      title: "Open",
      annotation: "open fixture",
      records: ["url"],
      action: { kind: "navigate", url: "http://localhost:3011/fixtures/login.html" },
    }],
    ...overrides,
  };
}

const allCapabilities = {
  platform: "web" as const,
  actions: ["navigate", "click", "type", "wait"],
  assertions: ["text", "url", "visible", "enabled", "exists", "value"],
  observations: ["snapshot", "screenshot", "read_attr", "read_text"],
};

describe("dryRunCase", () => {
  it("returns dry-run.v1 contracts without creating a flow report", () => {
    const result = dryRunCase(baseCase(), { capabilities: allCapabilities });
    expect(result.schemaVersion).toBe("dry-run.v1");
    expect(result.status).toBe("ready");
    expect(result.blockedSteps).toEqual([]);
    expect(result.requiredCapabilities).toContain("action:navigate");
    expect(result.inputContract).toMatchObject({ required: ["username"], secretNames: [] });
    expect(result.outputContract).toEqual({ names: [], secretNames: [] });
    expect(result.navigationReview.status).toBe("approved");
    expect(result.evidencePlan).toBeDefined();
    expect(result.summary).toContain("可执行");
  });

  it("merges case-level evidence defaults with step-level evidence", () => {
    const result = dryRunCase(baseCase({ evidence: { on: ["failure"], include: ["console"] }, steps: [{ ...baseCase().steps[0]!, evidence: { include: ["screenshot"] } }] }), { capabilities: allCapabilities });
    expect(result.evidencePlan.default).toEqual({ on: ["failure"], include: ["console"] });
    expect(result.evidencePlan.steps[0]).toEqual({ stepId: "navigate", on: ["failure"], include: ["screenshot"] });
  });

  it("blocks missing capability, illegal action kind, duplicate output and undeclared input", () => {
    const result = dryRunCase(baseCase({
      requiredInputs: [],
      steps: [
        { id: "missing-cap", title: "click", annotation: "click", records: ["x"], action: { kind: "click", locator: { kind: "text", text: "x" } }, output: { name: "same", sensitive: false } },
        { id: "illegal", title: "bad", annotation: "bad", records: ["x"], action: { kind: "explode" }, output: { name: "same", sensitive: false } },
        { id: "input", title: "input", annotation: "input", records: ["x"], action: { kind: "type", value: { kind: "input", name: "phone" } } },
      ],
    }), { capabilities: { ...allCapabilities, actions: ["navigate"] } });
    expect(result.status).toBe("blocked");
    expect(result.blockedSteps).toEqual(expect.arrayContaining(["missing-cap", "illegal", "input"]));
    expect(result.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["MISSING_CAPABILITY", "ILLEGAL_KIND", "DUPLICATE_OUTPUT", "UNDECLARED_REQUIRED_INPUT"]));
    expect(result.issues.find((issue) => issue.code === "UNDECLARED_REQUIRED_INPUT")).toMatchObject({ stepId: "input" });
  });

  it("reports frame and evidence review as warnings or blocks without executing", () => {
    const value = baseCase({
      entry: { url: "https://business.example/orders" },
      steps: [{
        id: "frame",
        title: "frame",
        annotation: "frame",
        records: ["x"],
        context: { frame: { selector: "iframe#content", name: "also-set" } },
        action: { kind: "read_text", locator: { kind: "css", selector: "#order" } },
      }],
    });
    const valueWithIllegalEvidence = { ...value, steps: [{ ...value.steps[0], evidence: { include: ["not-a-real-evidence"] } }] };
    expect(() => parseCaseDefinition(valueWithIllegalEvidence)).toThrow("evidence");
    const parsed = parseCaseDefinition({ ...value, steps: [{ ...value.steps[0], evidence: { on: ["frame-resolution"], include: ["frame-diagnostic"] } }] });
    const result = dryRunCase(parsed, { capabilities: allCapabilities });
    expect(result.status).toBe("blocked");
    expect(result.navigationReview.issues).toContain("BUSINESS_URL_GUESS");
    expect(result.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["FRAME_TARGET_AMBIGUOUS"]));
  });

  it("reports FRAME_READY_SIGNAL_MISSING as info since driver auto-wait covers SPA injection", () => {
    const parsed = parseCaseDefinition(baseCase({
      steps: [
        { id: "navigate", title: "Open", annotation: "open", records: ["x"], action: { kind: "navigate", url: "http://localhost:3011/fixtures/login.html" } },
        { id: "frame-step", title: "Frame", annotation: "frame", records: ["x"], context: { frame: { selector: "iframe#view" } }, action: { kind: "read_text", locator: { kind: "css", selector: "#order" } } },
      ],
    }));
    const result = dryRunCase(parsed, { capabilities: allCapabilities });
    expect(result.issues.map((issue) => issue.code)).toContain("FRAME_READY_SIGNAL_MISSING");
    expect(result.issues.find((issue) => issue.code === "FRAME_READY_SIGNAL_MISSING")).toMatchObject({ severity: "info", stepId: "frame-step" });
    expect(result.status).toBe("ready");
  });

  it("does not warn when a main-frame wait (text/url) precedes the frame step", () => {
    const parsed = parseCaseDefinition(baseCase({
      steps: [
        { id: "navigate", title: "Open", annotation: "open", records: ["x"], action: { kind: "navigate", url: "http://localhost:3011/fixtures/login.html" } },
        { id: "ready", title: "Ready", annotation: "ready", records: ["x"], action: { kind: "wait", condition: { type: "text", text: "新消息" } } },
        { id: "frame-step", title: "Frame", annotation: "frame", records: ["x"], context: { frame: { selector: "iframe#view" } }, action: { kind: "read_text", locator: { kind: "css", selector: "#order" } } },
      ],
    }));
    const result = dryRunCase(parsed, { capabilities: allCapabilities });
    expect(result.issues.map((issue) => issue.code)).not.toContain("FRAME_READY_SIGNAL_MISSING");
  });

  it("blocks an unsupported locator kind written on action.target", () => {
    // Case 标准写法是 `target`；此前校验只读 `action.locator`，对标准写法完全失效。
    const parsed = parseCaseDefinition(baseCase({
      steps: [{ id: "menu", title: "Menu", annotation: "menu", records: ["x"], action: { kind: "click", target: { kind: "link", value: "订单列表-v4" } } }],
    }));
    const result = dryRunCase(parsed, { capabilities: allCapabilities });
    expect(result.status).toBe("blocked");
    expect(result.blockedSteps).toContain("menu");
    const found = result.issues.find((issue) => issue.code === "ILLEGAL_LOCATOR");
    expect(found).toMatchObject({ severity: "blocked", stepId: "menu" });
    expect(found?.message).toContain("unsupported locator kind 'link'");
  });

  it("blocks an unsupported locator kind nested in a wait condition", () => {
    const parsed = parseCaseDefinition(baseCase({
      steps: [{ id: "wait-frame", title: "Wait", annotation: "wait", records: ["x"], action: { kind: "wait", condition: { type: "locator-visible", locator: { kind: "link", value: "x" } } } }],
    }));
    const result = dryRunCase(parsed, { capabilities: allCapabilities });
    expect(result.blockedSteps).toContain("wait-frame");
  });

  it("accepts the supported role locator on action.target", () => {
    const parsed = parseCaseDefinition(baseCase({
      steps: [{ id: "menu", title: "Menu", annotation: "menu", records: ["x"], action: { kind: "click", target: { kind: "role", role: "link", name: "订单列表-v4" } } }],
    }));
    const result = dryRunCase(parsed, { capabilities: allCapabilities });
    expect(result.issues.map((issue) => issue.code)).not.toContain("ILLEGAL_LOCATOR");
  });

  it("validates successAssertions kind, locator and url match mode", () => {
    const blocked = dryRunCase(parseCaseDefinition(baseCase({
      successAssertions: [{ kind: "url", expected: "https://app.test/super", match: "regex" }],
    })), { capabilities: allCapabilities });
    expect(blocked.status).toBe("blocked");
    expect(blocked.issues.find((issue) => issue.code === "ILLEGAL_URL_MATCH")?.message).toContain("successAssertions[0]");

    const badLocator = dryRunCase(parseCaseDefinition(baseCase({
      successAssertions: [{ kind: "visible", target: { kind: "link", value: "x" }, expected: true }],
    })), { capabilities: allCapabilities });
    expect(badLocator.issues.find((issue) => issue.code === "ILLEGAL_LOCATOR")?.message).toContain("unsupported locator kind 'link'");

    const badKind = dryRunCase(parseCaseDefinition(baseCase({
      successAssertions: [{ kind: "matches", expected: "x" }],
    })), { capabilities: allCapabilities });
    expect(badKind.status).toBe("blocked");
    expect(badKind.issues.map((issue) => issue.code)).toContain("MISSING_CAPABILITY");
  });

  it("accepts the alias action kind press (mapped to press_key)", () => {
    const parsed = parseCaseDefinition(baseCase({
      steps: [{ id: "press", title: "Press", annotation: "press enter", records: ["url"], action: { kind: "press", key: "Enter" } }],
    }));
    const result = dryRunCase(parsed);
    expect(result.status).not.toBe("blocked");
    expect(result.blockedSteps).toEqual([]);
    expect(result.issues.map((issue) => issue.code)).not.toEqual(expect.arrayContaining(["ILLEGAL_KIND", "MISSING_CAPABILITY"]));
    expect(result.requiredCapabilities).toContain("action:press_key");
  });

  it("warns when an exact url assertion carries query parameters or wildcards", () => {
    // 用户实测踩点：最终 URL 带动态 page_id，默认精确匹配必然失败。
    const result = dryRunCase(parseCaseDefinition(baseCase({
      successAssertions: [{ kind: "url", expected: "https://app.test/super?page_id=42" }],
    })), { capabilities: allCapabilities });
    expect(result.status).toBe("warnings");
    expect(result.issues.find((issue) => issue.code === "URL_ASSERTION_EXACT_RISK")?.message).toContain("match: contains");

    const explicit = dryRunCase(parseCaseDefinition(baseCase({
      successAssertions: [{ kind: "url", expected: "**/super/**", match: "glob" }],
    })), { capabilities: allCapabilities });
    expect(explicit.issues.map((issue) => issue.code)).not.toContain("URL_ASSERTION_EXACT_RISK");
    expect(explicit.requiredCapabilities).toContain("assertion:url");
  });

  it("accepts extended actions toggle/scroll_until_visible/upload/download/drag/navigation_history", () => {
    // 这些 kind 由 web-driver 已实现且进入 driver-contract ACTION_KINDS，
    // 白名单从单一事实源派生后不应再被 ILLEGAL_KIND 拦截。
    const parsed = parseCaseDefinition(baseCase({
      steps: [
        { id: "toggle", title: "Toggle", annotation: "toggle checkbox", records: ["x"], action: { kind: "toggle", target: { kind: "role", role: "checkbox", name: "agree" }, checked: true } },
        { id: "scroll-until-visible", title: "Scroll", annotation: "scroll until visible", records: ["x"], action: { kind: "scroll_until_visible", target: { kind: "text", text: "目标" }, maxScrolls: 5, stepY: 300 } },
        { id: "upload", title: "Upload", annotation: "upload file", records: ["x"], action: { kind: "upload", target: { kind: "css", selector: "#file" }, filePath: "tmp/seed.txt" } },
        { id: "download", title: "Download", annotation: "download report", records: ["x"], action: { kind: "download", target: { kind: "role", role: "link", name: "导出" } } },
        { id: "drag", title: "Drag", annotation: "drag to target", records: ["x"], action: { kind: "drag", source: { kind: "text", text: "A" }, target: { kind: "text", text: "B" } } },
        { id: "history", title: "Back", annotation: "go back", records: ["x"], action: { kind: "navigation_history", direction: "back" } },
      ],
    }));
    const result = dryRunCase(parsed);
    expect(result.status).not.toBe("blocked");
    expect(result.blockedSteps).toEqual([]);
    expect(result.issues.map((issue) => issue.code)).not.toEqual(expect.arrayContaining(["ILLEGAL_KIND", "MISSING_CAPABILITY"]));
    for (const kind of ["toggle", "scroll_until_visible", "upload", "download", "drag", "navigation_history"]) {
      expect(result.requiredCapabilities).toContain(`action:${kind}`);
    }
  });

  it("maps key_sequence to its own capability (not press_key)", () => {
    const parsed = parseCaseDefinition(baseCase({
      steps: [{ id: "keys", title: "Keys", annotation: "sequence", records: ["url"], action: { kind: "key_sequence", keys: [{ key: "Control", event: "down" }, "a"] } }],
    }));
    const result = dryRunCase(parsed);
    expect(result.status).not.toBe("blocked");
    expect(result.requiredCapabilities).toContain("action:key_sequence");
    expect(result.requiredCapabilities).not.toContain("action:press_key");
  });
});

void (0 as unknown as DryRunResult);
