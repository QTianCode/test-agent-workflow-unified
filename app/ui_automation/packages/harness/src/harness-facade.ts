import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { CaseStore, type CaseStoreOptions } from "./case-store.js";
import type { HarnessDriverPort } from "./driver-port.js";
import { FlowExecutionError, FlowExecutor } from "./flow-executor.js";
import { FlowReportStore, type FlowReport, type ReportModels } from "./flow-report.js";
import { parseCsvInput } from "./csv-input.js";
import { BatchRunner } from "./batch-run.js";
import { BatchReportStore, toBatchReport, type BatchReport } from "./batch-report.js";
import { ArtifactCleaner } from "./artifact-cleaner.js";
import type { VisionProvider } from "./vision.js";
import { dryRunCase, type DryRunResult } from "./dry-run.js";
import { RunArchiveStore } from "./run-archive.js";
import type { RunArchive } from "./run-archive.js";
import { RequestArchiveStore, buildRequestRunId, type RequestArchive } from "./request-archive.js";
import { detectAgentModel } from "./agent-model.js";
import { AuthStore } from "./auth-store.js";

export interface CaseAuthoringRun { runId: string; archive: RunArchive; caseName: string }

export type CaseSource = "case" | "example" | "template";

export type HarnessFacadeOptions = CaseStoreOptions & {
  driver: HarnessDriverPort;
  reports?: FlowReportStore;
  reportsRoot?: string;
  flowRunIdFactory?: () => string;
  batchReportsRoot?: string;
  visionProvider?: VisionProvider;
  agentVisionAvailable?: boolean;
  /**
   * 调用方 Agent 模型,写入报告的 models.agent。
   * 未传时按 detectAgentModel() 从环境探测;探测不到则报告显示「未记录」、目录名用 `na`。
   */
  agentModel?: string;
  archiveStore?: RunArchiveStore;
  /**
   * 登录态存储。缺省时基于 `<workspaceRoot>/.auth` 自动创建，
   * 使 MCP/CLI 两条入口的登录态复用开箱可用；测试可注入临时目录实例。
   */
  authStore?: AuthStore;
};

export class HarnessFacade {
  readonly cases: CaseStore;
  readonly reports: FlowReportStore;
  readonly executor: FlowExecutor;
  readonly flowRunIdFactory: () => string;
  readonly batchReports: BatchReportStore;
  readonly archiveStore: RunArchiveStore;
  private readonly agentModel: string | undefined;
  private readonly visionModel: string | undefined;
  private readonly activeBatchRunIds = new Set<string>();
  private readonly visualCandidates = new Map<string, { stepId: string; candidate: unknown; confirmed: boolean; confidence?: number; reason?: string }>();
  private readonly visualResumeLocks = new Set<string>();
  private readonly authoringRuns = new Map<string, CaseAuthoringRun>();
  private readonly authoringLogs = new Map<string, { calls: string[]; failures: string[] }>();
  private readonly requestArchives = new Map<string, RequestArchive>();

  constructor(options: HarnessFacadeOptions) {
    this.cases = new CaseStore(options);
    this.archiveStore = options.archiveStore ?? new RunArchiveStore(options.reports?.root ?? options.reportsRoot ?? `${options.workspaceRoot}/reports`);
    this.reports = options.reports ?? new FlowReportStore(options.reportsRoot ?? `${options.workspaceRoot}/reports`);
    this.executor = new FlowExecutor({ driver: options.driver, reports: this.reports, ...(options.visionProvider === undefined ? {} : { visionProvider: options.visionProvider }), ...(options.agentVisionAvailable === undefined ? {} : { agentVisionAvailable: options.agentVisionAvailable }), authStore: options.authStore ?? new AuthStore(options.workspaceRoot) });
    this.flowRunIdFactory = options.flowRunIdFactory ?? (() => `flow-${randomUUID()}`);
    this.agentModel = options.agentModel;
    this.visionModel = options.visionProvider?.model;
    // batch 归档根与其余组件对齐到 reports,不再单独用 reports/batches。
    this.batchReports = new BatchReportStore(options.batchReportsRoot ?? options.reportsRoot ?? `${options.workspaceRoot}/reports`);
  }

  async listCases(): Promise<{ templates: string[]; examples: string[]; cases: string[] }> {
    const [templates, examples, cases] = await Promise.all([
      this.cases.listTemplates(),
      this.cases.listExamples(),
      this.cases.listCases(),
    ]);
    return { templates, examples, cases };
  }

