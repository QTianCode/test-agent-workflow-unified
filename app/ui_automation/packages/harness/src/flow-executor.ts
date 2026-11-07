import { resolveAuthDefaults, type CaseDefinition, type CaseStep } from "./case-schema.js";
import type { HarnessDriverPort, HarnessSession, HarnessStepExecution, StorageState } from "./driver-port.js";
import { AuthStore, originAllowed, type AuthProfileRecord } from "./auth-store.js";
import { FlowRun } from "./flow-run.js";
import { FlowReportStore, buildFailureSummary, summarizeAction, type FlowAuthReport, type FlowReport, type FlowStepAttempt, type FlowStepReport, type ReportModels } from "./flow-report.js";
import { buildRetryDecision, defaultRetryConfig } from "./retry-policy.js";
import { decideVisionFallback, type VisionProvider, type VisionRequest } from "./vision.js";
import { isHighRiskStep } from "./vision-candidates.js";
import { classifyVisualVerification, type VisualVerificationEvidence } from "./visual-verification.js";
import { mergeEvidencePolicy, shouldCaptureEvidence, type EvidenceEvent } from "./evidence-policy.js";
import { buildHandoffBundle, type HandoffBundle } from "./diagnostics.js";

function imageSizeFromContent(content: Uint8Array): { width: number; height: number } | undefined {
  // PNG: signature + IHDR (width at 16..19, height at 20..23)
  if (content.length >= 24 && content[0] === 0x89 && content[1] === 0x50 && content[2] === 0x4e && content[3] === 0x47) {
    const width = ((content[16] << 24) | (content[17] << 16) | (content[18] << 8) | content[19]) >>> 0;
    const height = ((content[20] << 24) | (content[21] << 16) | (content[22] << 8) | content[23]) >>> 0;
    return { width, height };
  }
  // JPEG: SOF markers carry dimensions
  if (content.length >= 4 && content[0] === 0xff && content[1] === 0xd8) {
    let offset = 2;
    while (offset < content.length - 9) {
      if (content[offset] !== 0xff) { offset += 1; continue; }
      const marker = content[offset + 1];
      const isSof = (marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        const height = (content[offset + 5] << 8) | content[offset + 6];
        const width = (content[offset + 7] << 8) | content[offset + 8];
        return { width, height };
      }
      const segmentLength = ((content[offset + 2] << 8) | content[offset + 3]) >>> 0;
      if (segmentLength < 2) break;
      offset += 2 + segmentLength;
    }
  }
  return undefined;
}

export class FlowExecutionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FlowExecutionError";
    this.code = code;
  }
}

function resolveInputs(value: unknown, inputs: Record<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveInputs(item, inputs));
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  if (record.kind === "input" && typeof record.name === "string") return inputs[record.name];
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, resolveInputs(item, inputs)]));
}

function stepAction(step: CaseStep, inputs: Record<string, string>): Record<string, unknown> {
  const action = resolveInputs(step.action, inputs) as Record<string, unknown>;
  if (step.context?.frame === undefined) return action;
  const existing = action.context && typeof action.context === "object" ? action.context as Record<string, unknown> : {};
  return { ...action, context: { ...existing, frame: step.context.frame } };
}

function reportInputs(definition: CaseDefinition, inputs: Record<string, string>): Record<string, string> {
  return Object.fromEntries(definition.requiredInputs.map((input) => [
    input.name,
    input.secret ? "***REDACTED***" : inputs[input.name] ?? "",
  ]));
}

/**
 * 该步实际引用到的输入（secret 已脱敏）。用于回答「这一步填进去的是什么」——
 * flow 级 inputs 只说明本次运行有哪些输入,看不出某步用了其中哪几个。
 */
function stepInputs(step: CaseStep, definition: CaseDefinition, inputs: Record<string, string>): Record<string, string> | undefined {
  const names = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    if (record.kind === "input" && typeof record.name === "string") { names.add(record.name); return; }
    for (const item of Object.values(record)) walk(item);
  };
  walk(step.action);
  if (names.size === 0) return undefined;
  const secrets = new Set(definition.requiredInputs.filter((item) => item.secret).map((item) => item.name));
  return Object.fromEntries([...names].map((name) => [name, secrets.has(name) ? "***REDACTED***" : inputs[name] ?? ""]));
}

function stepReport(step: CaseStep, execution: HarnessStepExecution, frame?: FlowStepReport["frame"], timing?: { startedAt: string; durationMs: number; attempts: FlowStepAttempt[] }, context?: { action?: Record<string, unknown>; inputs?: Record<string, string> }): FlowStepReport {
  const outputValue = execution.output?.value;
  return {
    id: step.id,
    title: step.title,
    annotation: step.annotation,
    status: execution.status,
    evidence: execution.evidence,
    ...(context?.action === undefined ? {} : { action: summarizeAction(context.action, step.sideEffect) }),
    ...(execution.observed === undefined ? {} : { observed: execution.observed }),
    ...(execution.assertion === undefined ? {} : { assertion: execution.assertion }),
    ...(context?.inputs === undefined ? {} : { inputs: context.inputs }),
    ...(step.output !== undefined && outputValue !== undefined ? { output: { name: step.output.name, value: String(outputValue) } } : {}),
    ...(execution.error === undefined ? {} : { error: { code: execution.error.code, message: execution.error.message } }),
    ...(frame === undefined ? {} : { frame }),
    ...(timing === undefined ? {} : { startedAt: timing.startedAt, durationMs: timing.durationMs }),
    ...(timing === undefined || timing.attempts.length === 0 ? {} : { attempts: timing.attempts }),
  };
}

