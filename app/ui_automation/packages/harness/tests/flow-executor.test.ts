import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FlowExecutor,
  FlowReportStore,
  type CaseDefinition,
  type HarnessDriverPort,
  type HarnessSession,
} from "../src/index.js";

const roots: string[] = [];

function fixtureCase(): CaseDefinition {
  return {
    schemaVersion: "case.v1",
    name: "fixture-login",
    title: "Fixture login",
    description: "login",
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
    steps: [
      { id: "type-password", title: "Password", annotation: "记录密码输入", records: ["status"], action: { kind: "type", value: { kind: "input", name: "password", secret: true } } },
      { id: "submit", title: "Submit", annotation: "记录提交结果", records: ["status"], action: { kind: "click" } },
    ],
  };
}

function fakeDriver(events: string[]): HarnessDriverPort {
  return {
    createSession: async () => { events.push("create"); return { sessionId: "session-1" }; },
    executeAction: async (_session: HarnessSession, action) => { events.push(`action:${action.kind as string}`); return { status: "passed", evidence: [] }; },
    executeAssertion: async (_session: HarnessSession, assertion) => { events.push(`assert:${assertion.kind as string}`); return { status: "passed", evidence: [] }; },
    captureEvidence: async () => [],
    closeSession: async () => { events.push("close"); },
  };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("FlowExecutor", () => {
  it("executes case steps and success assertions before writing a passed report", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    const events: string[] = [];
    const executor = new FlowExecutor({ driver: fakeDriver(events), reports: new FlowReportStore(root) });

    const result = await executor.execute({ caseDefinition: fixtureCase(), scriptVersion: "v001", inputs: { username: "fixture-user", password: "fixture-secret" }, flowRunId: "flow-1" });

    expect(result.status).toBe("passed");
    expect(events).toEqual(["create", "action:type", "action:click", "assert:url", "close"]);
    expect(result.steps.map((step) => step.annotation)).toEqual(["记录密码输入", "记录提交结果"]);
    await expect(readFile(join(root, "flow-1", "report.json"), "utf8")).resolves.toContain('"status": "passed"');
    await expect(readFile(join(root, "flow-1", "report.md"), "utf8")).resolves.toContain("记录内容：记录密码输入");
  });

  it("propagates step frame context to actions", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    const calls: Array<Record<string, unknown>> = [];
    const driver = fakeDriver([]);
    driver.executeAction = async (_session, action) => { calls.push(action); return { status: "passed", evidence: [] }; };
    const definition = { ...fixtureCase(), successAssertions: [], steps: [{ ...fixtureCase().steps[0]!, context: { frame: { name: "content" } } }] } satisfies CaseDefinition;
    await new FlowExecutor({ driver, reports: new FlowReportStore(root) }).execute({ caseDefinition: definition, scriptVersion: "v001", inputs: { username: "u", password: "p" }, flowRunId: "flow-frame" });
    expect(calls[0]).toMatchObject({ context: { frame: { name: "content" } } });
  });

  it("rejects a missing required secret before creating a driver session", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    const events: string[] = [];
    const executor = new FlowExecutor({ driver: fakeDriver(events), reports: new FlowReportStore(root) });

    await expect(executor.execute({ caseDefinition: fixtureCase(), scriptVersion: "v001", inputs: { username: "fixture-user" }, flowRunId: "flow-2" }))
      .rejects.toMatchObject({ code: "MISSING_INPUT" });
    expect(events).toEqual([]);
  });

  it("redacts runtime secrets from reports", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    const executor = new FlowExecutor({ driver: fakeDriver([]), reports: new FlowReportStore(root) });
    await executor.execute({ caseDefinition: fixtureCase(), scriptVersion: "v001", inputs: { username: "fixture-user", password: "fixture-secret" }, flowRunId: "flow-3" });

    const json = await readFile(join(root, "flow-3", "report.json"), "utf8");
    const markdown = await readFile(join(root, "flow-3", "report.md"), "utf8");
    expect(`${json}\n${markdown}`).not.toContain("fixture-secret");
    expect(json).toContain("***REDACTED***");
  });

  it("records declared read_text output in the step and final outputs without leaking secret inputs", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    const driver = fakeDriver([]);
    driver.executeAction = async (_session, action) => action.kind === "read_text"
      ? { status: "passed", evidence: [], output: { value: "ORD-001" } }
      : { status: "passed", evidence: [] };
    const definition = {
      ...fixtureCase(),
      successAssertions: [],
      steps: [
        { id: "read-order", title: "Read order", annotation: "读取订单号", records: ["status"], action: { kind: "read_text", locator: { kind: "css", selector: "#order" } }, output: { name: "first_order_id", sensitive: false } },
        { id: "password", title: "Password", annotation: "密码输入", records: ["status"], action: { kind: "type", value: { kind: "input", name: "password", secret: true } } },
      ],
    } satisfies CaseDefinition;

    const result = await new FlowExecutor({ driver, reports: new FlowReportStore(root) }).execute({
      caseDefinition: definition,
      scriptVersion: "v001",
      inputs: { username: "fixture-user", password: "fixture-secret" },
      flowRunId: "flow-output",
    });

    expect(result.steps[0]).toMatchObject({ output: { name: "first_order_id", value: "ORD-001" } });
    expect((result as any).outputs).toEqual({ first_order_id: "ORD-001" });
    const json = await readFile(join(root, "flow-output", "report.json"), "utf8");
    expect(json).toContain("ORD-001");
    expect(json).not.toContain("fixture-secret");
  });

  it("records the configured vision model even when no visual fallback occurs", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-model-")); roots.push(root);
    const provider = { model: "glm-4v-flash", identify: async () => { throw new Error("not called"); } };
    const executor = new FlowExecutor({ driver: fakeDriver([]), reports: new FlowReportStore(root), visionProvider: provider });

    const report = await executor.execute({ caseDefinition: fixtureCase(), scriptVersion: "v001", inputs: { username: "u", password: "p" }, flowRunId: "flow-model", agentModel: "claude-haiku-4-5" });

    expect(report.models).toEqual({ agent: "claude-haiku-4-5", vision: "glm-4v-flash" });
    expect(await readFile(join(root, "flow-model", "report.md"), "utf8")).toContain("agent: claude-haiku-4-5 · vision: glm-4v-flash");
  });

  it("omits models and reports 未记录 when neither model is known", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-model-none-")); roots.push(root);
    const report = await new FlowExecutor({ driver: fakeDriver([]), reports: new FlowReportStore(root) })
      .execute({ caseDefinition: fixtureCase(), scriptVersion: "v001", inputs: { username: "u", password: "p" }, flowRunId: "flow-nomodel" });

    expect(report.models).toBeUndefined();
    expect(await readFile(join(root, "flow-nomodel", "report.md"), "utf8")).toContain("agent: 未记录 · vision: 未记录");
  });

  it("persists a non-negative durationMs instead of recomputing it at render time", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-duration-")); roots.push(root);
    const report = await new FlowExecutor({ driver: fakeDriver([]), reports: new FlowReportStore(root) })
      .execute({ caseDefinition: fixtureCase(), scriptVersion: "v001", inputs: { username: "u", password: "p" }, flowRunId: "flow-duration" });

    expect(report.durationMs).toBeGreaterThanOrEqual(0);
    expect(report.durationMs).toBe(Date.parse(report.finishedAt) - Date.parse(report.startedAt));
  });

  it("retries a transient action failure within the configured step budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    let attempts = 0;
    const driver = fakeDriver([]);
    const original = driver.executeAction;
    driver.executeAction = async (session, action) => {
      attempts += 1;
      if (attempts === 1) return { status: "failed", evidence: [], error: { code: "STALE_REF", message: "stale" } };
      return original(session, action);
    };
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root) });

    const result = await executor.execute({ caseDefinition: fixtureCase(), scriptVersion: "v001", inputs: { username: "fixture-user", password: "fixture-secret" }, flowRunId: "flow-4" });

    expect(result.status).toBe("passed");
    expect(attempts).toBe(3);
  });

  it("honors the Case step-attempt budget before restarting a flow", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    let attempts = 0;
    const driver = fakeDriver([]);
    driver.executeAction = async () => {
      attempts += 1;
      return { status: "failed", evidence: [], error: { code: "STALE_REF", message: "stale" } };
    };
    const executor = new FlowExecutor({
      driver,
      reports: new FlowReportStore(root),
      sleep: async () => undefined,
    });

    const result = await executor.execute({
      caseDefinition: { ...fixtureCase(), retry: { maxAttemptsPerStep: 2, maxFlowRestarts: 0, visualMaxAttempts: 2 } },
      scriptVersion: "v001",
      inputs: { username: "fixture-user", password: "fixture-secret" },
      flowRunId: "flow-custom-budget",
    });

    expect(result.status).toBe("failed");
    expect(attempts).toBe(2);
  });

  it("waits with exponential backoff before transient retries", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    let firstStepAttempts = 0;
    const delays: number[] = [];
    const driver = fakeDriver([]);
    driver.executeAction = async (_session, action) => {
      if (action.kind === "type" && firstStepAttempts < 2) {
        firstStepAttempts += 1;
        return { status: "failed", evidence: [], error: { code: "STALE_REF", message: "stale" } };
      }
      return { status: "passed", evidence: [] };
    };
    const executor = new FlowExecutor({
      driver,
      reports: new FlowReportStore(root),
      sleep: async (ms) => { delays.push(ms); },
    });

    const result = await executor.execute({
      caseDefinition: { ...fixtureCase(), retry: { maxAttemptsPerStep: 3, maxFlowRestarts: 0, visualMaxAttempts: 2 } },
      scriptVersion: "v001",
      inputs: { username: "fixture-user", password: "fixture-secret" },
      flowRunId: "flow-backoff",
    });

    expect(result.status).toBe("passed");
    expect(delays).toEqual([200, 400]);
  });

  it("recreates the session once after a transient step exhausts its budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    const events: string[] = [];
    let actionAttempts = 0;
    let sessionNumber = 0;
    const driver: HarnessDriverPort = {
      createSession: async () => {
        sessionNumber += 1;
        events.push(`create:${sessionNumber}`);
        return { sessionId: `session-${sessionNumber}` };
      },
      executeAction: async () => {
        actionAttempts += 1;
        events.push(`action:${actionAttempts}`);
        return actionAttempts <= 2
          ? { status: "failed", evidence: [], error: { code: "STALE_REF", message: "stale" } }
          : { status: "passed", evidence: [] };
      },
      executeAssertion: async () => ({ status: "passed", evidence: [] }),
      captureEvidence: async () => [],
      closeSession: async (session) => { events.push(`close:${session.sessionId}`); },
    };
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), sleep: async () => undefined });

    const result = await executor.execute({
      caseDefinition: {
        ...fixtureCase(),
        successAssertions: [],
        retry: { maxAttemptsPerStep: 2, maxFlowRestarts: 1, visualMaxAttempts: 2 },
        steps: [fixtureCase().steps[0]!],
      },
      scriptVersion: "v001",
      inputs: { username: "fixture-user", password: "fixture-secret" },
      flowRunId: "flow-restart",
    });

    expect(result.status).toBe("passed");
    expect(events).toEqual(["create:1", "action:1", "action:2", "close:session-1", "create:2", "action:3", "close:session-2"]);
  });

  it("caps visual fallback execution attempts per step", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
    let structuredAttempts = 0;
    let visualAttempts = 0;
    let providerAttempts = 0;
    const driver = fakeDriver([]);
    driver.executeAction = async (_session, action) => {
      if (action.target === undefined) structuredAttempts += 1;
      else visualAttempts += 1;
      return { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } };
    };
    driver.captureEvidence = async () => [{ kind: "screenshot", content: Buffer.from("png"), mimeType: "image/png" }];
    const executor = new FlowExecutor({
      driver,
      reports: new FlowReportStore(root),
      sleep: async () => undefined,
      visionProvider: {
        identify: async () => {
          providerAttempts += 1;
          return { provider: "fake", model: "v1", confidence: 0.99, coordinateSpace: "viewport_css_px", candidates: [{ x: 10, y: 20 }] };
        },
      },
    });

    const result = await executor.execute({
      caseDefinition: {
        ...fixtureCase(),
        successAssertions: [],
        visual: { allowed: true, required: false, autoExecuteConfidence: 0.9 },
        retry: { maxAttemptsPerStep: 1, maxFlowRestarts: 0, visualMaxAttempts: 2 },
        steps: [fixtureCase().steps[0]!],
      },
      scriptVersion: "v001",
      inputs: { username: "fixture-user", password: "fixture-secret" },
      flowRunId: "flow-visual-cap",
    });

    expect(result.status).toBe("failed");
    expect(structuredAttempts).toBe(1);
    expect(visualAttempts).toBe(2);
    expect(providerAttempts).toBe(2);
  });

  describe("visual verification", () => {
    async function runVisualVerify(options: {
      flowRunId: string;
      verify?: Record<string, unknown>;
      assertionResult: { status: "passed" | "failed"; error?: { code: string; message: string } };
    }): Promise<{ root: string; status: string; verification: Record<string, unknown> }> {
      const root = await mkdtemp(join(tmpdir(), "harness-report-")); roots.push(root);
      const driver = fakeDriver([]);
      driver.executeAction = async (_session, action) => (action.target === undefined
        ? { status: "failed", evidence: [], error: { code: "NOT_FOUND", message: "missing" } }
        : { status: "passed", evidence: [] });
      driver.executeAssertion = async () => ({ evidence: [], ...options.assertionResult });
      driver.captureEvidence = async () => [{ kind: "screenshot", content: Buffer.from("png"), mimeType: "image/png" }];
      const executor = new FlowExecutor({
        driver,
        reports: new FlowReportStore(root),
        sleep: async () => undefined,
        visionProvider: {
          identify: async () => ({ provider: "fake", model: "v1", confidence: 0.99, coordinateSpace: "viewport_css_px", candidates: [{ x: 10, y: 20 }] }),
        },
      });
      const baseStep = fixtureCase().steps[0]!;
      const result = await executor.execute({
        caseDefinition: {
          ...fixtureCase(),
          successAssertions: [],
          visual: { allowed: true, required: false, autoExecuteConfidence: 0.9 },
          retry: { maxAttemptsPerStep: 1, maxFlowRestarts: 0, visualMaxAttempts: 1 },
          steps: [options.verify === undefined ? baseStep : { ...baseStep, verify: options.verify }],
        },
        scriptVersion: "v001",
        inputs: { username: "fixture-user", password: "fixture-secret" },
        flowRunId: options.flowRunId,
      });
      const raw = await readFile(join(root, options.flowRunId, "visual", `${baseStep.id}-verification.json`), "utf8");
      return { root, status: result.status, verification: JSON.parse(raw) as Record<string, unknown> };
    }

    it("confirms the target state when the step verify assertion passes", async () => {
      const { status, verification } = await runVisualVerify({
        flowRunId: "flow-verify-passed",
        verify: { kind: "visible", locator: { kind: "css", selector: "#result" }, expected: true },
        assertionResult: { status: "passed" },
      });

      expect(verification.outcome).toBe("passed");
      expect(verification.targetStateConfirmed).toBe(true);
      expect(status).toBe("passed");
    });

    it("fails the step when the visual action does not produce the verified state", async () => {
      const { status, verification } = await runVisualVerify({
        flowRunId: "flow-verify-mismatch",
        verify: { kind: "visible", locator: { kind: "css", selector: "#result" }, expected: true },
        assertionResult: { status: "failed", error: { code: "ASSERTION_FAILED", message: "not visible" } },
      });

      expect(verification.outcome).toBe("mismatch");
      expect(verification.expectedState).toBe("true");
      expect(verification.actualState).toBe("ASSERTION_FAILED: not visible");
      expect(status).toBe("failed");
    });

    it("records unavailable without changing step status when the step declares no verify assertion", async () => {
      const { status, verification } = await runVisualVerify({
        flowRunId: "flow-verify-absent",
        assertionResult: { status: "passed" },
      });

      expect(verification.outcome).toBe("unavailable");
      expect(verification.targetStateConfirmed).toBeUndefined();
      expect(status).toBe("passed");
    });
  });
});