  async validateCase(name: string, source: CaseSource = "case") {
    if (source === "example") return this.cases.getExample(name);
    if (source === "template") return this.cases.getTemplate(name);
    return this.cases.validateCase(name);
  }

  /** Validate a case without creating a browser session or execution report. */
  async dryRunFlow(options: { caseName: string; source?: "case" | "example" }): Promise<DryRunResult> {
    const definition = await this.validateCase(options.caseName, options.source ?? "case");
    return dryRunCase(definition, this.executor.driver.capabilities === undefined ? {} : { capabilities: this.executor.driver.capabilities });
  }

  async createCase(templateName: string, caseName: string) {
    return this.cases.createFromTemplate(templateName, caseName);
  }

  async beginCaseAuthoring(options: { caseName: string; request?: unknown; runId?: string }): Promise<{ runId: string; root: string }> {
    const runId = options.runId ?? `author-${randomUUID()}`;
    const archive = await new RunArchiveStore(this.archiveStore.reportsRoot, { runIdFactory: () => runId }).begin({ caseName: options.caseName, kind: "case-authoring" });
    this.authoringRuns.set(runId, { runId, archive, caseName: options.caseName });
    this.authoringLogs.set(runId, { calls: [], failures: [] });
    if (options.request !== undefined) await archive.writeArtifact("request", "request.json", JSON.stringify(options.request), { source: "agent" });
    await archive.writeArtifact("evidence", "timeline.json", JSON.stringify({ runId, caseName: options.caseName, startedAt: new Date().toISOString(), events: [] }) + "\n", { source: "harness" });
    await archive.writeArtifact("evidence", "README.md", "# Analysis\n", { source: "harness" });
    return { runId, root: archive.root };
  }

  private authoring(runId: string): CaseAuthoringRun { const run = this.authoringRuns.get(runId); if (run === undefined) throw new Error("CASE_AUTHORING_RUN_NOT_FOUND"); return run; }
  async recordToolCall(runId: string, call: unknown): Promise<void> { const run = this.authoring(runId); const logs = this.authoringLogs.get(runId)!; logs.calls.push(JSON.stringify(call)); await run.archive.replaceArtifact("evidence", "tool-calls.jsonl", logs.calls.join("\n") + "\n", { source: "agent" }); }
  async recordFailure(runId: string, failure: unknown): Promise<void> { const run = this.authoring(runId); const logs = this.authoringLogs.get(runId)!; logs.failures.push(JSON.stringify(failure)); await run.archive.replaceArtifact("evidence", "failures.jsonl", logs.failures.join("\n") + "\n", { source: "agent" }); }
  async recordDiagnostic(runId: string, name: string, diagnostic: unknown): Promise<void> {
    const run = this.authoring(runId);
    const safe = name.replace(/[^a-zA-Z0-9._-]+/g, "_");
    await run.archive.replaceArtifact("evidence", `${safe}.json`, JSON.stringify(diagnostic), { source: "diagnostic" });
  }
  async saveCaseDraft(runId: string, yaml: string): Promise<void> { await this.authoring(runId).archive.replaceArtifact("case", "draft.yaml", yaml, { source: "agent" }); }
  async finalizeCase(runId: string, input: { finalYaml: string; validation?: unknown }): Promise<void> { const run = this.authoring(runId); await run.archive.replaceArtifact("case", "final.yaml", input.finalYaml, { source: "agent" }); if (input.validation !== undefined) await run.archive.replaceArtifact("case", "validation.json", JSON.stringify(input.validation), { source: "harness" }); }
  async finishRun(runId: string, status: "passed" | "failed" | "cancelled" = "passed"): Promise<void> { const run = this.authoring(runId); await run.archive.finish(status); this.authoringRuns.delete(runId); this.authoringLogs.delete(runId); }

