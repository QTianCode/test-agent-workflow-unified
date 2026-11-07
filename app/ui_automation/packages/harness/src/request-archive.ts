import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { RunArchive, RunArchiveStore } from "./run-archive.js";
import { renderMarkdown, type FlowReport, type ReportModels } from "./flow-report.js";
import { renderDetailHtml, renderRequestHtml, renderRequestMarkdown, pickPrimaryAttempt, type RequestAttemptReport } from "./request-report.js";
import { buildExplorationRecord, buildRunAnalysis, readRunHistory, type RunAnalysis } from "./run-analysis.js";

export type RequestAttemptRecord = {
  attempt: number;
  flowRunId: string;
  scriptVersion?: string;
  status: "passed" | "failed" | "blocked" | "visual_required" | "cancelled";
  failedStepId?: string;
  failedStepTitle?: string;
  errorCode?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  outputs?: Record<string, string>;
};

export type RequestSummary = {
  schemaVersion: "request-summary.v2";
  requestRunId: string;
  caseName: string;
  kind: string;
  status: "started" | "passed" | "failed" | "cancelled";
  models?: ReportModels;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  attemptCount: number;
  finalFlowRunId?: string;
  attempts: RequestAttemptRecord[];
};

export type RequestAttempt = { attempt: number; flowRunId: string; archive: RunArchive; root: string };

export class RequestArchive {
  private readonly attempts: RequestAttemptRecord[] = [];
  /** attempt 完整报告,供请求级人读报告聚合渲染。 */
  private readonly attemptReports: RequestAttemptReport[] = [];
  private nextAttempt = 1;
  private status: RequestSummary["status"] = "started";
  private models: ReportModels | undefined;
  /** 收尾时算出的结论,供 report.md / report.html 呈现判定与归因。 */
  private analysis: RunAnalysis | undefined;
  /**
   * 收尾时刻。一次 finish 只取一次时钟——analysis 与 summary 都要读它,
   * 每次现取会让同一份数据渲染出两个不同的结束时间。
   */
  private finishedAt: string | undefined;

  constructor(
    readonly root: string,
    private readonly summary: RequestSummary,
    private readonly rootArchive: RunArchive,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** 模型身份来自首个 attempt 的 flow report;请求级摘要据此汇总。 */
  recordModels(models: ReportModels | undefined): void {
    if (models !== undefined && Object.keys(models).length > 0) this.models = { ...this.models, ...models };
  }

  async beginAttempt(input: { flowRunId: string; scriptVersion?: string }): Promise<RequestAttempt> {
    const attempt = this.nextAttempt++;
    const attemptId = `attempt-${String(attempt).padStart(3, "0")}`;
    const scope = `evidence/${attemptId}`;
    const root = join(this.root, scope);
    // attempt 是请求归档的子视图：单一 manifest,产物路径带 evidence/attempt-NNN/ 前缀。
    const archive = this.rootArchive.scope(scope);
    // 脚本版本要等到这里才确定,回填根 manifest,避免其停留在 "unknown"。
    if (input.scriptVersion !== undefined) await this.rootArchive.recordScriptVersion(input.scriptVersion);
    return { attempt, flowRunId: input.flowRunId, archive, root };
  }

  async recordAttempt(record: Omit<RequestAttemptRecord, "attempt"> & { attempt?: number; report?: FlowReport }): Promise<void> {
    const attempt = record.attempt ?? this.nextAttempt - 1;
    const { report, ...rest } = record;
    const entry: RequestAttemptRecord = { ...rest, attempt };
    const existing = this.attempts.findIndex((item) => item.attempt === attempt);
    if (existing >= 0) this.attempts[existing] = entry;
    else this.attempts.push(entry);
    this.attempts.sort((a, b) => a.attempt - b.attempt);
    if (report !== undefined) {
      const directory = `evidence/attempt-${String(attempt).padStart(3, "0")}`;
      const index = this.attemptReports.findIndex((item) => item.attempt === attempt);
      const value: RequestAttemptReport = { attempt, directory, report };
      if (index >= 0) this.attemptReports[index] = value;
      else this.attemptReports.push(value);
      this.attemptReports.sort((a, b) => a.attempt - b.attempt);
    }
    await this.writeSummary();
  }

  async finish(status: Exclude<RequestSummary["status"], "started">): Promise<void> {
    this.status = status;
    this.finishedAt = this.now().toISOString();
    await this.writeAnalysis();
    // analysis 先算出来,writeSummary 才能把判定与归因渲染进人读报告。
    await this.writeSummary();
    await this.rootArchive.finish(status);
  }

  /**
   * 结论产物。归因、与上次运行的对比、稳定性和环境指纹只有在请求收尾时才齐备,
   * 因此不在 writeSummary 里做——那个方法每记一次 attempt 都会被调用。
   * 机读结论落 evidence/analysis.json；结论的人读呈现（判定/归因/稳定性行）
   * 由 writeSummary 渲染进 report/summary。
   */
  private async writeAnalysis(): Promise<void> {
    const primary = pickPrimaryAttempt(this.attemptReports);
    const summary = this.currentSummary();
    // reportsRoot 是 `<root>/<caseName>/<runId>` 的祖父目录。
    const reportsRoot = resolve(this.root, "..", "..");
    const history = await readRunHistory({ reportsRoot, caseName: summary.caseName, currentRunId: summary.requestRunId, before: summary.startedAt });
    const analysis = buildRunAnalysis({ summary, ...(primary === undefined ? {} : { report: primary.report }), history });
    this.analysis = analysis;
    await this.rootArchive.replaceArtifact("evidence", "analysis.json", `${JSON.stringify(analysis, null, 2)}\n`, { kind: "run-analysis" });
    // 探索记录：重试过的步骤与耗时热点。全程一次过时不写,避免留下空文件。
    const exploration = buildExplorationRecord({ summary, report: primary?.report });
    if (exploration !== undefined && (exploration.struggles.length > 0 || exploration.slowestSteps.length > 0)) {
      await this.rootArchive.replaceArtifact("evidence", "struggles.json", `${JSON.stringify(exploration, null, 2)}\n`, { kind: "exploration-record" });
    }
  }

  /** 当前状态下的 summary 快照。writeSummary 与 writeAnalysis 共用同一份构造逻辑。 */
  private currentSummary(): RequestSummary {
    const final = [...this.attempts].reverse().find((item) => item.status === "passed");
    // finish 时已固定收尾时刻；未收尾则现取,让进行中的报告显示当前时间。
    const finishedAt = this.status === "started" ? undefined : this.finishedAt ?? this.now().toISOString();
    return {
      ...this.summary,
      status: this.status,
      ...(this.models === undefined ? {} : { models: this.models }),
      ...(finishedAt === undefined ? {} : { finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(this.summary.startedAt)) }),
      attemptCount: this.attempts.length,
      attempts: this.attempts,
      ...(final === undefined ? {} : { finalFlowRunId: final.flowRunId }),
    };
  }

