import type { TraceStep, SessionTrace } from "./trace.js";

export interface TraceStore {
  append(step: TraceStep): void;
  get(sessionId: string): TraceStep[];
  getTrace(sessionId: string, range?: { from?: number; to?: number }): TraceStep[];
  setRedactor(fn: (step: TraceStep) => TraceStep): void;
  exportJson(sessionId: string): string;
  close(sessionId: string): void;
  /** 存储失败时的截图证据（走资源 URI，不塞 JSON） */
  storeScreenshot(ref: string, buffer: Buffer): void;
  getScreenshot(ref: string): Buffer | undefined;
}

/**
 * 内存 trace 存储 — 设计文档 §9
 * M1 单进程内存态，会话关闭时清空。get_trace 查询工具属 M1.1。
 * 失败截图按 `trace://{sessionId}/{stepRef}/screenshot` 索引，随会话关闭清理。
 */
export class InMemoryTraceStore implements TraceStore {
  private readonly stepsBySession = new Map<string, TraceStep[]>();
  private readonly screenshots = new Map<string, Buffer>();
  private redactor: ((step: TraceStep) => TraceStep) | undefined;

  append(step: TraceStep): void {
    const stored = this.redactor?.(step) ?? step;
    const steps = this.stepsBySession.get(stored.sessionId) ?? [];
    steps.push(stored);
    this.stepsBySession.set(stored.sessionId, steps);
  }

  get(sessionId: string): TraceStep[] {
    return this.stepsBySession.get(sessionId) ?? [];
  }

  getTrace(sessionId: string, range: { from?: number; to?: number } = {}): TraceStep[] {
    const from = Math.max(0, range.from ?? 0);
    const to = range.to === undefined ? undefined : Math.max(from, range.to);
    return this.get(sessionId).slice(from, to);
  }

  setRedactor(fn: (step: TraceStep) => TraceStep): void {
    this.redactor = fn;
  }

  exportJson(sessionId: string): string {
    const trace: SessionTrace = { sessionId, steps: this.get(sessionId) };
    return JSON.stringify(trace, null, 2);
  }

  storeScreenshot(ref: string, buffer: Buffer): void {
    this.screenshots.set(ref, buffer);
  }

  getScreenshot(ref: string): Buffer | undefined {
    return this.screenshots.get(ref);
  }

  close(sessionId: string): void {
    this.stepsBySession.delete(sessionId);
    const prefix = `trace://${sessionId}/`;
    for (const key of [...this.screenshots.keys()]) {
      if (key.startsWith(prefix)) this.screenshots.delete(key);
    }
  }
}