  async runFlow(options: {
    caseName: string;
    source?: Exclude<CaseSource, "template">;
    inputs: Record<string, string>;
    flowRunId?: string;
    authoringRunId?: string;
    requestRunId?: string;
    agentModel?: string;
    /** 传 true 时延后收尾（多 attempt 场景由调用方最后统一 finishRequest）；默认 flow 终态即收尾。 */
    deferFinish?: boolean;
  }): Promise<FlowReport> {
    const source = options.source ?? "case";
    const explicitAgent = options.agentModel ?? this.agentModel;
    // agent 模型只接受「显式传入」或「环境变量声明」两种可靠来源;探测不到时
    // 保持缺席(报告显示「未记录」),绝不猜测一个可能错的模型名。
    const detected = explicitAgent === undefined ? detectAgentModel() : undefined;
    const agentModel = explicitAgent ?? detected?.model;
    const caseDefinition = await this.validateCase(options.caseName, source);
    const script = source === "example"
      ? await this.cases.getCurrentExampleScript(options.caseName)
      : await this.cases.getCurrentScript(options.caseName);
    const flowRunId = options.flowRunId ?? this.flowRunIdFactory();
    const authoring = options.authoringRunId === undefined ? undefined : this.authoring(options.authoringRunId);
    const ownsRequest = options.requestRunId === undefined && authoring === undefined;
    // 视觉模型在 begin 之前就已知,用于生成可读目录名;agent 模型由调用方传入。
    // agentSource/agentVariable 记录模型身份的来源,报告可自证「为什么是这个名字」。
    const models: ReportModels = {
      ...(agentModel === undefined ? {} : { agent: agentModel }),
      ...(explicitAgent !== undefined
        ? { agentSource: "explicit" as const }
        : detected === undefined
          ? {}
          : { agentSource: detected.source, ...(detected.variable === undefined ? {} : { agentVariable: detected.variable }) }),
      ...(this.visionModel === undefined ? {} : { vision: this.visionModel }),
    };
    const requestRunId = options.requestRunId ?? buildRequestRunId({ now: new Date(), models });
    let request = this.requestArchives.get(requestRunId);
    if (authoring === undefined && request === undefined) {
      request = await new RequestArchiveStore(this.archiveStore.reportsRoot, { requestIdFactory: () => requestRunId }).begin({ caseName: options.caseName, kind: "agent-workflow", requestRunId });
      this.requestArchives.set(requestRunId, request);
    }
    const requestAttempt = authoring === undefined ? await request!.beginAttempt({ flowRunId, scriptVersion: script.version }) : undefined;
    const archive = authoring?.archive ?? requestAttempt?.archive ?? await new RunArchiveStore(this.archiveStore.reportsRoot, {
      runIdFactory: () => flowRunId,
      scriptVersion: script.version,
    }).begin({ caseName: options.caseName, kind: "flow-execution" });
    this.reports.attachArchive(flowRunId, archive);
    try {
      const report = await this.executor.execute({
      caseDefinition,
      scriptVersion: script.version,
      inputs: options.inputs,
      flowRunId,
      ...(agentModel === undefined ? {} : { agentModel }),
      });
      if (request !== undefined && requestAttempt !== undefined) {
        request.recordModels(report.models);
        await archive.finish(report.status === "passed" ? "passed" : report.status === "cancelled" ? "cancelled" : "failed");
        await request.recordAttempt({ attempt: requestAttempt.attempt, flowRunId, scriptVersion: script.version, status: report.status, ...(report.error === undefined ? {} : { errorCode: report.error.code }), ...(report.failureSummary === undefined ? {} : { failedStepId: report.failureSummary.stepId, failedStepTitle: report.failureSummary.title }), startedAt: report.startedAt, finishedAt: report.finishedAt, ...(report.durationMs === undefined ? {} : { durationMs: report.durationMs }), outputs: report.outputs, report });
        // 默认 flow 终态即收尾（生成 analysis 结论）；多 attempt 场景显式传 deferFinish 延后，
        // 由调用方最后统一 finishRequest。否则 analysis 会因漏调 finish 而缺失。
        if (ownsRequest || options.deferFinish !== true) {
          await request.finish(report.status === "passed" ? "passed" : report.status === "cancelled" ? "cancelled" : "failed");
          this.requestArchives.delete(requestRunId);
        }
      }
      return report;
    } finally {
      const report = await this.reports.read(flowRunId).catch(() => undefined);
      if (authoring === undefined && requestAttempt === undefined) await archive.finish(report?.status === "passed" ? "passed" : report?.status === "cancelled" ? "cancelled" : "failed");
    }
  }

  async finishRequest(requestRunId: string, status: "passed" | "failed" | "cancelled" = "passed"): Promise<void> {
    const request = this.requestArchives.get(requestRunId);
    if (request === undefined) throw new Error("REQUEST_ARCHIVE_NOT_FOUND");
    await request.finish(status);
    this.requestArchives.delete(requestRunId);
  }

