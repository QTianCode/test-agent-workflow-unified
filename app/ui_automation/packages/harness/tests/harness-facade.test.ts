import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FlowReportStore, HarnessFacade, type HarnessDriverPort } from "../src/index.js";

const workspaceRoot = resolve(import.meta.dirname, "../../..");

function passingDriver(): HarnessDriverPort {
  return {
    async createSession() { return { sessionId: "fixture-session" }; },
    async executeAction() { return { status: "passed", evidence: [] }; },
    async executeAssertion() { return { status: "passed", evidence: [] }; },
    async captureEvidence() { return []; },
    async closeSession() {},
  };
}

describe("HarnessFacade", () => {
  it("exposes case operations without adapter-specific types", async () => {
    const reportsRoot = await mkdtemp(join(tmpdir(), "harness-facade-"));
    const facade = new HarnessFacade({ workspaceRoot, driver: passingDriver(), reportsRoot });

    await expect(facade.listCases()).resolves.toMatchObject({ examples: expect.arrayContaining(["fixture-login"]) });
    await expect(facade.validateCase("fixture-login", "example")).resolves.toMatchObject({ name: "fixture-login" });
  });

  it("runs an example case and returns the persisted report", async () => {
    const reportsRoot = await mkdtemp(join(tmpdir(), "harness-facade-"));
    const reports = new FlowReportStore(reportsRoot);
    const facade = new HarnessFacade({ workspaceRoot, driver: passingDriver(), reports });

    const report = await facade.runFlow({
      caseName: "fixture-login",
      source: "example",
      flowRunId: "facade-flow",
      inputs: { username: "fixture-user", password: "fixture-secret" },
    });

    expect(report).toMatchObject({ schemaVersion: "flow-report.v2", flowRunId: "facade-flow", status: "passed" });
    await expect(facade.getFlowReport("facade-flow")).resolves.toEqual(report);
    expect(JSON.stringify(report)).not.toContain("fixture-secret");
  });

  it("rejects secret CSV before opening a session", async () => {
    const driver = passingDriver();
    const createSession = vi.spyOn(driver, "createSession");
    const facade = new HarnessFacade({ workspaceRoot, driver, reportsRoot: await mkdtemp(join(tmpdir(), "harness-secret-csv-")) });

    await expect(facade.runBatch({ caseName: "fixture-login", source: "example", csvText: "username,password\ndemouser,demopass\n", rejectSecretsInCsv: true })).rejects.toThrow("SECRET_INPUT_IN_CSV");
    expect(createSession).not.toHaveBeenCalled();
  });

  it("rejects copying raw CSV when it contains secret inputs", async () => {
    const reportsRoot = await mkdtemp(join(tmpdir(), "harness-copy-csv-"));
    const facade = new HarnessFacade({ workspaceRoot, driver: passingDriver(), reportsRoot, flowRunIdFactory: () => "unused" });
    await expect(facade.runBatch({ caseName: "fixture-login", source: "example", csvText: "username,password\ndemouser,fixture-secret\n", csvPath: "C:/private/users.csv", batchRunId: "copy-batch", copyInputArtifact: true })).rejects.toThrow("SECRET_INPUT_ARTIFACT_FORBIDDEN");
    await expect(readFile(join(reportsRoot, "copy-batch", "input.csv"), "utf8")).rejects.toThrow();
  });

  it("keeps failed and successful attempts under one request archive", async () => {
    const reportsRoot = await mkdtemp(join(tmpdir(), "harness-request-"));
    let call = 0;
    const driver: HarnessDriverPort = {
      async createSession() { return { sessionId: `session-${++call}` }; },
      async executeAction(session, _action) {
        if (session.sessionId === "session-1") return { status: "failed", evidence: [], error: { code: "NOT_ACTIONABLE", message: "first attempt" } };
        return { status: "passed", evidence: [] };
      },
      async executeAssertion() { return { status: "passed", evidence: [] }; },
      async captureEvidence() { return []; },
      async closeSession() {},
    };
    const facade = new HarnessFacade({ workspaceRoot, driver, reportsRoot });
    // 多 attempt 场景：每轮 flow 都延后收尾（deferFinish），最后统一 finishRequest 生成 analysis。
    const first = await facade.runFlow({ caseName: "fixture-login", source: "example", requestRunId: "request-flow", flowRunId: "flow-failed", inputs: { username: "u", password: "p" }, deferFinish: true });
    const second = await facade.runFlow({ caseName: "fixture-login", source: "example", requestRunId: "request-flow", flowRunId: "flow-passed", inputs: { username: "u", password: "p" }, deferFinish: true });
    await facade.finishRequest("request-flow", "passed");

    expect(first.status).toBe("failed");
    expect(second.status).toBe("passed");
    const requestRoot = join(reportsRoot, "fixture-login", "request-flow");
    await expect(stat(join(requestRoot, "evidence", "summary.json"))).resolves.toBeTruthy();
    // 人读入口收敛到 report/summary.* 与 report/detail.*,attempt 报告统一落 evidence/attempt-NNN/。
    await expect(stat(join(requestRoot, "report", "summary.md"))).resolves.toBeTruthy();
    await expect(stat(join(requestRoot, "report", "summary.html"))).resolves.toBeTruthy();
    await expect(stat(join(requestRoot, "report", "detail.md"))).resolves.toBeTruthy();
    await expect(stat(join(requestRoot, "report", "detail.html"))).resolves.toBeTruthy();
    await expect(stat(join(requestRoot, "evidence", "attempt-001", "report.json"))).resolves.toBeTruthy();
    await expect(stat(join(requestRoot, "evidence", "attempt-002", "report.json"))).resolves.toBeTruthy();
    // 整个请求只有一份 manifest,attempt 不再各自建一份。
    await expect(stat(join(requestRoot, "evidence", "attempt-001", "manifest.json"))).rejects.toThrow();
    const manifest = JSON.parse(await readFile(join(requestRoot, "manifest.json"), "utf8"));
    expect(manifest.artifacts.map((item: { path: string }) => item.path)).toEqual(
      expect.arrayContaining(["evidence/attempt-001/report.json", "evidence/attempt-002/report.json"]),
    );
    // caseName 曾被 attempt manifest 硬编码为字符串 "attempt"。
    expect(manifest.caseName).toBe("fixture-login");
    await expect(stat(join(reportsRoot, "flow-failed"))).rejects.toThrow();
    await expect(stat(join(reportsRoot, "flow-passed"))).rejects.toThrow();
    expect(await readdir(reportsRoot)).toEqual(["fixture-login"]);
  });
});
