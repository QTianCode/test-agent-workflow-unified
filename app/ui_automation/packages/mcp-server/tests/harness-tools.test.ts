import { describe, expect, it, vi } from "vitest";
import {
  handleCreateHarnessCase,
  handleGetHarnessCase,
  handleGetHarnessFlowReport,
  handleGetFeatureMenu,
  handleListHarnessCases,
  handleStartHarnessFlow,
  handleValidateHarnessCase,
  type HandlerContext,
} from "../src/handlers.js";

function contextWithHarness(harness: HandlerContext["harness"]): HandlerContext {
  return { harness, workspaceRoot: process.cwd() } as HandlerContext;
}

describe("MCP Harness adapter", () => {
  it("delegates case operations to the injected Harness facade", async () => {
    const harness = {
      listCases: vi.fn().mockResolvedValue({ templates: ["blank-case"], examples: ["fixture-login"], cases: [] }),
      validateCase: vi.fn().mockResolvedValue({ name: "fixture-login" }),
      createCase: vi.fn().mockResolvedValue({ name: "login-copy" }),
      runFlow: vi.fn(),
      getFlowReport: vi.fn(),
    };
    const ctx = contextWithHarness(harness);

    await expect(handleListHarnessCases(ctx, {})).resolves.toMatchObject({ ok: true, data: { examples: ["fixture-login"] } });
    await expect(handleGetHarnessCase(ctx, { case_name: "fixture-login", source: "example" })).resolves.toMatchObject({ ok: true, data: { name: "fixture-login" } });
    await expect(handleValidateHarnessCase(ctx, { case_name: "fixture-login", source: "example" })).resolves.toMatchObject({ ok: true, data: { name: "fixture-login" } });
    await expect(handleCreateHarnessCase(ctx, { template_name: "blank-case", case_name: "login-copy" })).resolves.toMatchObject({ ok: true, data: { name: "login-copy" } });

    expect(harness.validateCase).toHaveBeenCalledTimes(2);
    expect(harness.createCase).toHaveBeenCalledWith("blank-case", "login-copy");
  });

  it("returns the same flow report produced by Harness", async () => {
    const report = { schemaVersion: "flow-report.v2", flowRunId: "flow-1", status: "passed" };
    const harness = {
      listCases: vi.fn(),
      validateCase: vi.fn(),
      createCase: vi.fn(),
      runFlow: vi.fn().mockResolvedValue(report),
      getFlowReport: vi.fn().mockResolvedValue(report),
    };
    const ctx = contextWithHarness(harness);

    await expect(handleStartHarnessFlow(ctx, {
      case_name: "fixture-login",
      source: "example",
      flow_run_id: "flow-1",
      inputs: { username: "fixture-user", password: "fixture-secret" },
    })).resolves.toEqual({ ok: true, data: report });
    await expect(handleGetHarnessFlowReport(ctx, { flow_run_id: "flow-1" })).resolves.toEqual({ ok: true, data: report });
    expect(harness.runFlow).toHaveBeenCalledWith({
      caseName: "fixture-login",
      source: "example",
      flowRunId: "flow-1",
      inputs: { username: "fixture-user", password: "fixture-secret" },
    });
  });

  it("returns a user-facing feature menu after capability discovery", async () => {
    const harness = {
      listCases: vi.fn().mockResolvedValue({ templates: ["blank-case"], examples: ["fixture-login"], cases: [] }),
      validateCase: vi.fn(),
      createCase: vi.fn(),
      runFlow: vi.fn(),
      getFlowReport: vi.fn(),
      runBatch: vi.fn(),
      submitVisualCandidate: vi.fn(),
      resumeFlow: vi.fn(),
    };
    const ctx = {
      ...contextWithHarness(harness),
      workspaceRoot: "internal-ui-automation",
      driver: { capabilities: { core: ["click"], extensions: [], supportedLocatorKinds: ["ref"] } },
    } as unknown as HandlerContext;

    const result = await handleGetFeatureMenu(ctx, {});
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({
      ok: true,
      data: {
        schemaVersion: "feature-menu.v1",
        environment: expect.objectContaining({
          workspaceRoot: "internal-ui-automation",
          checkedPaths: expect.any(Object),
        }),
        features: expect.arrayContaining([expect.objectContaining({ id: "run_case" })]),
      },
    });
  });
});
