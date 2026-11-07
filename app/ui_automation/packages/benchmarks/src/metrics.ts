/**
 * 基准指标 — 设计文档 §13
 * 口径：成功率、平均工具调用数、token 估算、耗时、错误恢复率、trace 完整率。
 */

export interface RunMetrics {
  taskId: string;
  success: boolean;
  /** 本次运行的工具调用次数 */
  toolCalls: number;
  /** token 估算（snapshot 树节点数 + 结果文本长度，粗略口径） */
  tokenEstimate: number;
  /** 端到端耗时（ms） */
  durationMs: number;
  /** 是否在运行中遭遇过可恢复错误（STALE_REF/NOT_FOUND）并最终成功 */
  recovered: boolean;
  /** trace 完整率（本次运行的 step 是否全部落 trace，0..1） */
  traceCompleteness: number;
}

export interface TaskAggregate {
  taskId: string;
  runs: number;
  successRate: number;
  avgToolCalls: number;
  avgToken: number;
  avgDurationMs: number;
  errorRecoveryRate: number;
  traceCompleteness: number;
}

/** 聚合多次运行 → 任务级指标 */
export function aggregate(taskId: string, runs: RunMetrics[]): TaskAggregate {
  const n = runs.length;
  const sum = (fn: (r: RunMetrics) => number): number =>
    runs.reduce((acc, r) => acc + fn(r), 0);

  const successes = runs.filter((r) => r.success);
  const recoveredRuns = runs.filter((r) => r.recovered);

  return {
    taskId,
    runs: n,
    successRate: n > 0 ? successes.length / n : 0,
    avgToolCalls: n > 0 ? sum((r) => r.toolCalls) / n : 0,
    avgToken: n > 0 ? sum((r) => r.tokenEstimate) / n : 0,
    avgDurationMs: n > 0 ? sum((r) => r.durationMs) / n : 0,
    errorRecoveryRate:
      recoveredRuns.length > 0
        ? recoveredRuns.filter((r) => r.success).length / recoveredRuns.length
        : 1,
    traceCompleteness: n > 0 ? sum((r) => r.traceCompleteness) / n : 1,
  };
}
