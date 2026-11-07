import { describe, expect, it, vi } from "vitest";
import { runCli, type CliHarnessPort } from "../src/index.js";

function facade(): CliHarnessPort {
  return {
    listCases: vi.fn(), validateCase: vi.fn(), createCase: vi.fn(), runFlow: vi.fn(),
    getFlowReport: vi.fn().mockResolvedValue({ flowRunId: "visual-flow", status: "visual_required", visualRequest: { stepId: "click", targetDescription: "Click", evidence: [{ kind: "screenshot", path: "visual/click.png" }] } }),
    submitVisualCandidate: vi.fn().mockResolvedValue({ status: "accepted" }),
  } as unknown as CliHarnessPort;
}

async function command(args: string[], harness = facade()) {
  const output: string[] = [];
  const exitCode = await runCli(args, { harness, write: (value) => output.push(value) });
  return { exitCode, result: JSON.parse(output.join("")), harness };
}

describe("CLI visual commands", () => {
  it("reads a visual request without executing adapter logic", async () => {
    await expect(command(["flow", "visual-request", "visual-flow"])).resolves.toMatchObject({ exitCode: 0, result: { flowRunId: "visual-flow", stepId: "click" } });
  });

  it("submits the full candidate evidence envelope", async () => {
    const result = await command(["flow", "submit-visual", "visual-flow", "--step-id", "click", "--candidate-json", '{"kind":"box","x":10,"y":20,"width":30,"height":40}', "--confidence", "0.97", "--reason", "visible target", "--confirmed"]);
    expect(result.exitCode).toBe(0);
    expect(result.harness.submitVisualCandidate).toHaveBeenCalledWith({ flowRunId: "visual-flow", stepId: "click", candidate: { kind: "box", x: 10, y: 20, width: 30, height: 40 }, confidence: 0.97, reason: "visible target", confirmed: true });
  });
});