/** 收集步骤中引用的输入名（`{kind:"input",name}` 递归遍历）。 */
function collectInputNames(value: unknown, sink: Set<string>): void {
  if (Array.isArray(value)) { for (const item of value) collectInputNames(item, sink); return; }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  if (record.kind === "input" && typeof record.name === "string") { sink.add(record.name); return; }
  for (const item of Object.values(record)) collectInputNames(item, sink);
}

/**
 * 只被 phase=auth 步骤引用、业务步骤不用的输入（典型如密码）。
 * 声明了 auth 块的 case：复用命中时这些输入不参与校验（跳过的步骤用不到）；
 * 一旦回退全量登录再强制要求，缺失即报 MISSING_INPUT。
 */
function authOnlyInputNames(steps: CaseStep[]): Set<string> {
  const usedInAuth = new Set<string>();
  const usedInBusiness = new Set<string>();
  for (const step of steps) {
    collectInputNames(step.action, step.phase === "auth" ? usedInAuth : usedInBusiness);
  }
  for (const name of usedInBusiness) usedInAuth.delete(name);
  return usedInAuth;
}

export class FlowExecutor {
  readonly driver: HarnessDriverPort;
  readonly reports: FlowReportStore;
  private readonly paused = new Map<string, { session: HarnessSession; caseDefinition: CaseDefinition; scriptVersion: string; inputs: Record<string, string>; steps: FlowStepReport[]; assertions: FlowStepReport[]; nextStepIndex: number; startedAt: string; models?: ReportModels }>();
  private readonly visionProvider: VisionProvider | undefined;
  private readonly agentVisionAvailable: boolean;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly authStore: AuthStore | undefined;

  constructor(options: { driver: HarnessDriverPort; reports: FlowReportStore; visionProvider?: VisionProvider; agentVisionAvailable?: boolean; sleep?: (ms: number) => Promise<void>; authStore?: AuthStore }) {
    this.driver = options.driver;
    this.reports = options.reports;
    this.visionProvider = options.visionProvider;
    this.agentVisionAvailable = options.agentVisionAvailable ?? true;
    this.sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.authStore = options.authStore;
  }

  /**
   * 复用前的静态校验（不启动浏览器）：命中/过期/账号不符/域不覆盖。
   * 任一项不满足即回退全量登录，登录态永不在范围外生效。
   */
  private async planAuthReuse(options: {
    profile: string;
    landingUrl?: string | undefined;
    accountInput?: string | undefined;
    entryUrl: string;
    inputs: Record<string, string>;
  }): Promise<{ state: "hit"; record: AuthProfileRecord; ageHours: number } | { state: "miss"; reason: NonNullable<NonNullable<FlowReport["auth"]>["reason"]> }> {
    if (this.authStore === undefined) return { state: "miss", reason: "store-unavailable" };
    let record: AuthProfileRecord | undefined;
    try {
      record = await this.authStore.load(options.profile);
    } catch {
      return { state: "miss", reason: "store-unavailable" };
    }
    if (record === undefined) return { state: "miss", reason: "no-profile" };
    if (this.authStore.isExpired(record)) return { state: "miss", reason: "expired" };
    // 账号维度：记录值与本次输入不一致即拒绝复用，防止多账号串用同一登录态。
    if (options.accountInput !== undefined && record.account !== undefined
      && options.inputs[options.accountInput] !== undefined
      && options.inputs[options.accountInput] !== record.account) {
      return { state: "miss", reason: "account-mismatch" };
    }
    // 域维度：登录态只在声明的 origin 白名单内生效，白名单不覆盖落地页即回退。
    const startUrl = options.landingUrl ?? options.entryUrl;
    if (!originAllowed(record, startUrl)) return { state: "miss", reason: "origin-not-covered" };
    const ageMs = Date.now() - Date.parse(record.capturedAt);
    return { state: "hit", record, ageHours: Math.max(0, Math.round(ageMs / 360000) / 10) };
  }

