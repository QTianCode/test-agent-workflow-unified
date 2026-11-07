import type { Target } from "./platform-contract.js";
export type SemanticTargetDescription = { platform: Target["kind"]; description: string; candidateKinds: Array<"dom" | "box" | "point"> };
export function buildTargetDescription(target: Target): SemanticTargetDescription {
  if (target.kind === "visual") return { platform: "visual", description: target.description, candidateKinds: target.candidateKinds };
  return { platform: target.kind, description: target.locator.value, candidateKinds: ["dom"] };
}
export type UnifiedCandidate = { source: "dom" | "vision" | "agent"; confidence: number; value: unknown; reason?: string; evidence?: string };
export function mergeCandidates(...groups: UnifiedCandidate[][]): UnifiedCandidate[] { return groups.flat().sort((left, right) => right.confidence - left.confidence); }
