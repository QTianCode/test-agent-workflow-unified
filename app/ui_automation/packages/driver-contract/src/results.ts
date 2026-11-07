import type { Snapshot } from "./snapshot.js";

/** 命中的 ref + 当前有效 snapshotId（不新建版本，设计文档 §5.3） */
export interface HitRef {
  ref: string;
  snapshotId: string;
}

export interface ActionResult {
  hit?: HitRef;
  data?: Record<string, unknown>;
}

export interface SnapshotResult {
  snapshot: Snapshot;
}

export interface ScreenshotResult {
  imageContent: unknown; // MCP image content，M1 实现
  metadata: { width: number; height: number };
}

export interface ReadAttrResult {
  values: Record<string, string | null>;
}

export interface ReadTextResult {
  value: string;
}

export type ObservationResult =
  | SnapshotResult
  | ScreenshotResult
  | ReadAttrResult
  | ReadTextResult;

export interface AssertionResult {
  passed: boolean;
  actual?: string;
}

export interface LocateResult {
  hit?: HitRef;
  candidates?: HitRef[];
  candidateDetails?: LocatorCandidate[];
}

export interface LocatorCandidate {
  role?: string;
  name?: string;
  selector?: string;
  domPath?: string;
  ref?: HitRef;
}
