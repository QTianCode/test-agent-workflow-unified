import type { Locator } from "@ui-auto-agent/driver-contract";
import type { ActionReq, AssertionReq } from "@ui-auto-agent/driver-contract";

/** step 引用标识 */
export type StepRef = string;

/**
 * 单个 trace step — 设计文档 §9
 * 每次 Action/Assertion 自动记录；失败时挂 screenshot/snapshot 证据（走资源 URI，不塞大对象）。
 */
export interface TraceStep {
  ref: StepRef;
  sessionId: string;
  tool: string;
  locator?: Locator;
  request?: ActionReq | AssertionReq;
  ok: boolean;
  errorCode?: string;
  durationMs: number;
  screenshotRef?: string;
  snapshotRef?: string;
  redacted?: boolean;
}

/** 会话完整 trace */
export interface SessionTrace {
  sessionId: string;
  steps: TraceStep[];
}