  /**
   * 全量登录成功后捕获并保存登录态。best-effort：捕获失败只影响下次复用，
   * 不让本次已通过的流程失败。返回是否成功写入。
   */
  private async captureAuthState(session: HarnessSession, authConfig: { profile: string; origins: string[]; ttlHours: number; accountInput?: string }, context: { caseDefinition: CaseDefinition; inputs: Record<string, string> }): Promise<boolean> {
    if (this.authStore === undefined || this.driver.saveStorageState === undefined) return false;
    try {
      const state = await this.driver.saveStorageState(session);
      const now = new Date();
      await this.authStore.save({
        profile: authConfig.profile,
        origins: authConfig.origins,
        ...(authConfig.accountInput === undefined || context.inputs[authConfig.accountInput] === undefined ? {} : { account: context.inputs[authConfig.accountInput] }),
        capturedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + authConfig.ttlHours * 3600000).toISOString(),
        capturedBy: context.caseDefinition.name,
        state,
      });
      return true;
    } catch {
      return false;
    }
  }


  async execute(options: {
    caseDefinition: CaseDefinition;
    scriptVersion: string;
    inputs: Record<string, string>;
    flowRunId: string;
    agentModel?: string;
    evidenceEvents?: EvidenceEvent[];
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<FlowReport> {
    const definition = options.caseDefinition;
    const authConfig = definition.auth === undefined ? undefined : resolveAuthDefaults(definition.auth);
    // 声明了 auth 块的 case：仅登录步骤使用的必填输入（如密码）允许缺省，
    // 复用命中时全程用不到；一旦回退全量登录再强制校验（见下方回退分支）。
    const authOnlyInputs = authConfig === undefined ? new Set<string>() : authOnlyInputNames(definition.steps);
    for (const input of definition.requiredInputs) {
      if (input.required && !options.inputs[input.name] && !authOnlyInputs.has(input.name)) {
        throw new FlowExecutionError("MISSING_INPUT", `required input '${input.name}' is missing`);
      }
    }
    const lastAuthStepIndex = definition.steps.reduce((latest, step, index) => step.phase === "auth" ? index : latest, -1);

    const run = new FlowRun({ id: options.flowRunId, caseName: definition.name, scriptVersion: options.scriptVersion });
    run.start();
    let session: HarnessSession | undefined;
    const steps: FlowStepReport[] = [];
    const assertions: FlowStepReport[] = [];
    const outputs: Record<string, string> = {};
    let terminal: "passed" | "failed" | "blocked" | "cancelled" | "visual_required" = "passed";
    let visualRequest: FlowReport["visualRequest"];
    let visualDecision: FlowReport["visualDecision"];
    const visualArtifacts: FlowReport["artifacts"]["files"] = [];
    let handoff: HandoffBundle | undefined;
    let terminalError: FlowReport["error"];
    const retryDefaults = defaultRetryConfig();
    const retryConfig = {
      maxAttemptsPerStep: options.caseDefinition.retry?.maxAttemptsPerStep ?? retryDefaults.maxAttemptsPerStep,
      maxFlowRestarts: options.caseDefinition.retry?.maxFlowRestarts ?? retryDefaults.maxFlowRestarts,
      visualMaxAttempts: options.caseDefinition.retry?.visualMaxAttempts ?? retryDefaults.visualMaxAttempts,
      baseBackoffMs: retryDefaults.baseBackoffMs,
    };
    let flowRestartCount = 0;
    // 视觉回退未触发时也要记录配置的模型;触发后由 VisionResult.model 覆盖为服务端实际值。
    let models: ReportModels = {
      ...(options.agentModel === undefined ? {} : { agent: options.agentModel }),
      ...(this.visionProvider?.model === undefined ? {} : { vision: this.visionProvider.model }),
    };
    const deadline = options.timeoutMs === undefined ? undefined : Date.now() + options.timeoutMs;
    const runWithBudget = async <T>(operation: Promise<T>): Promise<T> => {
      if (options.signal?.aborted === true) throw new FlowExecutionError("CANCELLED", "flow was cancelled");
      const remaining = deadline === undefined ? undefined : deadline - Date.now();
      if (remaining !== undefined && remaining <= 0) throw new FlowExecutionError("TIMEOUT", "flow timeout budget exceeded");
      if (remaining === undefined && options.signal === undefined) return operation;
      return new Promise<T>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const abort = () => { if (timer !== undefined) clearTimeout(timer); reject(new FlowExecutionError("CANCELLED", "flow was cancelled")); };
        options.signal?.addEventListener("abort", abort, { once: true });
        if (remaining !== undefined) timer = setTimeout(() => reject(new FlowExecutionError("TIMEOUT", "flow timeout budget exceeded")), remaining);
        operation.then((value) => { if (timer !== undefined) clearTimeout(timer); options.signal?.removeEventListener("abort", abort); resolve(value); }, (error) => { if (timer !== undefined) clearTimeout(timer); options.signal?.removeEventListener("abort", abort); reject(error); });
      });
    };
    // —— 登录态复用决策（全部在浏览器会话创建之前，不产生任何副作用）——
    let authReport: FlowAuthReport | undefined;
    let reuseState: StorageState | undefined;
    let skipAuthSteps = false;
    // 会话蓝图：flow-restart 重建会话时照此重建，保证登录态与落地页一致。
    let sessionBlueprint: { startUrl: string; storageState?: StorageState } = { startUrl: definition.entry.url };
    if (authConfig !== undefined && authConfig.mode === "reuse") {
      const plan = await this.planAuthReuse({
        profile: authConfig.profile,
        landingUrl: authConfig.landingUrl,
        accountInput: authConfig.accountInput,
        entryUrl: definition.entry.url,
        inputs: options.inputs,
      });
      if (plan.state === "hit") {
        reuseState = plan.record.state;
        authReport = { profile: authConfig.profile, mode: "reused", ageHours: plan.ageHours };
      } else {
        authReport = { profile: authConfig.profile, mode: "fallback", reason: plan.reason };
      }
    } else if (authConfig !== undefined) {
      authReport = { profile: authConfig.profile, mode: "fresh" };
    }

    try {
      if (reuseState !== undefined) {
        // —— 复用路径：注入登录态 → 直接落登录后入口 → auth.verify 验证 ——
        const landingUrl = authConfig!.landingUrl ?? definition.entry.url;
        session = await runWithBudget(this.driver.createSession({ startUrl: landingUrl, storageState: reuseState }));
        sessionBlueprint = { startUrl: landingUrl, storageState: reuseState };
        let verifyResult: HarnessStepExecution;
        try {
          verifyResult = await runWithBudget(this.driver.executeAssertion(session, authConfig!.verify));
        } catch (error) {
          verifyResult = { status: "failed", evidence: [], error: { code: "DRIVER_CRASH", message: error instanceof Error ? error.message : String(error) } };
        }
        if (verifyResult.status === "passed") {
          skipAuthSteps = true;
          authReport = { ...authReport!, skippedStepIds: definition.steps.slice(0, lastAuthStepIndex + 1).map((step) => step.id) };
        } else {
          // 登录态已失效：立即作废该 profile，回退全量登录（只回退一次，不循环）。
          await runWithBudget(this.driver.closeSession(session));
          session = undefined;
          reuseState = undefined;
          sessionBlueprint = { startUrl: definition.entry.url };
          if (this.authStore !== undefined) await this.authStore.invalidate(authConfig!.profile).catch(() => undefined);
          authReport = { profile: authConfig!.profile, mode: "fallback", reason: "verify-failed" };
        }
      }
      // 走全量登录时登录输入必须齐备（复用命中时允许缺省）。
      if (!skipAuthSteps && authConfig !== undefined) {
        for (const input of definition.requiredInputs) {
          if (input.required && !options.inputs[input.name]) {
            throw new FlowExecutionError("MISSING_INPUT", `required input '${input.name}' is missing`);
          }
        }
      }
      if (session === undefined) {
        session = await runWithBudget(this.driver.createSession({ startUrl: definition.entry.url }));
      }
      const startIndex = skipAuthSteps ? lastAuthStepIndex + 1 : 0;
      for (let stepIndex = startIndex; stepIndex < definition.steps.length; stepIndex += 1) {
        const step = definition.steps[stepIndex]!;
        let attempt = 1;
        let visualAttemptCount = 0;
        const stepAttempts: FlowStepAttempt[] = [];
        const stepStartedAtMs = Date.now();
        const stepStartedAt = new Date(stepStartedAtMs).toISOString();
        const evidencePolicy = mergeEvidencePolicy(options.caseDefinition.evidence, step.evidence);
        // 报告里的 action 必须是 resolveInputs 之后的版本,否则 target 会留下
        // `{kind:"input"}` 占位而不是实际值。
        const resolvedAction = stepAction(step, options.inputs);
        const resolvedInputs = stepInputs(step, options.caseDefinition, options.inputs);
        let execution = await runWithBudget(this.driver.executeAction(session, resolvedAction));
        while (execution.status !== "passed" && execution.error !== undefined) {
          const decision = buildRetryDecision({
            code: execution.error.code,
            attempt,
            sideEffect: step.sideEffect ?? "none",
            idempotent: step.action.idempotent === true,
            config: retryConfig,
          });
          const failedCode = execution.error.code;
          const failedMessage = execution.error.message;
          if (decision.retry) {
            stepAttempts.push({ attempt, code: failedCode, message: failedMessage, outcome: "retried", reason: decision.reason });
            await runWithBudget(this.sleep(decision.backoffMs));
            attempt = decision.nextAttempt;
            execution = await runWithBudget(this.driver.executeAction(session, stepAction(step, options.inputs)));
            continue;
          }
          if (decision.reason === "step-attempt-budget-exhausted" && flowRestartCount < retryConfig.maxFlowRestarts) {
            stepAttempts.push({ attempt, code: failedCode, message: failedMessage, outcome: "flow-restarted", reason: decision.reason });
            await runWithBudget(this.driver.closeSession(session));
            flowRestartCount += 1;
            // 按会话蓝图重建：复用路径重建后仍带登录态并落登录后入口，
            // 全量登录路径重建后仍从 entry 开始。两者行为都不变。
            session = await runWithBudget(this.driver.createSession(sessionBlueprint));
            attempt = 1;
            execution = await runWithBudget(this.driver.executeAction(session, stepAction(step, options.inputs)));
            continue;
          }
          stepAttempts.push({ attempt, code: failedCode, message: failedMessage, outcome: "abandoned", reason: decision.reason });
          break;
        }
        while (terminal === "passed"
          && execution.status !== "passed"
          && execution.error?.code === "NOT_FOUND"
          && options.caseDefinition.visual?.allowed === true
          && visualAttemptCount < retryConfig.visualMaxAttempts) {
          visualAttemptCount += 1;
          const captured = await this.driver.captureEvidence(session, `visual fallback for ${step.title}`);
          const rawScreenshot = captured.find((item) => item.kind === "screenshot" && item.content !== undefined);
          const imageSize = rawScreenshot?.content === undefined ? undefined : imageSizeFromContent(rawScreenshot.content);
          const persisted = await this.reports.persistVisualEvidence(options.flowRunId, step.id, captured);
          visualArtifacts.push(...persisted.files);
          const screenshot = persisted.evidence.find((item) => item.kind === "screenshot");
          const viewport = session.capabilities?.extensions?.viewport as { width?: number; height?: number } | undefined;
          const request: VisionRequest = {
            screenshotPath: screenshot?.path ?? screenshot?.resourceUri ?? "[visual-screenshot-unavailable]",
            targetDescription: step.title,
            ...(viewport?.width === undefined || viewport.height === undefined ? {} : { viewport: { width: viewport.width, height: viewport.height } }),
            allowedCandidateKinds: ["box", "point"],
            ...(imageSize === undefined ? {} : { image: { width: imageSize.width, height: imageSize.height } }),
            ...(step.context?.frame === undefined ? {} : { providerHints: { frame: step.context.frame } }),
          };
          visualRequest = { stepId: step.id, targetDescription: step.title, evidence: persisted.evidence };
          visualArtifacts.push(await this.reports.writeVisualJson(options.flowRunId, step.id, "request", request));
          const decision = await decideVisionFallback({
            structuredLocatorFailed: true,
            ...(this.visionProvider === undefined ? {} : { provider: this.visionProvider }),
            agentVisionAvailable: this.agentVisionAvailable,
            autoExecuteConfidence: options.caseDefinition.visual.autoExecuteConfidence,
            highRisk: isHighRiskStep(step),
            request,
          });
          if ("result" in decision) {
            // 服务端可能返回与配置不同的模型名,以实际值为准。
            if (decision.result.model !== "") models = { ...models, vision: decision.result.model };
            visualArtifacts.push(await this.reports.writeVisualJson(options.flowRunId, step.id, "raw-response", decision.result));
            visualArtifacts.push(await this.reports.writeVisualJson(options.flowRunId, step.id, "normalized-candidates", decision.result.candidates));
          } else if (this.visionProvider !== undefined) {
            visualArtifacts.push(await this.reports.writeVisualJson(options.flowRunId, step.id, "raw-response", { unavailable: decision.kind === "agent-vision-required" || decision.kind === "blocked" }));
          }
          visualArtifacts.push(await this.reports.writeVisualJson(options.flowRunId, step.id, "decision", decision));
          if (decision.kind === "execute") {
            const action = { ...stepAction(step, options.inputs), target: { kind: "coord", x: decision.candidate.x, y: decision.candidate.y } };
            execution = await runWithBudget(this.driver.executeAction(session, action));
            visualDecision = { source: "provider", kind: "execute", confidence: decision.confidence };
            // 有限闭环：最多一轮候选动作 + 一轮验证，每轮产生独立 evidence
            if (execution.status === "passed") {
              const verifyCaptured = await this.driver.captureEvidence(session, `visual verification for ${step.title}`);
              const verifyPersisted = await this.reports.persistStepEvidence(options.flowRunId, step.id, "visual-verification", verifyCaptured);
              visualArtifacts.push(...verifyPersisted.files);
              const afterScreenshot = verifyPersisted.evidence.find((item) => item.kind === "screenshot");
              // 目标区域状态只来自 step 级结构化断言，不从整页像素差异推断。只跑一轮，不重试。
              let verifiedState: VisualVerificationEvidence = {};
              if (step.verify !== undefined) {
                const verifyExecution = await runWithBudget(this.driver.executeAssertion(session, step.verify));
                const assertionPersisted = await this.reports.persistStepEvidence(options.flowRunId, step.id, "visual-verify-assertion", verifyExecution.evidence);
                visualArtifacts.push(...assertionPersisted.files);
                verifiedState = verifyExecution.status === "passed"
                  ? { targetStateConfirmed: true }
                  : {
                    expectedState: step.verify.expected === undefined ? "assertion-passed" : String(step.verify.expected),
                    actualState: verifyExecution.error === undefined ? "assertion-failed" : `${verifyExecution.error.code}: ${verifyExecution.error.message}`,
                  };
              }
              const outcome = classifyVisualVerification({
                ...(screenshot?.path === undefined ? {} : { beforeScreenshotPath: screenshot.path }),
                ...(afterScreenshot?.path === undefined ? {} : { afterScreenshotPath: afterScreenshot.path }),
                ...verifiedState,
              });
              visualArtifacts.push(await this.reports.writeVisualJson(options.flowRunId, step.id, "verification", { outcome, ...(screenshot?.path === undefined ? {} : { before: screenshot.path }), ...(afterScreenshot?.path === undefined ? {} : { after: afterScreenshot.path }), ...verifiedState }));
              // 验证不通过的视觉动作不能算成功；unavailable 保持既有语义，不改变步骤状态。
              if (outcome === "mismatch") {
                execution = {
                  status: "failed",
                  evidence: [...execution.evidence, ...verifyPersisted.evidence],
                  error: { code: "ASSERTION_FAILED", message: `视觉动作后验证未通过：期望 ${verifiedState.expectedState}，实际 ${verifiedState.actualState}` },
                };
              }
            }
          } else if (decision.kind === "confirmation-required" || decision.kind === "agent-vision-required") {
            execution = { status: "blocked", evidence: [...execution.evidence, ...persisted.evidence], error: execution.error };
            terminal = "visual_required";
            visualDecision = decision.kind === "confirmation-required"
              ? { source: "provider", kind: "confirmation-required", confidence: decision.confidence }
              : { source: "awaiting-host", kind: "agent-vision-required" };
            this.paused.set(options.flowRunId, { session, caseDefinition: options.caseDefinition, scriptVersion: options.scriptVersion, inputs: options.inputs, steps, assertions, nextStepIndex: stepIndex + 1, startedAt: run.startedAt!, models });
          } else if (decision.kind === "blocked") {
            execution = { status: "blocked", evidence: [...execution.evidence, ...persisted.evidence], error: { code: decision.reason, message: "当前步骤需要视觉判断，但尚未配置内置视觉模型，且主 Agent 不具备视觉能力。请先配置内置视觉模型，或换用支持视觉的 Agent 后重试。" } };
            terminal = "blocked";
            terminalError = execution.error;
            visualDecision = { source: "none", kind: "blocked", reason: decision.reason };
          }
        }
        // navigate 归 navigation,其余通过的步骤归 success；后者需 case 显式开启。
        const trigger: EvidenceEvent = execution.error?.code?.startsWith("FRAME_") === true ? "frame-resolution"
          : execution.status !== "passed" ? "failure"
          : step.action.kind === "navigate" ? "navigation"
          : "success";
        const visualCaptureAlreadyPlanned = trigger === "failure"
          && execution.error?.code === "NOT_FOUND"
          && options.caseDefinition.visual?.allowed === true;
        if (!visualCaptureAlreadyPlanned && shouldCaptureEvidence(evidencePolicy, trigger)) {
          const include = step.context?.frame !== undefined && trigger === "failure" && !evidencePolicy.include.includes("frame-diagnostic")
            ? [...evidencePolicy.include, "frame-diagnostic"]
            : evidencePolicy.include;
          const captured = await this.driver.captureEvidence(session, `${trigger} evidence for ${step.title}`, include);
          const persisted = await this.reports.persistStepEvidence(options.flowRunId, step.id, "strategy", captured, { redacted: captured.some((item) => item.kind === "console" || item.kind === "network-summary") });
          execution = { ...execution, evidence: [...execution.evidence, ...persisted.evidence] };
          visualArtifacts.push(...persisted.files);
        }
        if (execution.status === "passed" && options.evidenceEvents?.includes("case-authoring") === true && shouldCaptureEvidence(evidencePolicy, "case-authoring")) {
          const captured = await this.driver.captureEvidence(session, `case-authoring evidence for ${step.title}`, evidencePolicy.include);
          const persisted = await this.reports.persistStepEvidence(options.flowRunId, step.id, "case-authoring", captured, { redacted: captured.some((item) => item.kind === "console" || item.kind === "network-summary") });
          execution = { ...execution, evidence: [...execution.evidence, ...persisted.evidence] };
          visualArtifacts.push(...persisted.files);
        }
        let frameReport: FlowStepReport["frame"] | undefined;
        if (execution.evidence.some((item) => item.kind === "frame-diagnostic")) {
          const frameEvidence = execution.evidence.find((item) => item.kind === "frame-diagnostic")!;
          const persisted = await this.reports.persistFrameEvidence(options.flowRunId, step.id, frameEvidence);
          visualArtifacts.push(...persisted.files);
          execution = { ...execution, evidence: [...execution.evidence.filter((item) => item !== frameEvidence), ...persisted.evidence] };
          const diagnostic = frameEvidence.diagnostic as { target?: unknown; traceStepRef?: string } | undefined;
          frameReport = {
            ...(diagnostic?.target === undefined ? {} : { target: diagnostic.target }),
            ...(execution.error?.code === undefined ? {} : { errorCode: execution.error.code }),
            ...(persisted.evidence[0]?.path === undefined ? {} : { diagnosticRef: persisted.evidence[0].path }),
            ...(diagnostic?.traceStepRef === undefined ? {} : { traceStepRef: diagnostic.traceStepRef }),
          };
        }
        const reportedStep = stepReport(step, execution, frameReport, { startedAt: stepStartedAt, durationMs: Math.max(0, Date.now() - stepStartedAtMs), attempts: stepAttempts }, { action: resolvedAction, ...(resolvedInputs === undefined ? {} : { inputs: resolvedInputs }) });
        steps.push(reportedStep);
        if (reportedStep.output !== undefined) outputs[reportedStep.output.name] = reportedStep.output.value;
        // 全量登录路径：最后一个 auth 步骤通过即视为登录成功，此时捕获并刷新登录态。
        // best-effort——捕获失败只影响下次复用，不影响本次流程。
        if (stepIndex === lastAuthStepIndex && step.phase === "auth" && execution.status === "passed" && authConfig !== undefined && authReport !== undefined && authReport.mode !== "reused") {
          authReport = { ...authReport, captured: await this.captureAuthState(session, authConfig, { caseDefinition: definition, inputs: options.inputs }) };
        }
        if (execution.status !== "passed") {
          if (terminal !== "visual_required") terminal = execution.status;
          const lastSuccessfulStepId = steps.slice(0, -1).reverse().find((item) => item.status === "passed")?.id;
          handoff = buildHandoffBundle({
            flowRunId: options.flowRunId,
            ...(lastSuccessfulStepId === undefined ? {} : { lastSuccessfulStepId }),
            failedStepId: step.id,
            pages: session === undefined || session.currentContext === undefined ? [] : [{ pageId: session.currentContext.contextId, url: session.currentContext.url ?? "", closed: false }],
            frames: step.context?.frame === undefined ? [] : [{ ...step.context.frame }],
            locator: { matchCount: execution.error?.code === "NOT_FOUND" ? 0 : 1, actionable: execution.error?.code !== "NOT_ACTIONABLE" },
            recoveryAttempts: [],
          });
          visualArtifacts.push(await this.reports.persistHandoff(options.flowRunId, handoff));
          break;
        }
      }
      if (terminal === "passed") {
        for (let index = 0; index < options.caseDefinition.successAssertions.length; index += 1) {
          const assertion = options.caseDefinition.successAssertions[index]!;
          const execution = await runWithBudget(this.driver.executeAssertion(session, assertion));
          assertions.push({
            id: `assertion-${index + 1}`,
            title: `成功断言 ${index + 1}`,
            annotation: "记录成功条件验证结果",
            status: execution.status,
            evidence: execution.evidence,
            ...(execution.assertion === undefined ? {} : { assertion: execution.assertion }),
            ...(execution.error === undefined ? {} : { error: { code: execution.error.code, message: execution.error.message } }),
          });
          if (execution.status !== "passed") { terminal = execution.status; break; }
        }
      }
    } catch (error) {
      // MISSING_INPUT 是输入契约违规，与 run.start() 之前的前置校验保持一致：
      // 直接 reject 给调用方，而不是落一份 failed 报告。
      if (error instanceof FlowExecutionError && error.code === "MISSING_INPUT") throw error;
      const code = error instanceof FlowExecutionError ? error.code : "DRIVER_CRASH";
      terminal = code === "CANCELLED" ? "cancelled" : "failed";
      terminalError = { code, message: error instanceof Error ? error.message : String(error) };
    } finally {
      if (session !== undefined && terminal !== "visual_required") await this.driver.closeSession(session);
    }
    run.finish(terminal);
    const snapshot = run.snapshot();
    const failureSummary = buildFailureSummary(steps);
    const report: FlowReport = {
      schemaVersion: "flow-report.v2",
      flowRunId: run.id,
      caseName: run.caseName,
      scriptVersion: run.scriptVersion,
      status: terminal,
      platform: options.caseDefinition.platform,
      driver: options.caseDefinition.driver,
      ...(session?.capabilities === undefined ? {} : { capabilities: session.capabilities }),
      ...(Object.keys(models).length === 0 ? {} : { models }),
      artifacts: { files: [{ type: "report", path: "report.json" }, ...visualArtifacts] },
      ...(visualRequest === undefined ? {} : { visualRequest }),
      ...(visualDecision === undefined ? {} : { visualDecision }),
      ...(terminalError === undefined ? {} : { error: terminalError }),
      ...(failureSummary === undefined ? {} : { failureSummary }),
      ...(flowRestartCount === 0 ? {} : { flowRestarts: flowRestartCount }),
      startedAt: snapshot.startedAt!,
      finishedAt: snapshot.finishedAt!,
      durationMs: Math.max(0, Date.parse(snapshot.finishedAt!) - Date.parse(snapshot.startedAt!)),
      inputs: reportInputs(options.caseDefinition, options.inputs),
      steps,
      assertions,
      outputs,
      ...(handoff === undefined ? {} : { handoff }),
      ...(authReport === undefined ? {} : { auth: authReport }),
    };
    await this.reports.write(report);
    return report;
  }

  async resumeVisual(options: { flowRunId: string; stepId: string; candidate: { x: number; y: number; kind?: "box" | "point"; width?: number; height?: number }; confirmed?: boolean }): Promise<FlowReport> {
    const paused = this.paused.get(options.flowRunId);
    if (paused === undefined) throw new FlowExecutionError("VISUAL_STEP_NOT_PAUSED", "visual step is not paused or has expired");
    const step = paused.caseDefinition.steps[paused.nextStepIndex - 1];
    if (step === undefined || step.id !== options.stepId) throw new FlowExecutionError("VISUAL_STEP_NOT_PAUSED", "step does not match paused flow");
    if (isHighRiskStep(step) && options.confirmed !== true) throw new FlowExecutionError("CONFIRMATION_REQUIRED", "side-effecting visual action requires confirmation");
    this.paused.delete(options.flowRunId);
    const point = options.candidate.kind === "box"
      ? { x: options.candidate.x + (options.candidate.width ?? 0) / 2, y: options.candidate.y + (options.candidate.height ?? 0) / 2 }
      : { x: options.candidate.x, y: options.candidate.y };
    const action = { ...stepAction(step, paused.inputs), target: { kind: "coord", ...point } };
    let execution: HarnessStepExecution;
    try {
      execution = await this.driver.executeAction(paused.session, action);
    } catch (error) {
      execution = { status: "failed", evidence: [], error: { code: "DRIVER_CRASH", message: error instanceof Error ? error.message : String(error) } };
    }
    const resumedStep = stepReport(step, execution, undefined, undefined, { action });
    const steps = [...paused.steps, resumedStep];
    const outputs: Record<string, string> = {};
    for (const item of steps) if (item.output !== undefined) outputs[item.output.name] = item.output.value;
    let terminal: "passed" | "failed" | "blocked" = execution.status === "passed" ? "passed" : execution.status;
    for (let index = paused.nextStepIndex; terminal === "passed" && index < paused.caseDefinition.steps.length; index += 1) {
      const next = paused.caseDefinition.steps[index]!;
      const nextAction = stepAction(next, paused.inputs);
      const nextInputs = stepInputs(next, paused.caseDefinition, paused.inputs);
      try { execution = await this.driver.executeAction(paused.session, nextAction); }
      catch (error) { execution = { status: "failed", evidence: [], error: { code: "DRIVER_CRASH", message: error instanceof Error ? error.message : String(error) } }; }
      const reportedNext = stepReport(next, execution, undefined, undefined, { action: nextAction, ...(nextInputs === undefined ? {} : { inputs: nextInputs }) });
      steps.push(reportedNext);
      if (reportedNext.output !== undefined) outputs[reportedNext.output.name] = reportedNext.output.value;
      if (execution.status !== "passed") terminal = execution.status;
    }
    const assertions = [...paused.assertions];
    if (terminal === "passed") {
      for (let index = 0; index < paused.caseDefinition.successAssertions.length; index += 1) {
        const assertion = paused.caseDefinition.successAssertions[index]!;
        let result: HarnessStepExecution;
        try { result = await this.driver.executeAssertion(paused.session, assertion); }
        catch (error) { result = { status: "failed", evidence: [], error: { code: "DRIVER_CRASH", message: error instanceof Error ? error.message : String(error) } }; }
        assertions.push({ id: `assertion-${index + 1}`, title: `成功断言 ${index + 1}`, annotation: "记录成功条件验证结果", status: result.status, evidence: result.evidence, ...(result.assertion === undefined ? {} : { assertion: result.assertion }), ...(result.error === undefined ? {} : { error: { code: result.error.code, message: result.error.message } }) });
        if (result.status !== "passed") { terminal = result.status; break; }
      }
    }
    let cleanupError: { code: string; message: string } | undefined;
    try { await this.driver.closeSession(paused.session); }
    catch (error) { cleanupError = { code: "SESSION_CLEANUP_FAILED", message: "resumed session cleanup failed" }; }
    const previous = await this.reports.read(options.flowRunId);
    const lastError = [...assertions, steps[steps.length - 1]].reverse().find((item) => item?.error !== undefined)?.error;
    const finalError = lastError ?? cleanupError;
    if (cleanupError !== undefined) terminal = "failed";
    const finalDecision = terminal === "passed"
      ? { source: "host-agent" as const, kind: "execute" as const }
      : { source: "awaiting-host" as const, kind: "resume-failed" as const, reason: finalError?.code ?? "RESUME_FAILED" };
    const candidateArtifact = await this.reports.writeVisualJson(options.flowRunId, options.stepId, "candidate", {
      source: "host-agent",
      candidate: options.candidate,
      confirmed: options.confirmed === true,
    });
    const decisionArtifact = await this.reports.writeVisualJson(options.flowRunId, options.stepId, "decision", finalDecision);
    // Preserve all visual artifacts accumulated while the flow was paused.
    // In particular, the host candidate is written by HarnessFacade before
    // resumeVisual is invoked. Older/stale reports may not list that file, so
    // include the deterministic candidate manifest entry explicitly.
    const artifacts = {
      files: [
        ...previous.artifacts.files.filter((file) => file.path !== decisionArtifact.path && file.path !== candidateArtifact.path),
        candidateArtifact,
        decisionArtifact,
      ],
    };
    const finishedAt = new Date().toISOString();
    const report: FlowReport = { schemaVersion: "flow-report.v2", flowRunId: options.flowRunId, caseName: paused.caseDefinition.name, scriptVersion: paused.scriptVersion, status: terminal, platform: paused.caseDefinition.platform, driver: paused.caseDefinition.driver, ...(paused.session.capabilities === undefined ? {} : { capabilities: paused.session.capabilities }), ...(paused.models === undefined || Object.keys(paused.models).length === 0 ? {} : { models: paused.models }), artifacts, visualDecision: finalDecision, ...(finalError === undefined ? {} : { error: finalError }), startedAt: paused.startedAt, finishedAt, durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(paused.startedAt)), inputs: reportInputs(paused.caseDefinition, paused.inputs), steps, assertions, outputs };
    await this.reports.write(report, { overwrite: true });
    return report;
  }
}
