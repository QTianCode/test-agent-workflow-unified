import { describe, expect, it } from "vitest";
import { FlowRun, FlowRunError, type HarnessDriverPort } from "../src/index.js";

describe("FlowRun", () => {
  it("moves from created to running and one terminal state", () => {
    const run = new FlowRun({ id: "flow-1", caseName: "fixture-login", scriptVersion: "v001" });

    expect(run.status).toBe("created");
    run.start("2026-08-19T10:00:00.000Z");
    expect(run.status).toBe("running");
    run.finish("passed", "2026-08-19T10:00:01.000Z");
    expect(run.snapshot()).toMatchObject({ status: "passed", startedAt: expect.any(String), finishedAt: expect.any(String) });
  });

  it("rejects invalid transitions and cannot restart a terminal run", () => {
    const run = new FlowRun({ id: "flow-2", caseName: "fixture-login", scriptVersion: "v001" });

    expect(() => run.finish("failed")).toThrow(FlowRunError);
    run.start();
    expect(() => run.start()).toThrow("cannot start");
    run.finish("blocked");
    expect(() => run.start()).toThrow("cannot start");
    expect(() => run.finish("passed")).toThrow("cannot finish");
  });

  it("defines a protocol-neutral driver port", () => {
    const driver: HarnessDriverPort = {
      createSession: async () => ({ sessionId: "session-1" }),
      executeAction: async () => ({ status: "passed", evidence: [] }),
      executeAssertion: async () => ({ status: "passed", evidence: [] }),
      captureEvidence: async () => [],
      closeSession: async () => undefined,
    };

    expect(Object.keys(driver)).toEqual([
      "createSession",
      "executeAction",
      "executeAssertion",
      "captureEvidence",
      "closeSession",
    ]);
  });
});