  async getFlowReport(flowRunId: string): Promise<FlowReport> {
    return this.reports.read(flowRunId);
  }

  async readFlowArtifact(flowRunId: string, artifactPath: string): Promise<Buffer> {
    return this.reports.readArtifact(flowRunId, artifactPath);
  }

  async getBatchReport(batchRunId: string): Promise<BatchReport> {
    return this.batchReports.read(batchRunId);
  }

  async runBatch(options: { caseName: string; source?: "case" | "example"; csvText: string; csvPath?: string; rowNumbers?: number[]; stopOnError?: boolean; batchRunId?: string; rejectSecretsInCsv?: boolean; copyInputArtifact?: boolean; authoringRunId?: string }): Promise<BatchReport> {
    const definition = await this.validateCase(options.caseName, options.source ?? "case");
    const parsed = parseCsvInput(options.csvText, { requiredInputs: definition.requiredInputs.filter((input) => input.required).map((input) => input.name), allowedInputs: definition.requiredInputs.map((input) => input.name), secretInputs: definition.requiredInputs.filter((input) => input.secret).map((input) => input.name), rejectSecrets: options.rejectSecretsInCsv === true });
    if (options.copyInputArtifact === true && parsed.secretHeaders.length > 0) throw new Error("SECRET_INPUT_ARTIFACT_FORBIDDEN");
    const selected = options.rowNumbers === undefined ? parsed.rows : parsed.rows.filter((row) => options.rowNumbers!.includes(row.rowNumber));
    const batchRunId = options.batchRunId ?? `batch-${randomUUID()}`;
    this.activeBatchRunIds.add(batchRunId);
    const batchArchive = options.authoringRunId === undefined
      ? await new RunArchiveStore(this.archiveStore.reportsRoot, { runIdFactory: () => batchRunId }).begin({ caseName: options.caseName, kind: "batch" })
      : this.authoring(options.authoringRunId).archive;
    this.batchReports.attachArchive(batchRunId, batchArchive);
    try {
      const result = await new BatchRunner().run({ rows: selected, ...(options.stopOnError === undefined ? {} : { stopOnError: options.stopOnError }), batchRunId, execute: async (row) => {
        const flowRunId = `${batchRunId}-row-${String(row.rowNumber).padStart(3, "0")}`;
        try { const report = await this.runFlow({ caseName: options.caseName, ...(options.source === undefined ? {} : { source: options.source }), inputs: row.values, flowRunId, ...(options.authoringRunId === undefined ? {} : { authoringRunId: options.authoringRunId }) }); const reportPath = await this.batchReports.writeRowFlowReport(batchRunId, row.rowNumber, report); return { status: report.status === "passed" ? "passed" : report.status === "visual_required" || report.status === "cancelled" ? "blocked" : report.status, flowRunId: report.flowRunId, reportPath }; }
        catch { return { status: "failed", flowRunId }; }
      } });
      const sourcePath = options.csvPath === undefined ? "[inline]" : basename(options.csvPath.replaceAll("\\", "/"));
      const report: BatchReport = toBatchReport(result, { kind: "csv", path: sourcePath, rows: selected.map((row) => row.rowNumber) });
      if (options.copyInputArtifact === true) await this.batchReports.writeInputArtifact(batchRunId, options.csvText);
      await this.batchReports.write(report);
      if (options.authoringRunId !== undefined) {
        const authoring = this.authoring(options.authoringRunId);
        await authoring.archive.replaceArtifact("evidence", "batch-report.json", JSON.stringify(report), { source: "harness", batchRunId });
      }
      return report;
    } finally {
      const batchStatus = await this.batchReports.read(batchRunId).catch(() => undefined);
      if (options.authoringRunId === undefined) await batchArchive.finish(batchStatus?.failed === 0 && batchStatus?.blocked === 0 ? "passed" : "failed");
      this.batchReports.detachArchive(batchRunId);
      this.activeBatchRunIds.delete(batchRunId);
    }
  }

  async cleanReports(before: Date): Promise<{ removed: string[]; skipped: string[] }> {
    return new ArtifactCleaner(this.batchReports.root, { activeBatchRunIds: () => this.activeBatchRunIds, protectedRoots: [this.cases.casesDir, this.cases.examplesDir, this.cases.templatesDir] }).clean(before);
  }

