import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FlowExecutor,
  FlowReportStore,
  type CaseDefinition,
  type EvidencePolicy,
  type HarnessDriverPort,
  type HarnessStepExecution,
} from "../src/index.js";

/** 最小可执行 case：两次 type（其中一个 secret）+ 一次带副作用的 click。 */
function stepRecordCase(evidence?: EvidencePolicy): CaseDefinition {
  return {
    schemaVersion: "case.v1",
    name: "step-record",
    title: "Step record",
    description: "step record fields",
    platform: "web",
    driver: { kind: "playwright", browser: "chromium" },
    entry: { url: "http://localhost/login" },
    requiredInputs: [
      { name: "username", secret: false, required: true },
      { name: "password", secret: true, required: true },
    ],
    successAssertions: [{ kind: "url", expected: "http://localhost/home" }],
    retry: { maxAttemptsPerStep: 3, maxFlowRestarts: 1, visualMaxAttempts: 2 },
    status: "active",
    ...(evidence === undefined ? {} : { evidence }),
    steps: [
      {
        id: "fill-user", title: "填写用户名", annotation: "用户名", records: ["status"],
        action: { kind: "type", target: { kind: "css", selector: "#username" }, value: { kind: "input", name: "username" } },
      },
      {
        id: "fill-pass", title: "填写密码", annotation: "密码", records: ["status"],
        action: { kind: "type", target: { kind: "css", selector: "#password" }, value: { kind: "input", name: "password" } },
      },
      {
        id: "submit", title: "提交", annotation: "提交", records: ["status"], sideEffect: "write",
        action: { kind: "click", target: { kind: "role", role: "button", name: "Login" } },
      },
    ],
  };
}

async function runFlow(options: {
  caseDefinition?: CaseDefinition;
  onAction?: (action: Record<string, unknown>, index: number) => HarnessStepExecution;
  assertion?: HarnessStepExecution;
}) {
  const reportsRoot = await mkdtemp(join(tmpdir(), "step-record-"));
  let index = 0;
  const captures: string[] = [];
  const driver: HarnessDriverPort = {
    async createSession() { return { sessionId: "s1", platform: "web" }; },
    async executeAction(_session, action) {
      return options.onAction?.(action, index++)
        ?? { status: "passed", evidence: [], observed: { ref: "ref-1", snapshotId: "snap-1", url: "http://localhost/home" } };
    },
    async executeAssertion() {
      return options.assertion
        ?? { status: "passed", evidence: [], assertion: { kind: "url", expected: "http://localhost/home", actual: "http://localhost/home", match: "exact" } };
    },
    async captureEvidence(_session, reason) { captures.push(reason); return [{ kind: "screenshot", content: Buffer.from("png"), mimeType: "image/png" }]; },
    async closeSession() {},
  };
  const executor = new FlowExecutor({ driver, reports: new FlowReportStore(reportsRoot) });
  const report = await executor.execute({
    caseDefinition: options.caseDefinition ?? stepRecordCase(),
    scriptVersion: "v001",
    inputs: { username: "demouser", password: "s3cr3t" },
    flowRunId: "step-record-flow",
  });
  return { report, captures };
}

describe("step records", () => {
  it("records the resolved action, locator kind and readable target", async () => {
    const { report } = await runFlow({});
    expect(report.status).toBe("passed");
    expect(report.steps[0]!.action).toEqual({ kind: "type", locatorKind: "css", target: "css=#username" });
    expect(report.steps[2]!.action).toEqual({ kind: "click", locatorKind: "role", target: "role=button name=Login", sideEffect: "write" });
  });

  it("records per-step inputs and redacts secret values", async () => {
    const { report } = await runFlow({});
    expect(report.steps[0]!.inputs).toEqual({ username: "demouser" });
    expect(report.steps[1]!.inputs).toEqual({ password: "***REDACTED***" });
    // 无输入引用的步骤不带 inputs 字段,避免空对象噪音。
    expect(report.steps[2]!.inputs).toBeUndefined();
    expect(JSON.stringify(report)).not.toContain("s3cr3t");
  });

  it("records the runtime observation the driver reported", async () => {
    const { report } = await runFlow({});
    expect(report.steps[0]!.observed).toEqual({ ref: "ref-1", snapshotId: "snap-1", url: "http://localhost/home" });
  });

  it("records assertion expected and actual values on both outcomes", async () => {
    const passing = await runFlow({});
    expect(passing.report.assertions[0]!.assertion).toMatchObject({ expected: "http://localhost/home", actual: "http://localhost/home" });

    const failing = await runFlow({
      assertion: {
        status: "failed",
        evidence: [],
        assertion: { kind: "url", expected: "http://localhost/home", actual: "http://localhost/login", match: "exact" },
        error: { code: "ASSERTION_FAILED", message: "did not pass" },
      },
    });
    expect(failing.report.assertions[0]!.assertion).toMatchObject({ expected: "http://localhost/home", actual: "http://localhost/login" });
  });

  it("classifies the failure so the report says who should fix it", async () => {
    const { report } = await runFlow({
      onAction: (_action, index) => index === 0
        ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "no element" } }
        : { status: "passed", evidence: [] },
    });
    expect(report.status).toBe("failed");
    expect(report.failureSummary).toMatchObject({ stepId: "fill-user", code: "NOT_FOUND", attribution: "locator" });
  });
});

describe("success evidence opt-in", () => {
  it("captures nothing on passing non-navigate steps by default", async () => {
    const { captures } = await runFlow({});
    expect(captures.filter((reason) => reason.startsWith("success"))).toEqual([]);
  });

  it("captures evidence for passing steps when the case opts in", async () => {
    const { report, captures } = await runFlow({
      caseDefinition: stepRecordCase({ on: ["failure", "success"], include: ["screenshot"] }),
    });
    expect(captures.filter((reason) => reason.startsWith("success"))).toHaveLength(3);
    // 证据按类别归入子目录,而不是平铺在 evidence/ 下。
    expect(report.steps[0]!.evidence.map((item) => item.path)).toEqual(["evidence/screenshots/fill-user.png"]);
  });
});
