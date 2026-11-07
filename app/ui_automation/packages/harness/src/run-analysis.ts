import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ATTRIBUTION_LABEL, classifyFailure, type FailureAttribution, type FlowReport } from "./flow-report.js";
import type { RequestSummary } from "./request-archive.js";

/**
 * 与同 case 上一次运行的对比。归档目录本身就是 `<caseName>/<runId>`,
 * 同 case 的历史就在隔壁目录,因此这份对比几乎是零成本的。
 */
export type RunComparison = {
  /** 上一次运行的 runId。首次运行时缺省。 */
  previousRunId?: string;
  previousStatus?: RequestSummary["status"];
  /** regression=上次过这次不过；fixed=上次不过这次过；stable/still-failing=状态未变。 */
  verdict: "first-run" | "stable" | "regression" | "fixed" | "still-failing";
  /** 相对上次的耗时变化百分比,正数表示变慢。 */
  durationDeltaPercent?: number;
};

/** 该 case 最近若干次运行的稳定性。用于判断是否该标记 unstable。 */
export type StabilityMetrics = {
  /** 参与统计的历史运行数（含本次）。 */
  sampleSize: number;
  passed: number;
  /** 通过率,0-1,保留两位小数。 */
  passRate: number;
  /** 平均每次运行的步骤重试总次数。持续 >0 说明 case 脆弱。 */
  averageRetries: number;
};

export type RunAnalysis = {
  schemaVersion: "run-analysis.v1";
  requestRunId: string;
  caseName: string;
  status: RequestSummary["status"];
  /** 失败归因。通过时为 undefined。 */
  attribution?: FailureAttribution;
  attributionLabel?: string;
  /** 失败步骤定位,便于不打开 flow report 就知道断在哪。 */
  failedStep?: { index: number; id: string; title: string; code: string };
  comparison: RunComparison;
  stability?: StabilityMetrics;
  /** 环境指纹。「上周能过这周不行」经常是浏览器或依赖升级导致的。 */
  environment: { browser?: string; platform: string; nodeVersion: string; scriptVersion?: string };
};

/** 统计一次 flow 里所有步骤的重试次数之和。 */
export function countRetries(report: FlowReport | undefined): number {
  if (report === undefined) return 0;
  return report.steps.reduce((total, step) => total + (step.attempts?.length ?? 0), 0);
}

function verdictOf(current: RequestSummary["status"], previous: RequestSummary["status"] | undefined): RunComparison["verdict"] {
  if (previous === undefined) return "first-run";
  const nowOk = current === "passed";
  const wasOk = previous === "passed";
  if (nowOk && wasOk) return "stable";
  if (nowOk && !wasOk) return "fixed";
  if (!nowOk && wasOk) return "regression";
  return "still-failing";
}

/**
 * 读取同 case 下早于本次运行的历史 summary,按时间倒序（最近的在前）。
 *
 * 不能用目录名排序：`<YYYYMMDD-HHmm>-<model>-<hash6>` 在同一分钟内只差随机
 * hash,字典序与时间序无关。一律以 summary.startedAt 为准。
 */
export async function readRunHistory(options: {
  reportsRoot: string;
  caseName: string;
  currentRunId: string;
  /** 只统计早于该时刻开始的运行。缺省表示不限制。 */
  before?: string;
  limit?: number;
}): Promise<Array<{ runId: string; summary: RequestSummary }>> {
  const caseDir = resolve(options.reportsRoot, options.caseName);
  const entries = await readdir(caseDir, { withFileTypes: true }).catch(() => []);
  const cutoff = options.before === undefined ? undefined : Date.parse(options.before);
  const loaded: Array<{ runId: string; summary: RequestSummary; startedAt: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === options.currentRunId) continue;
    try {
      const runRoot = join(caseDir, entry.name);
      // v2 起 summary 落在 evidence/summary.json;回落在旧结构的 execution/summary.json,
      // 保证存量历史目录仍参与稳定性统计。
      let raw: string;
      try {
        raw = await readFile(join(runRoot, "evidence", "summary.json"), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
        raw = await readFile(join(runRoot, "execution", "summary.json"), "utf8");
      }
      const summary = JSON.parse(raw) as RequestSummary;
      const startedAt = Date.parse(summary.startedAt);
      if (!Number.isFinite(startedAt)) continue;
      if (cutoff !== undefined && Number.isFinite(cutoff) && startedAt >= cutoff) continue;
      loaded.push({ runId: entry.name, summary, startedAt });
    } catch { /* 缺少或损坏的历史归档不参与统计 */ }
  }
  return loaded
    .sort((left, right) => right.startedAt - left.startedAt)
    .slice(0, options.limit ?? 10)
    .map(({ runId, summary }) => ({ runId, summary }));
}

