import type { ActionReq, AssertionReq, Locator } from "@ui-auto-agent/driver-contract";
import type { StepRef, TraceStep } from "./trace.js";

let stepCounter = 0;

export interface StepEvidence {
  screenshotRef?: string;
  snapshotRef?: string;
}

/**
 * 记录一次工具调用的 step。
 * begin 在调用开始时构造，end 在结束时产出 TraceStep。
 */
export class StepRecorder {
  readonly ref: StepRef;
  private readonly sessionId: string;
  private readonly tool: string;
  private readonly locator?: Locator;
  private readonly request?: ActionReq | AssertionReq;
  private readonly startTime: number;

  constructor(sessionId: string, tool: string, locator?: Locator, request?: ActionReq | AssertionReq) {
    this.sessionId = sessionId;
    this.tool = tool;
    if (locator !== undefined) this.locator = locator;
    if (request !== undefined) this.request = request;
    this.ref = `step-${++stepCounter}`;
    this.startTime = Date.now();
  }

  end(ok: boolean, errorCode?: string, evidence?: StepEvidence): TraceStep {
    const step: TraceStep = {
      ref: this.ref,
      sessionId: this.sessionId,
      tool: this.tool,
      ok,
      durationMs: Date.now() - this.startTime,
    };
    if (this.locator !== undefined) step.locator = this.locator;
    if (this.request !== undefined) step.request = this.request;
    if (errorCode !== undefined) step.errorCode = errorCode;
    if (evidence?.screenshotRef !== undefined) {
      step.screenshotRef = evidence.screenshotRef;
    }
    if (evidence?.snapshotRef !== undefined) {
      step.snapshotRef = evidence.snapshotRef;
    }
    return step;
  }
}