  async submitVisualCandidate(options: { flowRunId: string; stepId: string; candidate: { x: number; y: number; kind?: "box" | "point"; width?: number; height?: number }; confidence?: number; reason?: string; confirmed?: boolean }): Promise<{ status: "accepted" | "confirmation-required" }> {
    const report = await this.getFlowReport(options.flowRunId);
    if (report.status !== "visual_required" || report.visualRequest?.stepId !== options.stepId) throw new FlowExecutionError("VISUAL_STEP_NOT_PAUSED", "visual step is not paused or has expired");
    const viewport = report.capabilities?.extensions?.viewport as { width?: number; height?: number } | undefined;
    const right = options.candidate.x + (options.candidate.kind === "box" ? options.candidate.width ?? 0 : 0);
    const bottom = options.candidate.y + (options.candidate.kind === "box" ? options.candidate.height ?? 0 : 0);
    const invalidBox = options.candidate.kind === "box" && (!(Number.isFinite(options.candidate.width)) || !(Number.isFinite(options.candidate.height)) || (options.candidate.width ?? 0) <= 0 || (options.candidate.height ?? 0) <= 0);
    if (!Number.isFinite(options.candidate.x) || !Number.isFinite(options.candidate.y) || options.candidate.x < 0 || options.candidate.y < 0 || invalidBox || (viewport?.width !== undefined && right > viewport.width) || (viewport?.height !== undefined && bottom > viewport.height)) throw new FlowExecutionError("INVALID_VISUAL_CANDIDATE", "visual candidate is outside the active viewport");
    const key = `${options.flowRunId}:${options.stepId}`;
    if (this.visualCandidates.has(key)) throw new FlowExecutionError("VISUAL_CANDIDATE_ALREADY_SUBMITTED", "visual candidate token has already been consumed");
    this.visualCandidates.set(key, { stepId: options.stepId, candidate: options.candidate, confirmed: options.confirmed === true, ...(options.confidence === undefined ? {} : { confidence: options.confidence }), ...(options.reason === undefined ? {} : { reason: options.reason }) });
    const artifact = await this.reports.writeVisualJson(options.flowRunId, options.stepId, "candidate", { source: "host-agent", candidate: options.candidate, ...(options.confidence === undefined ? {} : { confidence: options.confidence }), ...(options.reason === undefined ? {} : { reason: options.reason }), confirmed: options.confirmed === true });
    report.artifacts.files = [...report.artifacts.files.filter((file) => file.path !== artifact.path), artifact];
    await this.reports.write(report, { overwrite: true });
    return { status: options.confirmed === true ? "accepted" : "confirmation-required" };
  }

  async resumeFlow(flowRunId: string): Promise<FlowReport> {
    const entry = [...this.visualCandidates.entries()].find(([key]) => key.startsWith(`${flowRunId}:`));
    if (entry === undefined) throw new FlowExecutionError("VISUAL_CANDIDATE_NOT_SUBMITTED", "visual candidate has not been submitted");
    const [key, value] = entry;
    const stepId = key.slice(flowRunId.length + 1);
    if (!value.confirmed) throw new FlowExecutionError("CONFIRMATION_REQUIRED", "visual candidate requires confirmation before resume");
    if (this.visualResumeLocks.has(flowRunId)) throw new FlowExecutionError("CONFLICT", "visual flow resume is already in progress");
    this.visualResumeLocks.add(flowRunId);
    try {
      const candidate = value.candidate as { x: number; y: number; kind?: "box" | "point"; width?: number; height?: number };
      const report = await this.executor.resumeVisual({ flowRunId, stepId, candidate, confirmed: true });
      if (report.status === "passed") {
        report.visualDecision = { source: "host-agent", kind: "execute", ...(value.confidence === undefined ? {} : { confidence: value.confidence }), ...(value.reason === undefined ? {} : { reason: value.reason }) };
      }
      const decision = await this.reports.writeVisualJson(flowRunId, stepId, "decision", report.visualDecision);
      report.artifacts.files = [...report.artifacts.files.filter((file) => file.path !== decision.path), decision];
      await this.reports.write(report, { overwrite: true });
      this.visualCandidates.delete(key);
      return report;
    } finally {
      this.visualResumeLocks.delete(flowRunId);
    }
  }
}