/**
 * 汇总一次请求的结论：归因、与上次的对比、稳定性、环境指纹。
 * history 由 readRunHistory 提供,按时间倒序（最近的在前）。
 */
export function buildRunAnalysis(input: {
  summary: RequestSummary;
  report?: FlowReport;
  history: Array<{ runId: string; summary: RequestSummary }>;
  nodeVersion?: string;
}): RunAnalysis {
  const { summary, report } = input;
  const previous = input.history[0];
  const failure = report?.failureSummary;
  const attribution = summary.status === "passed"
    ? undefined
    : failure?.attribution ?? classifyFailure(failure?.code ?? report?.error?.code);

  const comparison: RunComparison = {
    ...(previous === undefined ? {} : { previousRunId: previous.runId, previousStatus: previous.summary.status }),
    verdict: verdictOf(summary.status, previous?.summary.status),
  };
  const previousDuration = previous?.summary.durationMs;
  if (previousDuration !== undefined && previousDuration > 0 && summary.durationMs !== undefined) {
    comparison.durationDeltaPercent = Math.round(((summary.durationMs - previousDuration) / previousDuration) * 100);
  }

  // 稳定性含本次运行：只看历史会漏掉当次结果,连续失败的 case 要能立刻反映出来。
  const samples = [summary, ...input.history.map((item) => item.summary)];
  const passed = samples.filter((item) => item.status === "passed").length;
  const stability: StabilityMetrics = {
    sampleSize: samples.length,
    passed,
    passRate: Math.round((passed / samples.length) * 100) / 100,
    averageRetries: Math.round((countRetries(report) / samples.length) * 100) / 100,
  };

  return {
    schemaVersion: "run-analysis.v1",
    requestRunId: summary.requestRunId,
    caseName: summary.caseName,
    status: summary.status,
    ...(attribution === undefined ? {} : { attribution, attributionLabel: ATTRIBUTION_LABEL[attribution] }),
    ...(failure === undefined ? {} : { failedStep: { index: failure.stepIndex, id: failure.stepId, title: failure.title, code: failure.code } }),
    comparison,
    stability,
    environment: {
      ...(report?.driver.browser === undefined ? {} : { browser: report.driver.browser }),
      platform: process.platform,
      nodeVersion: input.nodeVersion ?? process.version,
      ...(report?.scriptVersion === undefined ? {} : { scriptVersion: report.scriptVersion }),
    },
  };
}

/**
 * 探索记录：本次运行中「试过但没成」的步骤。
 *
 * 这是最容易丢失的信息——重试成功后 attempts 只留在 flow report 深处,
 * 而「哪个 locator 反复失败」恰恰决定了下次该怎么改 case。
 */
export type ExplorationRecord = {
  schemaVersion: "exploration.v1";
  requestRunId: string;
  caseName: string;
  /** 发生过失败尝试的步骤,按执行顺序。全程一次过时为空数组。 */
  struggles: Array<{
    stepIndex: number;
    stepId: string;
    title: string;
    /** 该步实际使用的定位方式,失败原因大多与它相关。 */
    target?: string;
    locatorKind?: string;
    attemptCount: number;
    /** 最终是否通过。true 表示靠重试救回来了。 */
    recovered: boolean;
    failures: Array<{ attempt: number; code: string; outcome: string; reason: string }>;
  }>;
  /** 耗时最长的步骤,用于定位优化入口。 */
  slowestSteps: Array<{ stepId: string; title: string; durationMs: number }>;
};

