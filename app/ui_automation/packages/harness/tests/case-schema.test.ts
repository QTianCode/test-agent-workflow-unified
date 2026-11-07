import { describe, expect, it } from "vitest";
import {
  parseCaseDefinition,
  parseCaseVersion,
  parseCurrentPointer,
  type CaseDefinition,
} from "../src/case-schema.js";

function validCase(): CaseDefinition {
  return {
    schemaVersion: "case.v1",
    name: "login-form",
    title: "登录表单",
    description: "验证登录表单可以进入首页",
    platform: "web",
    driver: { kind: "playwright", browser: "chromium" },
    entry: { url: "http://localhost:3011/fixtures/login.html" },
    requiredInputs: [{ name: "password", secret: true, required: true }],
    successAssertions: [{ kind: "url", expected: "http://localhost:3011/home" }],
    retry: { maxAttemptsPerStep: 3, maxFlowRestarts: 1, visualMaxAttempts: 2 },
    status: "active",
    steps: [
      {
        id: "open-login",
        title: "打开登录页",
        annotation: "记录入口导航和最终落地 URL",
        records: ["target_url", "final_url", "navigation_status"],
        action: { kind: "navigate", url: "http://localhost:3011/fixtures/login.html" },
        context: { frame: { selector: "iframe#view" } },
        output: { name: "first_order_id", sensitive: false },
      },
    ],
  };
}

function caseWithout(field: "annotation" | "records"): Record<string, unknown> {
  const value = validCase() as unknown as Record<string, unknown>;
  const steps = [...(value.steps as Array<Record<string, unknown>>)].map((step) => {
    const copy = { ...step };
    delete copy[field];
    return copy;
  });
  return { ...value, steps };
}

describe("case schema", () => {
  it("requires a user-readable annotation and recorded fields on every step", () => {
    expect(parseCaseDefinition(validCase()).steps[0]).toMatchObject({
      title: "打开登录页",
      annotation: "记录入口导航和最终落地 URL",
      records: ["target_url", "final_url", "navigation_status"],
    });
  });

  it("rejects a case step without annotation", () => {
    expect(() => parseCaseDefinition(caseWithout("annotation"))).toThrow("annotation");
  });

  it("rejects a case step without records", () => {
    expect(() => parseCaseDefinition(caseWithout("records"))).toThrow("records");
  });

  it("accepts immutable script version metadata and current pointer", () => {
    expect(parseCaseVersion({
      schemaVersion: "case-script.v1",
      caseName: "login-form",
      version: "v001",
      script: { schemaVersion: "m2.v1", id: "login-v001" },
      createdAt: "2026-08-18T23:15:04+08:00",
    }).version).toBe("v001");
    expect(parseCurrentPointer({ case: "login-form", currentVersion: "v001" }).currentVersion).toBe("v001");
  });

  it("rejects unknown schema versions", () => {
    expect(() => parseCaseDefinition({ ...validCase(), schemaVersion: "case.v9" })).toThrow("schemaVersion");
  });

  it("requires platform, browser driver, and entry metadata", () => {
    const value = validCase() as unknown as Record<string, unknown>;
    expect(parseCaseDefinition(value).driver.browser).toBe("chromium");
    for (const field of ["platform", "driver", "entry"]) {
      const copy = { ...value };
      delete copy[field];
      expect(() => parseCaseDefinition(copy)).toThrow("INVALID_CASE");
    }
  });

  it("materializes the complete retry configuration", () => {
    const configured = parseCaseDefinition({
      ...validCase(),
      retry: { maxAttemptsPerStep: 2 },
    });
    expect(configured.retry).toEqual({ maxAttemptsPerStep: 2, maxFlowRestarts: 1, visualMaxAttempts: 2 });

    expect(parseCaseDefinition(validCase()).retry).toEqual({
      maxAttemptsPerStep: 3,
      maxFlowRestarts: 1,
      visualMaxAttempts: 2,
    });
  });

  it("accepts frame context and a non-sensitive named output on a step", () => {
    expect(parseCaseDefinition(validCase()).steps[0]).toMatchObject({
      context: { frame: { selector: "iframe#view" } },
      output: { name: "first_order_id", sensitive: false },
    });
  });

  it("rejects output names that are not safe identifiers", () => {
    const value = validCase() as unknown as Record<string, unknown>;
    const steps = [...(value.steps as Array<Record<string, unknown>>)].map((step) => ({
      ...step,
      output: { name: "first order id", sensitive: false },
    }));
    expect(() => parseCaseDefinition({ ...value, steps })).toThrow("output");
  });

  it("requires output sensitive to remain false", () => {
    const value = validCase() as unknown as Record<string, unknown>;
    const steps = [...(value.steps as Array<Record<string, unknown>>)].map((step) => ({
      ...step,
      output: { name: "first_order_id", sensitive: true },
    }));
    expect(() => parseCaseDefinition({ ...value, steps })).toThrow("sensitive");
  });

  it("accepts frame context on action, assertion, read_attr, and read_text steps", () => {
    const value = validCase() as unknown as Record<string, unknown>;
    const frame = { selector: "iframe#view" };
    const steps = [
      { ...(value.steps as Array<Record<string, unknown>>)[0], id: "action", action: { kind: "click", locator: { kind: "text", text: "查询" }, context: { frame } } },
      { ...(value.steps as Array<Record<string, unknown>>)[0], id: "assert", action: { kind: "assert", assertion: { kind: "text", locator: { kind: "text", text: "订单号" }, expected: "订单号-001", frame } } },
      { ...(value.steps as Array<Record<string, unknown>>)[0], id: "read-attr", action: { kind: "read_attr", locator: { kind: "css", selector: "[data-order-id]" }, attrs: ["data-order-id"], frame } },
      { ...(value.steps as Array<Record<string, unknown>>)[0], id: "read-text", action: { kind: "read_text", locator: { kind: "text", text: "订单号" }, frame } },
    ];

    expect(parseCaseDefinition({ ...value, steps }).steps).toHaveLength(4);
  });

  it("parses per-step evidence policy with defaults and rejects illegal evidence", () => {
    const value = validCase() as unknown as Record<string, unknown>;
    const parsed = parseCaseDefinition({
      ...value,
      steps: [{ ...(value.steps as Array<Record<string, unknown>>)[0], evidence: { on: ["failure"], include: ["screenshot"] } }],
    });
    expect(parsed.steps[0]!.evidence).toEqual({ on: ["failure"], include: ["screenshot"] });
    expect(() => parseCaseDefinition({
      ...value,
      steps: [{ ...(value.steps as Array<Record<string, unknown>>)[0], evidence: { include: ["not-a-real-evidence"] } }],
    })).toThrow("evidence");
    expect(parseCaseDefinition({ ...value, evidence: { on: ["failure"], include: ["console"] } }).evidence).toEqual({ on: ["failure"], include: ["console"] });
  });
});
