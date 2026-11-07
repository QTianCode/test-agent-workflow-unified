import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuthStore,
  FlowExecutor,
  FlowReportStore,
  type AuthProfileRecord,
  type CaseDefinition,
  type HarnessDriverPort,
  type HarnessSession,
  type StorageState,
} from "../src/index.js";

const roots: string[] = [];

function sampleState(): StorageState {
  return {
    cookies: [{ name: "token", value: "tok-123", domain: "site.test", path: "/", expires: 1893456000, httpOnly: true, secure: true, sameSite: "Lax" }],
    origins: [{ origin: "https://site.test", localStorage: [] }],
  };
}

function profileRecord(overrides: Partial<AuthProfileRecord> = {}): AuthProfileRecord {
  return {
    profile: "site-test",
    origins: ["https://site.test"],
    account: "13800000000",
    capturedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    state: sampleState(),
    ...overrides,
  };
}

async function makeAuthStore(): Promise<AuthStore> {
  const root = await mkdtemp(join(tmpdir(), "auth-reuse-"));
  roots.push(root);
  return new AuthStore(root);
}

function authCase(): CaseDefinition {
  return {
    schemaVersion: "case.v1",
    name: "fixture-auth",
    title: "Auth reuse fixture",
    description: "login then query",
    platform: "web",
    driver: { kind: "playwright", browser: "chromium" },
    entry: { url: "https://site.test/login" },
    requiredInputs: [
      { name: "phone", secret: false, required: true },
      { name: "password", secret: true, required: true },
    ],
    successAssertions: [],
    auth: {
      profile: "site-test",
      origins: ["https://site.test"],
      verify: { kind: "url", expected: "https://site.test/home", match: "contains" },
      landingUrl: "https://site.test/home",
      accountInput: "phone",
    },
    status: "active",
    steps: [
      { id: "fill-phone", title: "Phone", annotation: "输入手机号", records: ["status"], action: { kind: "type", value: { kind: "input", name: "phone" } }, phase: "auth" },
      { id: "fill-password", title: "Password", annotation: "输入密码", records: ["status"], action: { kind: "type", value: { kind: "input", name: "password", secret: true } }, phase: "auth" },
      { id: "submit", title: "Submit", annotation: "提交登录", records: ["status"], action: { kind: "click" }, phase: "auth" },
      { id: "query", title: "Query", annotation: "业务查询", records: ["status"], action: { kind: "click" } },
    ],
  };
}

type CreateCall = { startUrl?: string | undefined; storageState?: StorageState | undefined };