/** 从 flow report 提取探索记录。无 report 时返回 undefined。 */
export function buildExplorationRecord(input: { summary: RequestSummary; report: FlowReport | undefined }): ExplorationRecord | undefined {
  const { report } = input;
  if (report === undefined) return undefined;
  const struggles: ExplorationRecord["struggles"] = [];
  report.steps.forEach((step, index) => {
    if (step.attempts === undefined || step.attempts.length === 0) return;
    struggles.push({
      stepIndex: index + 1,
      stepId: step.id,
      title: step.title,
      ...(step.action?.target === undefined ? {} : { target: step.action.target }),
      ...(step.action?.locatorKind === undefined ? {} : { locatorKind: step.action.locatorKind }),
      attemptCount: step.attempts.length + 1,
      recovered: step.status === "passed",
      failures: step.attempts.map((item) => ({ attempt: item.attempt, code: item.code, outcome: item.outcome, reason: item.reason })),
    });
  });
  const slowestSteps = report.steps
    .filter((step): step is FlowReport["steps"][number] & { durationMs: number } => step.durationMs !== undefined)
    .sort((left, right) => right.durationMs - left.durationMs)
    .slice(0, 3)
    .map((step) => ({ stepId: step.id, title: step.title, durationMs: step.durationMs }));
  return {
    schemaVersion: "exploration.v1",
    requestRunId: input.summary.requestRunId,
    caseName: input.summary.caseName,
    struggles,
    slowestSteps,
  };
}

export const VERDICT_LABEL: Record<RunComparison["verdict"], string> = {
  "first-run": "首次运行",
  stable: "持续通过",
  regression: "回归（上次通过）",
  fixed: "已修复（上次失败）",
  "still-failing": "持续失败",
};

/** analysis/summary.md 的正文。人读入口,回答「这次运行意味着什么」。 */
export function renderAnalysisMarkdown(analysis: RunAnalysis): string {
  const lines = [
    `# 结论 — ${analysis.caseName}`,
    "",
    `- 判定：**${VERDICT_LABEL[analysis.comparison.verdict]}**`,
  ];
  if (analysis.attributionLabel !== undefined) lines.push(`- 归因：**${analysis.attributionLabel}**`);
  if (analysis.failedStep !== undefined) {
    lines.push(`- 失败步骤：第 ${analysis.failedStep.index} 步「${analysis.failedStep.title}」\`${analysis.failedStep.code}\``);
  }
  if (analysis.comparison.previousRunId !== undefined) {
    const delta = analysis.comparison.durationDeltaPercent;
    const trend = delta === undefined ? "" : `，耗时${delta >= 0 ? "增加" : "减少"} ${Math.abs(delta)}%`;
    lines.push(`- 上次运行：\`${analysis.comparison.previousRunId}\`（${analysis.comparison.previousStatus}）${trend}`);
  }
  if (analysis.stability !== undefined) {
    const { passed, sampleSize, passRate, averageRetries } = analysis.stability;
    lines.push(`- 稳定性：最近 ${sampleSize} 次通过 ${passed} 次（${Math.round(passRate * 100)}%），平均重试 ${averageRetries} 次`);
    if (passRate > 0 && passRate < 1) lines.push("- 该 case 通过率不足 100%，建议复核是否标记 `unstable`");
    // 「靠重试救回来」只在本次确实通过时才成立；失败运行的重试次数不说明脆弱,
    // 只说明它试过。
    else if (analysis.status === "passed" && averageRetries > 0) lines.push("- 该 case 依赖重试才能通过，定位策略偏脆弱");
  }
  const { browser, platform, nodeVersion, scriptVersion } = analysis.environment;
  lines.push(
    "",
    "## 环境",
    "",
    `- 浏览器：${browser ?? "未记录"}`,
    `- 平台：${platform} · Node ${nodeVersion}`,
    `- 脚本版本：${scriptVersion ?? "未记录"}`,
    "",
  );
  return lines.join("\n");
}
