import type { CliHarnessPort } from "./index.js";

function value(args: string[], flag: string): string | undefined { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; }

export async function runVisionCommand(harness: CliHarnessPort, args: string[]) {
  const flowRunId = args[1];
  if (args[0] === "visual-request" && flowRunId !== undefined) {
    const report = await harness.getFlowReport(flowRunId);
    if (report.status !== "visual_required" || report.visualRequest === undefined) throw new Error("VISUAL_REQUEST_NOT_FOUND");
    return { flowRunId, ...report.visualRequest };
  }
  if (args[0] === "submit-visual" && flowRunId !== undefined && harness.submitVisualCandidate !== undefined) {
    const stepId = value(args, "--step-id"); const candidateJson = value(args, "--candidate-json");
    if (stepId === undefined || candidateJson === undefined) throw new Error("usage: flow submit-visual <flow-run-id> --step-id <id> --candidate-json <json>");
    const confidence = value(args, "--confidence"); const reason = value(args, "--reason");
    return harness.submitVisualCandidate({ flowRunId, stepId, candidate: JSON.parse(candidateJson) as { x: number; y: number; kind?: "box" | "point"; width?: number; height?: number }, ...(confidence === undefined ? {} : { confidence: Number(confidence) }), ...(reason === undefined ? {} : { reason }), confirmed: args.includes("--confirmed") });
  }
  throw new Error("usage: flow visual-request <flow-run-id> | flow submit-visual <flow-run-id> --step-id <id> --candidate-json <json>");
}