  private async writeSummary(): Promise<void> {
    const summary = this.currentSummary();
    await mkdir(this.root, { recursive: true });
    const input = { summary, attempts: this.attemptReports, ...(this.analysis === undefined ? {} : { analysis: this.analysis }) };
    await this.rootArchive.replaceArtifact("evidence", "summary.json", `${JSON.stringify(summary, null, 2)}\n`, { kind: "request-summary" });
    await this.rootArchive.replaceArtifact("report", "summary.md", renderRequestMarkdown(input), { kind: "request-report-markdown" });
    await this.rootArchive.replaceArtifact("report", "summary.html", renderRequestHtml(input), { kind: "request-report-html" });
    // detail 以主 attempt 的 flow report 为渲染源（pickPrimaryAttempt：优先成功轮,否则最后一轮）,
    // 其余轮次详情可从 evidence/attempt-NNN/report.json 查阅。
    const primary = pickPrimaryAttempt(this.attemptReports);
    if (primary !== undefined) {
      await this.rootArchive.replaceArtifact("report", "detail.md", renderMarkdown(primary.report), { kind: "request-detail-markdown" });
      await this.rootArchive.replaceArtifact("report", "detail.html", renderDetailHtml(primary.report), { kind: "request-detail-html" });
    }
  }
}

export type RequestArchiveStoreOptions = {
  requestIdFactory?: () => string;
  now?: () => Date;
};

/**
 * 可读的请求目录名：`<YYYYMMDD-HHmm>-<modelSlug>-<hash6>`。
 * hash6 让同一分钟内的并发请求不会撞名（RunArchiveStore.begin 在 EEXIST 时直接抛错）。
 *
 * modelSlug 只取主 agent 模型：目录名是「谁在驱动这次执行」的标识,
 * 内置视觉模型只是回退通道,拿它冒充主模型会让目录名指向错误的模型身份。
 * agent 未记录时用 `na`,由 vision 字段在 summary/报告里单独呈现。
 */
export function buildRequestRunId(input: { now: Date; models?: ReportModels; entropy?: string }): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const now = input.now;
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const rawModel = input.models?.agent;
  const modelSlug = rawModel === undefined
    ? "na"
    : (rawModel.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "na");
  const hash = createHash("sha256")
    .update(`${now.toISOString()}|${rawModel ?? ""}|${input.entropy ?? `${process.pid}-${Math.random()}`}`)
    .digest("hex")
    .slice(0, 6);
  return `${stamp}-${modelSlug}-${hash}`;
}

export class RequestArchiveStore {
  readonly reportsRoot: string;
  constructor(reportsRoot: string, private readonly options: RequestArchiveStoreOptions = {}) { this.reportsRoot = reportsRoot; }

  async begin(input: { caseName: string; kind: string; requestRunId?: string; models?: ReportModels }): Promise<RequestArchive> {
    const now = (this.options.now ?? (() => new Date()))();
    const requestRunId = input.requestRunId
      ?? this.options.requestIdFactory?.()
      ?? buildRequestRunId({ now, ...(input.models === undefined ? {} : { models: input.models }) });
    const store = new RunArchiveStore(this.reportsRoot, { runIdFactory: () => requestRunId, ...(this.options.now === undefined ? {} : { now: this.options.now }) });
    const archive = await store.begin({ caseName: input.caseName, kind: input.kind });
    const request = new RequestArchive(archive.root, {
      schemaVersion: "request-summary.v2",
      requestRunId,
      caseName: input.caseName,
      kind: input.kind,
      status: "started",
      startedAt: now.toISOString(),
      attemptCount: 0,
      attempts: [],
    }, archive, this.options.now ?? (() => new Date()));
    return request;
  }
}