function authDriver(events: string[], createCalls: CreateCall[], options: { verifyPasses?: boolean; assertion?: (assertion: Record<string, unknown>) => { status: "passed" | "failed"; error?: { code: string; message: string } } } = {}) {
  const captured: StorageState[] = [];
  const driver: HarnessDriverPort = {
    createSession: async (sessionOptions) => {
      events.push("create");
      createCalls.push({ startUrl: sessionOptions?.startUrl, storageState: sessionOptions?.storageState });
      return { sessionId: `session-${createCalls.length}` };
    },
    executeAction: async (_session: HarnessSession, action: Record<string, unknown>) => {
      events.push(`action:${action.kind as string}`);
      return { status: "passed", evidence: [] };
    },
    executeAssertion: async (_session: HarnessSession, assertion: Record<string, unknown>) => {
      events.push(`assert:${assertion.kind as string}`);
      if (options.assertion !== undefined) {
        const outcome = options.assertion(assertion);
        return { status: outcome.status, evidence: [], ...(outcome.error === undefined ? {} : { error: outcome.error }) };
      }
      return { status: options.verifyPasses === false ? "failed" : "passed", evidence: [] };
    },
    captureEvidence: async () => [],
    saveStorageState: async () => { captured.push(sampleState()); return sampleState(); },
    closeSession: async () => { events.push("close"); },
  };
  return { driver, captured };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("FlowExecutor auth reuse", () => {
  it("skips auth steps and navigates to the landing URL when a valid profile verifies", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const authStore = await makeAuthStore();
    await authStore.save(profileRecord());
    const events: string[] = [];
    const createCalls: CreateCall[] = [];
    const { driver } = authDriver(events, createCalls, { verifyPasses: true });
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), authStore });

    const report = await executor.execute({
      caseDefinition: authCase(),
      scriptVersion: "v001",
      inputs: { phone: "13800000000", password: "pw" },
      flowRunId: "flow-reuse",
    });

    expect(report.status).toBe("passed");
    // 注入登录态 → verify 断言 → 只跑业务步骤
    expect(createCalls[0]).toMatchObject({ startUrl: "https://site.test/home" });
    expect(createCalls[0]?.storageState?.cookies[0]?.name).toBe("token");
    expect(report.steps.map((step) => step.id)).toEqual(["query"]);
    expect(report.auth).toMatchObject({ profile: "site-test", mode: "reused", skippedStepIds: ["fill-phone", "fill-password", "submit"] });
    expect(report.auth?.captured).toBeUndefined();
  });

  it("falls back to full login when the verify assertion fails and invalidates the profile", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const authStore = await makeAuthStore();
    await authStore.save(profileRecord());
    const events: string[] = [];
    const createCalls: CreateCall[] = [];
    const { driver } = authDriver(events, createCalls, {
      assertion: (assertion) => assertion.kind === "url" ? { status: "failed", error: { code: "ASSERTION_FAILED", message: "still on login" } } : { status: "passed" },
    });
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), authStore });

    const report = await executor.execute({
      caseDefinition: authCase(),
      scriptVersion: "v001",
      inputs: { phone: "13800000000", password: "pw" },
      flowRunId: "flow-fallback",
    });

    expect(report.status).toBe("passed");
    // 第一次注入失败后关闭，第二次从 entry 全量登录；登录成功后捕获新态
    expect(createCalls).toHaveLength(2);
    expect(createCalls[0]?.storageState).toBeDefined();
    expect(createCalls[1]).toMatchObject({ startUrl: "https://site.test/login" });
    expect(report.steps.map((step) => step.id)).toEqual(["fill-phone", "fill-password", "submit", "query"]);
    expect(report.auth).toMatchObject({ mode: "fallback", reason: "verify-failed", captured: true });
    // 旧 profile 被作废后由本次登录重新捕获
    const reloaded = await authStore.load("site-test");
    expect(reloaded?.capturedBy).toBe("fixture-auth");
  });

  it("falls back when the profile is expired without ever injecting state", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const authStore = await makeAuthStore();
    await authStore.save(profileRecord({ expiresAt: new Date(Date.now() - 1000).toISOString() }));
    const events: string[] = [];
    const createCalls: CreateCall[] = [];
    const { driver } = authDriver(events, createCalls);
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), authStore });

    const report = await executor.execute({
      caseDefinition: authCase(),
      scriptVersion: "v001",
      inputs: { phone: "13800000000", password: "pw" },
      flowRunId: "flow-expired",
    });

    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]).toEqual({ startUrl: "https://site.test/login" });
    expect(report.auth).toMatchObject({ mode: "fallback", reason: "expired", captured: true });
    expect(report.steps.map((step) => step.id)).toEqual(["fill-phone", "fill-password", "submit", "query"]);
  });

  it("falls back when the account input does not match the captured account", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const authStore = await makeAuthStore();
    await authStore.save(profileRecord());
    const events: string[] = [];
    const createCalls: CreateCall[] = [];
    const { driver } = authDriver(events, createCalls);
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), authStore });

    const report = await executor.execute({
      caseDefinition: authCase(),
      scriptVersion: "v001",
      inputs: { phone: "13999999999", password: "pw" },
      flowRunId: "flow-account",
    });

    expect(createCalls[0]).toEqual({ startUrl: "https://site.test/login" });
    expect(report.auth).toMatchObject({ mode: "fallback", reason: "account-mismatch" });
  });

  it("forces full login in fresh mode and refreshes the profile", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const authStore = await makeAuthStore();
    const events: string[] = [];
    const createCalls: CreateCall[] = [];
    const { driver } = authDriver(events, createCalls);
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), authStore });
    const definition = { ...authCase(), auth: { ...authCase().auth!, mode: "fresh" as const } };

    const report = await executor.execute({
      caseDefinition: definition,
      scriptVersion: "v001",
      inputs: { phone: "13800000000", password: "pw" },
      flowRunId: "flow-fresh",
    });

    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]).toEqual({ startUrl: "https://site.test/login" });
    expect(report.auth).toMatchObject({ mode: "fresh", captured: true });
    expect(await authStore.load("site-test")).toBeDefined();
  });

  it("requires auth-only inputs again when reuse cannot hit", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const authStore = await makeAuthStore();
    // 无 profile：复用必然回退，密码必须提供。
    const events: string[] = [];
    const { driver } = authDriver(events, []);
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), authStore });

    await expect(executor.execute({
      caseDefinition: authCase(),
      scriptVersion: "v001",
      inputs: { phone: "13800000000" },
      flowRunId: "flow-missing",
    })).rejects.toMatchObject({ code: "MISSING_INPUT" });
  });

  it("keeps legacy behavior untouched for cases without an auth block", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const events: string[] = [];
    const createCalls: CreateCall[] = [];
    const { driver } = authDriver(events, createCalls);
    const legacy: CaseDefinition = { ...authCase(), auth: undefined, steps: authCase().steps.map(({ phase: _phase, ...step }) => step) };
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root) });

    const report = await executor.execute({
      caseDefinition: legacy,
      scriptVersion: "v001",
      inputs: { phone: "13800000000", password: "pw" },
      flowRunId: "flow-legacy",
    });

    expect(report.status).toBe("passed");
    expect(report.auth).toBeUndefined();
    expect(report.steps).toHaveLength(4);
    expect(createCalls[0]).toEqual({ startUrl: "https://site.test/login" });
  });

  it("rebuilds restarted sessions with the injected state on the reuse path", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const authStore = await makeAuthStore();
    await authStore.save(profileRecord());
    const createCalls: CreateCall[] = [];
    let queryAttempts = 0;
    const { driver } = authDriver([], createCalls, { verifyPasses: true });
    driver.executeAction = async (_session, action) => {
      if (action.kind === "click") {
        queryAttempts += 1;
        if (queryAttempts <= 2) return { status: "failed", evidence: [], error: { code: "STALE_REF", message: "stale" } };
      }
      return { status: "passed", evidence: [] };
    };
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), authStore, sleep: async () => undefined });
    const definition = { ...authCase(), retry: { maxAttemptsPerStep: 2, maxFlowRestarts: 1, visualMaxAttempts: 1 } };

    const report = await executor.execute({
      caseDefinition: definition,
      scriptVersion: "v001",
      inputs: { phone: "13800000000", password: "pw" },
      flowRunId: "flow-restart",
    });

    expect(report.status).toBe("passed");
    expect(createCalls).toHaveLength(2);
    // 两次重建都带注入态并落登录后入口
    expect(createCalls[1]).toMatchObject({ startUrl: "https://site.test/home" });
    expect(createCalls[1]?.storageState).toBeDefined();
  });

  it("never leaks storage state values into reports", async () => {
    const root = await mkdtemp(join(tmpdir(), "report-")); roots.push(root);
    const authStore = await makeAuthStore();
    await authStore.save(profileRecord());
    const events: string[] = [];
    const { driver } = authDriver(events, [], { verifyPasses: true });
    const executor = new FlowExecutor({ driver, reports: new FlowReportStore(root), authStore });

    await executor.execute({
      caseDefinition: authCase(),
      scriptVersion: "v001",
      inputs: { phone: "13800000000", password: "pw" },
      flowRunId: "flow-leak",
    });

    const json = await readFile(join(root, "flow-leak", "report.json"), "utf8");
    expect(json).not.toContain("tok-123");
    expect(json).not.toContain("pw");
  });
});
