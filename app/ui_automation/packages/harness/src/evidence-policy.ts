import type { EvidencePolicy } from "./case-schema.js";

export const EVIDENCE_EVENTS = ["failure", "navigation", "frame-resolution", "case-authoring", "success"] as const;
export const EVIDENCE_ARTIFACTS = ["snapshot", "screenshot", "console", "network-summary", "frame-diagnostic"] as const;
export type EvidenceEvent = (typeof EVIDENCE_EVENTS)[number];
export type EvidenceArtifact = (typeof EVIDENCE_ARTIFACTS)[number];
export type EvidenceTrigger = EvidenceEvent;
export type ResolvedEvidencePolicy = { on: EvidenceEvent[]; include: EvidenceArtifact[] };
export type EvidenceManifestEntry = { stepId: string; source: string; category: EvidenceArtifact; redacted: boolean };
export function summarizeFrameEvidence(diagnostic: Record<string, unknown>): Record<string, unknown> {
  const redact = (value: unknown): unknown => typeof value === "string"
    ? value.replace(/(?:password|token|authorization|cookie|secret)\s*[:=]\s*[^\s]+/gi, "$1=[REDACTED]").replace(/https?:\/\/[^\s"']+/gi, "[URL_REDACTED]")
    : value;
  const consoleEntries = Array.isArray(diagnostic.console) ? diagnostic.console.map((item) => {
    const entry = item as Record<string, unknown>;
    return { ...(typeof entry.type === "string" ? { type: entry.type } : {}), text: redact(entry.text) };
  }) : [];
  return {
    ...(diagnostic.target === undefined ? {} : { target: diagnostic.target }),
    console: consoleEntries,
    pageErrors: Array.isArray(diagnostic.pageErrors) ? diagnostic.pageErrors.map(redact) : [],
    networkSummary: {
      failedRequests: Array.isArray(diagnostic.failedRequests) ? diagnostic.failedRequests.length : 0,
      recentErrorResponses: Array.isArray(diagnostic.recentResponses) ? diagnostic.recentResponses.length : 0,
    },
    redacted: true,
  };
}

export const DEFAULT_EVIDENCE_POLICY: ResolvedEvidencePolicy = {
  on: ["failure", "frame-resolution"],
  include: ["snapshot", "screenshot", "console", "network-summary"],
};

export function mergeEvidencePolicy(base: EvidencePolicy | ResolvedEvidencePolicy | undefined, local: EvidencePolicy | undefined): ResolvedEvidencePolicy {
  const fallback = base ?? DEFAULT_EVIDENCE_POLICY;
  return {
    on: [...(local?.on ?? fallback.on ?? DEFAULT_EVIDENCE_POLICY.on)] as EvidenceEvent[],
    include: [...(local?.include ?? fallback.include ?? DEFAULT_EVIDENCE_POLICY.include)] as EvidenceArtifact[],
  };
}

/**
 * 是否为该触发点采集证据。`success` 需要 case 显式声明才会开启——
 * 成功路径每步截图会迅速占满磁盘,但关键步骤留证是可选的。
 */
export function shouldCaptureEvidence(policy: ResolvedEvidencePolicy, trigger: EvidenceTrigger): boolean {
  return policy.on.includes(trigger);
}

export function selectEvidenceArtifacts(policy: ResolvedEvidencePolicy, artifacts: readonly string[]): EvidenceArtifact[] {
  const requested = new Set(policy.include);
  return artifacts.filter((item): item is EvidenceArtifact => requested.has(item as EvidenceArtifact) && (EVIDENCE_ARTIFACTS as readonly string[]).includes(item));
}

export function toEvidenceManifestEntry(input: { stepId: string; source: string; category: EvidenceArtifact; redacted?: boolean }): EvidenceManifestEntry {
  return { stepId: input.stepId, source: input.source, category: input.category, redacted: input.redacted ?? false };
}
