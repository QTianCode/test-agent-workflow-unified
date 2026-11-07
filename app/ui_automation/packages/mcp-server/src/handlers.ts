import { randomUUID } from "node:crypto";
import {
  AppError,
  ErrorCode,
  isAppError,
  type ActionReq,
  type AssertionReq,
  type CreateSessionOptions,
  type Driver,
  type DriverCapabilities,
  type Locator,
  type ObsReq,
  type ScreenshotResult,
  type SessionId,
  type SessionSummary,
} from "@ui-auto-agent/driver-contract";
import {
  checkDnsRebinding,
  isPrivateHost,
  REDACTED_VALUE,
  validateUrl,
  type ParsedAllowlist,
} from "@ui-auto-agent/security-policy";
import {
  InMemoryTraceStore,
  StepRecorder,
  type StepEvidence,
} from "@ui-auto-agent/observability";
import {
  InMemorySessionStore,
  type SessionRecord,
} from "@ui-auto-agent/session-store";
import { resolveLocator } from "@ui-auto-agent/locator-resolver";
import {
  materializeScriptValue,
  normalizeRecording,
  parseScript,
  type AutomationScript,
  type RawRecording,
  type ScriptAction,
  type ScriptContext,
  type ScriptFrameTarget,
  type ScriptPageTarget,
  type ScriptTarget,
} from "@ui-auto-agent/automation-script";
import { buildFeatureMenu, evaluateEnvironment, isSafeWorkspacePath, type CaseDefinition, type CaseSource, type FlowReport } from "@ui-auto-agent/harness";
import type { McpScriptStore } from "./script-store.js";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { tmpdir } from "node:os";

/**
 * mcp-server 工具处理器 — 设计文档 §4.2 + §8 + §9 + §11
 * 负责：会话路由、安全策略执行、错误归一化、trace 记录。
 * driver 只依赖抽象 Driver 接口 + 会话管理扩展（不 import 具体 web-driver 类型）。
 */

/** 可管理会话的 driver（web-driver 实现；Driver 契约本身无会话生命周期） */
export interface ManageableDriver extends Driver {
  createSession(
    sessionId: SessionId,
    options?: CreateSessionOptions,
  ): Promise<void>;
  closeSession(sessionId: SessionId): Promise<void>;
  dispose(): Promise<void>;
  listPages(sessionId: SessionId): Promise<Array<{ pageId: string; url: string; title: string; openerPageId?: string }>>;
  resolvePageTarget(sessionId: SessionId, target: ScriptPageTarget): Promise<string>;
  resolveFrameTarget(sessionId: SessionId, pageId: string | undefined, target: ScriptFrameTarget): Promise<string>;
  resolveLocatorTarget(sessionId: SessionId, pageId: string | undefined, target: ScriptTarget, frameSelector?: string): Promise<Locator>;
  switchPage(sessionId: SessionId, pageId: string): Promise<Array<{ pageId: string; url: string; title: string }>>;
  closePage(sessionId: SessionId, pageId: string): Promise<void>;
  waitForPageCount(sessionId: SessionId, count: number, timeoutMs?: number): Promise<boolean>;
  startRecording(sessionId: SessionId, pageId: string | undefined, options: { id: string; name: string; startUrl: string }): Promise<void>;
  stopRecording(sessionId: SessionId): Promise<RawRecording>;
  screenshot?(sessionId: SessionId, pageId: string | undefined, options?: { fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number } }): Promise<unknown>;
}

export interface HandlerContext {
  driver: ManageableDriver;
  sessionStore: InMemorySessionStore;
  traceStore: InMemoryTraceStore;
  allowlist: ParsedAllowlist;
  scripts: Map<string, AutomationScript>;
  workspaceRoot: string;
  scriptStore?: McpScriptStore;
  harness?: HarnessFacadePort;
}

async function getScripts(ctx: HandlerContext): Promise<Map<string, AutomationScript>> {
  if (ctx.scriptStore === undefined) return ctx.scripts;
  const loaded = await ctx.scriptStore.load();
  for (const [id, script] of loaded) ctx.scripts.set(id, script);
  return ctx.scripts;
}

async function getScript(ctx: HandlerContext, id: string): Promise<AutomationScript | undefined> {
  return (await getScripts(ctx)).get(id);
}

async function hasScript(ctx: HandlerContext, id: string): Promise<boolean> {
  return (await getScripts(ctx)).has(id);
}

function safeMcpPath(ctx: HandlerContext, candidate: string, sessionId = ""): string {
  const workspaceRoot = resolvePath(ctx.workspaceRoot);
  const dataRoot = resolvePath(workspaceRoot, "data");
  const tempRoot = resolvePath(process.env.TEMP ?? tmpdir(), "ui-auto-agent");
  const target = isAbsolute(candidate) ? resolvePath(candidate) : resolvePath(workspaceRoot, candidate);
  if (!isSafeWorkspacePath(target, dataRoot, [tempRoot])) {
    throw new AppError(ErrorCode.UNAUTHORIZED, "file path is outside allowed data roots", { sessionId });
  }
  return target;
}

function safeMcpPaths(ctx: HandlerContext, candidate: string | string[], sessionId: string): string | string[] {
  return Array.isArray(candidate) ? candidate.map((value) => safeMcpPath(ctx, value, sessionId)) : safeMcpPath(ctx, candidate, sessionId);
}

export interface HarnessFacadePort {
  listCases(): Promise<{ templates: string[]; examples: string[]; cases: string[] }>;
  validateCase(name: string, source?: CaseSource): Promise<CaseDefinition>;
  createCase(templateName: string, caseName: string): Promise<CaseDefinition>;
  runFlow(options: { caseName: string; source?: "case" | "example"; inputs: Record<string, string>; flowRunId?: string; requestRunId?: string; deferFinish?: boolean }): Promise<FlowReport>;
  finishRequest?(requestRunId: string, status?: "passed" | "failed" | "cancelled"): Promise<void>;
  dryRunFlow?(options: { caseName: string; source?: "case" | "example" }): Promise<import("@ui-auto-agent/harness").DryRunResult>;
  getFlowReport(flowRunId: string): Promise<FlowReport>;
  readFlowArtifact?(flowRunId: string, artifactPath: string): Promise<Buffer>;
  submitVisualCandidate?(options: { flowRunId: string; stepId: string; candidate: { x: number; y: number; kind?: "box" | "point"; width?: number; height?: number }; confidence?: number; reason?: string; confirmed?: boolean }): Promise<{ status: "accepted" | "confirmation-required" }>;
  runBatch?(options: { caseName: string; source?: "case" | "example"; csvText: string; csvPath?: string; rowNumbers?: number[]; stopOnError?: boolean; rejectSecretsInCsv?: boolean; copyInputArtifact?: boolean }): Promise<unknown>;
  getBatchReport?(batchRunId: string): Promise<unknown>;
  resumeFlow?(flowRunId: string): Promise<FlowReport>;
}

export interface ToolError {
  code: string;
  message: string;
  sessionId?: string;
  stepRef?: string;
  screenshotRef?: string;
  traceStepRef?: string;
  diagnostic?: unknown;
}

export interface ToolResponse {
  ok: boolean;
  data?: unknown;
  summary?: string;
  error?: ToolError;
  traceStepRef?: string;
}

export interface ScreenshotResponse {
  kind: "screenshot";
  image: Buffer;
  mimeType: string;
  metadata: { width: number; height: number };
  traceStepRef?: string;
}

export interface VisualRequestResponse {
  kind: "visual_request";
  image: Buffer;
  mimeType: string;
  data: unknown;
}

export type HandlerResult = ToolResponse | ScreenshotResponse | VisualRequestResponse;

type HarnessArgs = {
  case_name: string;
  source?: "case" | "example" | "template";
};

function harnessResponse<T>(ctx: HandlerContext, fn: (harness: HarnessFacadePort) => Promise<T>): Promise<ToolResponse> {
  if (ctx.harness === undefined) return Promise.resolve({ ok: false, error: { code: "HARNESS_UNAVAILABLE", message: "Harness facade is unavailable" } });
  return Promise.resolve().then(() => fn(ctx.harness!)).then((data) => ({ ok: true, data })).catch((error) => ({
    ok: false,
    error: { code: typeof error === "object" && error !== null && "code" in error ? String(error.code) : "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) },
  }));
}

export function handleListHarnessCases(ctx: HandlerContext, _args: Record<string, never>): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => harness.listCases());
}

export function handleGetHarnessCase(ctx: HandlerContext, args: HarnessArgs): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => harness.validateCase(args.case_name, args.source ?? "case"));
}

export function handleValidateHarnessCase(ctx: HandlerContext, args: HarnessArgs): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => harness.validateCase(args.case_name, args.source ?? "case"));
}

export function handleCreateHarnessCase(ctx: HandlerContext, args: { template_name: string; case_name: string }): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => harness.createCase(args.template_name, args.case_name));
}

export function handleStartHarnessFlow(ctx: HandlerContext, args: {
  case_name: string;
  source?: "case" | "example";
  inputs?: Record<string, string>;
  flow_run_id?: string;
  request_run_id?: string;
  agent_model?: string;
  defer_finish?: boolean;
}): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => harness.runFlow({
    caseName: args.case_name,
    ...(args.source === undefined ? {} : { source: args.source }),
    inputs: args.inputs ?? {},
    ...(args.flow_run_id === undefined ? {} : { flowRunId: args.flow_run_id }),
    ...(args.request_run_id === undefined ? {} : { requestRunId: args.request_run_id }),
    ...(args.agent_model === undefined ? {} : { agentModel: args.agent_model }),
    ...(args.defer_finish === undefined ? {} : { deferFinish: args.defer_finish }),
  }));
}

export function handleFinishHarnessRequest(ctx: HandlerContext, args: { request_run_id: string; status?: "passed" | "failed" | "cancelled" }): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => {
    if (harness.finishRequest === undefined) throw new Error("REQUEST_ARCHIVE_UNAVAILABLE");
    return harness.finishRequest(args.request_run_id, args.status ?? "passed").then(() => ({ status: "finished", requestRunId: args.request_run_id }));
  });
}

export function handleGetHarnessFlowReport(ctx: HandlerContext, args: { flow_run_id: string }): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => harness.getFlowReport(args.flow_run_id));
}

export async function handleGetVisualRequest(ctx: HandlerContext, args: { flow_run_id: string }): Promise<ToolResponse | VisualRequestResponse> {
  if (ctx.harness === undefined) return { ok: false, error: { code: "HARNESS_UNAVAILABLE", message: "Harness facade is unavailable" } };
  try {
    const report = await ctx.harness.getFlowReport(args.flow_run_id);
    if (report.status !== "visual_required" || report.visualRequest === undefined) throw new Error("VISUAL_REQUEST_NOT_FOUND");
    const screenshot = report.visualRequest.evidence.find((item) => item.kind === "screenshot" && item.path !== undefined);
    if (screenshot?.path === undefined || ctx.harness.readFlowArtifact === undefined) throw new Error("VISUAL_SCREENSHOT_NOT_FOUND");
    const image = await ctx.harness.readFlowArtifact(args.flow_run_id, screenshot.path);
    return { kind: "visual_request", image, mimeType: screenshot.mimeType ?? "image/png", data: { ok: true, status: "visual_required", flowRunId: args.flow_run_id, ...report.visualRequest, imageResourceUri: screenshot.resourceUri } };
  } catch (error) {
    return { ok: false, error: { code: typeof error === "object" && error !== null && "code" in error ? String(error.code) : "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } };
  }
}

export function handleSubmitVisualCandidate(ctx: HandlerContext, args: { flow_run_id: string; step_id: string; candidate: { x: number; y: number; kind?: "box" | "point"; width?: number; height?: number }; confidence?: number; reason?: string; confirmed?: boolean }): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => {
    if (harness.submitVisualCandidate === undefined) throw new Error("VISUAL_FALLBACK_UNAVAILABLE");
    return harness.submitVisualCandidate({ flowRunId: args.flow_run_id, stepId: args.step_id, candidate: args.candidate, ...(args.confidence === undefined ? {} : { confidence: args.confidence }), ...(args.reason === undefined ? {} : { reason: args.reason }), ...(args.confirmed === undefined ? {} : { confirmed: args.confirmed }) });
  });
}

export function handleResumeFlow(ctx: HandlerContext, args: { flow_run_id: string; confirmed?: boolean }): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => { if (args.confirmed !== true) throw new Error("CONFIRMATION_REQUIRED"); if (harness.resumeFlow === undefined) throw new Error("RESUME_UNAVAILABLE"); return harness.resumeFlow(args.flow_run_id); });
}

export function handleStartBatch(ctx: HandlerContext, args: { case_name: string; csv_text: string; csv_path?: string; source?: "case" | "example"; row_numbers?: number[]; stop_on_error?: boolean; reject_secrets_in_csv?: boolean; copy_input_artifact?: boolean }): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => { if (harness.runBatch === undefined) throw new Error("BATCH_UNAVAILABLE"); return harness.runBatch({ caseName: args.case_name, csvText: args.csv_text, ...(args.csv_path === undefined ? {} : { csvPath: safeMcpPath(ctx, args.csv_path) }), ...(args.source === undefined ? {} : { source: args.source }), ...(args.row_numbers === undefined ? {} : { rowNumbers: args.row_numbers }), ...(args.stop_on_error === undefined ? {} : { stopOnError: args.stop_on_error }), ...(args.reject_secrets_in_csv === undefined ? {} : { rejectSecretsInCsv: args.reject_secrets_in_csv }), ...(args.copy_input_artifact === undefined ? {} : { copyInputArtifact: args.copy_input_artifact }) }); });
}

export function handleGetBatchReport(_ctx: HandlerContext, args: { batch_run_id: string }): Promise<ToolResponse> {
  return harnessResponse(_ctx, (harness) => { if (harness.getBatchReport === undefined) throw new Error("BATCH_REPORT_UNAVAILABLE"); return harness.getBatchReport(args.batch_run_id); });
}

export function isScreenshotResponse(
  r: HandlerResult,
): r is ScreenshotResponse {
  return (r as ScreenshotResponse).kind === "screenshot";
}

/** 归一化错误：AppError 直接透传 code；Playwright 超时转 TIMEOUT；其余包装 INTERNAL */
function normalizeError(e: unknown, sessionId?: string, redactMessage = false): ToolError {
  if (isAppError(e)) {
    const err: ToolError = {
      code: e.code,
      message: e.message,
      sessionId: e.sessionId,
    };
    if (e.stepRef !== undefined) err.stepRef = e.stepRef;
    if (e.screenshotRef !== undefined) err.screenshotRef = e.screenshotRef;
    if (e.diagnostic !== undefined) {
      const diagnostic = e.diagnostic as Record<string, unknown>;
      err.diagnostic = Object.fromEntries(Object.entries(diagnostic).filter(([key]) => key !== "screenshotContent"));
      if (typeof diagnostic.traceStepRef === "string") err.traceStepRef = diagnostic.traceStepRef;
      if (typeof diagnostic.screenshotRef === "string") err.screenshotRef = diagnostic.screenshotRef;
    }
    return err;
  }
  if (e instanceof Error) {
    const isTimeout = /timeout|timed out/i.test(e.message);
    const error: ToolError = {
      code: isTimeout ? ErrorCode.TIMEOUT : "INTERNAL_ERROR",
      message: redactMessage
        ? (/required input .* missing/i.test(e.message) ? "required input is missing" : isTimeout ? "replay step timed out" : "replay step failed")
        : e.message,
    };
    if (sessionId !== undefined) error.sessionId = sessionId;
    return error;
  }
  return { code: "INTERNAL_ERROR", message: redactMessage ? "replay step failed" : String(e), ...(sessionId === undefined ? {} : { sessionId }) };
}

/** 统一包装：trace 记录 + 错误归一化 + 失败自动截图落 trace（§9） */
async function wrap<T>(
  ctx: HandlerContext,
  sessionId: SessionId,
  tool: string,
  locator: Locator | undefined,
  fn: () => Promise<T>,
  request?: ActionReq | AssertionReq | ObsReq,
): Promise<ToolResponse> {
  const rec = request === undefined
    ? new StepRecorder(sessionId, tool, locator)
    : new StepRecorder(sessionId, tool, locator, request as ActionReq | AssertionReq);
  if (request !== undefined) (request as (ActionReq | AssertionReq | ObsReq) & { traceStepRef?: string }).traceStepRef = rec.ref;
  try {
    const data = await fn();
    ctx.traceStore.append(rec.end(true));
    return { ok: true, data, traceStepRef: rec.ref };
  } catch (e) {
    const err = normalizeError(e, sessionId, tool.startsWith("replay."));

    // 失败时自动截图落 trace（走资源 URI，不塞 JSON）
    let evidence: StepEvidence | undefined;
    if (process.env.SCREENSHOT_ON_FAILURE !== "false") {
      try {
        const shot = (await (ctx.driver.screenshot
          ? ctx.driver.screenshot(sessionId, undefined, {})
          : ctx.driver.observe(sessionId, undefined, { kind: "screenshot" }))) as ScreenshotResult;
        if (shot.imageContent !== undefined) {
          const screenshotRef = `trace://${sessionId}/${rec.ref}/screenshot`;
          ctx.traceStore.storeScreenshot(screenshotRef, shot.imageContent as Buffer);
          evidence = { screenshotRef };
        }
      } catch {
        // 截图失败忽略（如 SESSION_NOT_FOUND 时无会话可截）
      }
    }

    ctx.traceStore.append(rec.end(false, err.code, evidence));
    return { ok: false, error: err, traceStepRef: rec.ref };
  }
}

/** 检查 session 存在，否则抛 SESSION_NOT_FOUND */
function requireSession(
  ctx: HandlerContext,
  sessionId: SessionId,
): SessionRecord {
  const record = ctx.sessionStore.get(sessionId);
  if (record === undefined) {
    throw new AppError(ErrorCode.SESSION_NOT_FOUND, "session not found", {
      sessionId,
    });
  }
  ctx.sessionStore.touch(sessionId);
  return record;
}

// ---------------------------------------------------------------------------
// 会话与能力
// ---------------------------------------------------------------------------

export async function handleCreateSession(
  ctx: HandlerContext,
  args: { options?: CreateSessionOptions },
): Promise<ToolResponse> {
  const sessionId = randomUUID();
  return wrap(ctx, sessionId, "create_session", undefined, async () => {
    await ctx.driver.createSession(sessionId, args.options ?? {});
    ctx.sessionStore.create(sessionId, {});
    return { session_id: sessionId };
  });
}

export async function handleCloseSession(
  ctx: HandlerContext,
  args: { session_id: SessionId },
): Promise<ToolResponse> {
  return wrap(ctx, args.session_id, "close_session", undefined, async () => {
    requireSession(ctx, args.session_id);
    await ctx.driver.closeSession(args.session_id);
    await ctx.sessionStore.close(args.session_id);
    ctx.traceStore.close(args.session_id);
    return { closed: true };
  });
}

export async function handleListSessions(
  ctx: HandlerContext,
): Promise<ToolResponse> {
  return wrap(ctx, "", "list_sessions", undefined, async () => {
    const summaries: SessionSummary[] = ctx.sessionStore.list().map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.createdAt,
      lastTouchedAt: r.lastTouchedAt,
      pageCount: r.pageCount,
    }));
    return { sessions: summaries };
  });
}

export async function handleGetCapabilities(
  ctx: HandlerContext,
  args: { session_id?: SessionId },
): Promise<ToolResponse> {
  return wrap(ctx, args.session_id ?? "", "get_capabilities", undefined, async () => {
    if (args.session_id !== undefined) {
      requireSession(ctx, args.session_id);
    }
    return { capabilities: ctx.driver.capabilities satisfies DriverCapabilities };
  });
}

export async function handleStartRecording(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; name?: string },
): Promise<ToolResponse> {
  return wrap(ctx, args.session_id, "start_recording", undefined, async () => {
    requireSession(ctx, args.session_id);
    const pages = await ctx.driver.listPages(args.session_id);
    const selected = args.pageId === undefined ? (pages.length === 1 ? pages[0] : undefined) : pages.find((page) => page.pageId === args.pageId);
    if (selected === undefined) {
      throw new AppError(ErrorCode.AMBIGUOUS_PAGE, "recording requires a unique pageId", { sessionId: args.session_id });
    }
    const recordingId = `recording-${randomUUID()}`;
    const name = args.name?.trim() || recordingId;
    await ctx.driver.startRecording(args.session_id, selected.pageId, {
      id: recordingId,
      name,
      startUrl: selected.url,
    });
    return { recording_id: recordingId, name, pageId: selected.pageId };
  });
}

export async function handleStopRecording(
  ctx: HandlerContext,
  args: { session_id: SessionId },
): Promise<ToolResponse> {
  return wrap(ctx, args.session_id, "stop_recording", undefined, async () => {
    requireSession(ctx, args.session_id);
    const raw = await ctx.driver.stopRecording(args.session_id);
    const normalized = normalizeRecording(raw);
    if (ctx.scriptStore !== undefined) {
      try {
        await ctx.scriptStore.write(normalized.script);
      } catch (error) {
        if (error instanceof Error && error.message === "CONFLICT") {
          throw new AppError(ErrorCode.CONFLICT, "script id already exists", { sessionId: args.session_id, cause: error });
        }
        throw error;
      }
    }
    ctx.scripts.set(normalized.script.id, normalized.script);
    return {
      recording_id: raw.id,
      script_id: normalized.script.id,
      script: normalized.script,
      warnings: normalized.warnings,
    };
  });
}

export async function handleGetScript(
  ctx: HandlerContext,
  args: { script_id: string },
): Promise<ToolResponse> {
  const script = await getScript(ctx, args.script_id);
  if (script === undefined) return { ok: false, error: { code: ErrorCode.NOT_FOUND, message: "script not found" } };
  return { ok: true, data: { script, uri: `script://${args.script_id}` } };
}

export async function handleListScripts(
  ctx: HandlerContext,
  _args: { session_id?: string },
): Promise<ToolResponse> {
  const scripts = [...(await getScripts(ctx)).values()].map((script) => ({
    id: script.id,
    name: script.name,
    source: script.source,
    startUrl: script.startUrl,
    stepCount: script.steps.length,
    parentScriptId: script.metadata.parentScriptId,
  }));
  return { ok: true, data: { scripts } };
}

export async function handleSaveScript(
  ctx: HandlerContext,
  args: { script: unknown },
): Promise<ToolResponse> {
  let script: AutomationScript;
  try {
    script = parseScript(args.script);
  } catch (error) {
    return {
      ok: false,
      error: {
        code: ErrorCode.INVALID_SCRIPT,
        message: error instanceof Error ? error.message : "invalid script payload",
      },
    };
  }
  if (script.source !== "ai-optimized" || script.metadata.parentScriptId === undefined) {
    return { ok: false, error: { code: ErrorCode.UNSUPPORTED_CAPABILITY, message: "optimized scripts require source=ai-optimized and parentScriptId" } };
  }
  if (!(await hasScript(ctx, script.metadata.parentScriptId))) {
    return { ok: false, error: { code: ErrorCode.NOT_FOUND, message: "parent script not found" } };
  }
  if (ctx.scriptStore !== undefined) {
    try {
      await ctx.scriptStore.write(script);
    } catch (error) {
      if (error instanceof Error && error.message === "CONFLICT") return { ok: false, error: { code: ErrorCode.CONFLICT, message: "script id already exists" } };
      throw error;
    }
  } else if (await hasScript(ctx, script.id)) {
    return { ok: false, error: { code: ErrorCode.CONFLICT, message: "script id already exists" } };
  }
  ctx.scripts.set(script.id, script);
  return { ok: true, data: { script_id: script.id, parentScriptId: script.metadata.parentScriptId, uri: `script://${script.id}` } };
}

async function resolveReplayLocator(
  ctx: HandlerContext,
  sessionId: SessionId,
  pageId: string | undefined,
  target: ScriptTarget,
  frameSelector: string | undefined,
): Promise<Locator> {
  return ctx.driver.resolveLocatorTarget(sessionId, pageId, target, frameSelector);
}

export function handleDryRunHarnessFlow(ctx: HandlerContext, args: { case_name: string; source?: "case" | "example" }): Promise<ToolResponse> {
  return harnessResponse(ctx, (harness) => {
    if (harness.dryRunFlow === undefined) throw new Error("DRY_RUN_UNAVAILABLE");
    return harness.dryRunFlow({ caseName: args.case_name, ...(args.source === undefined ? {} : { source: args.source }) });
  }).then((response) => response.ok && typeof response.data === "object" && response.data !== null && "summary" in response.data
    ? { ...response, summary: String((response.data as { summary: unknown }).summary) }
    : response);
}

export function handleGetFeatureMenu(ctx: HandlerContext, _args: Record<string, never>): Promise<ToolResponse> {
  return harnessResponse(ctx, async (harness) => {
    const cases = await harness.listCases();
    const environment = await evaluateEnvironment({ workspaceRoot: ctx.workspaceRoot });
    return buildFeatureMenu({
      environment,
      capabilities: { platform: "web", actions: ctx.driver.capabilities.core, assertions: [], observations: ["snapshot", "screenshot"] },
      caseSummary: { templates: cases.templates.length, examples: cases.examples.length, cases: cases.cases.length },
      adapter: { recording: true, replay: true, batch: harness.runBatch !== undefined, visualRecovery: harness.submitVisualCandidate !== undefined && harness.resumeFlow !== undefined },
      vision: { builtInModelConfigured: environment.visionProviderConfigured, ...(environment.warnings[0] === undefined ? {} : { reminder: environment.warnings[0] }) },
    });
  });
}

function semanticPageTimeout(sessionId: SessionId, cause?: unknown): AppError {
  return new AppError(ErrorCode.TIMEOUT, "semantic page did not appear before the replay deadline", { sessionId, cause });
}

async function resolvePageBeforeDeadline(
  ctx: HandlerContext,
  sessionId: SessionId,
  target: ScriptPageTarget,
  deadline: number,
): Promise<string> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) throw semanticPageTimeout(sessionId);
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(semanticPageTimeout(sessionId)), remainingMs);
    ctx.driver.resolvePageTarget(sessionId, target).then(
      (pageId) => {
        clearTimeout(timer);
        if (Date.now() >= deadline) reject(semanticPageTimeout(sessionId));
        else resolve(pageId);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function waitForSemanticPage(
  ctx: HandlerContext,
  sessionId: SessionId,
  target: ScriptPageTarget,
  timeoutMs = 10_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      return await resolvePageBeforeDeadline(ctx, sessionId, target, deadline);
    } catch (error) {
      if (isAppError(error) && error.code === ErrorCode.TIMEOUT) throw error;
      if (!isAppError(error) || error.code !== ErrorCode.PAGE_NOT_FOUND) throw error;
      if (Date.now() >= deadline) {
        throw semanticPageTimeout(sessionId, error);
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(50, Math.max(1, deadline - Date.now()))));
    }
  }
}

interface ReplayPreparation {
  request: ActionReq | AssertionReq;
  pageId?: string;
  locator?: Locator;
  traceRequest?: ActionReq | AssertionReq;
  lifecycle?: { kind: "wait_page" | "switch_page" | "close_page"; target: ScriptPageTarget; timeoutMs?: number };
}

type ReplaySemanticContext = {
  page?: { urlPattern?: string | undefined; title?: string | undefined };
  frame?: { name?: string | undefined; urlPattern?: string | undefined };
};

function assertFrameContextSupported(action: ScriptAction, sessionId: string): void {
  switch (action.kind) {
    case "navigate":
    case "wait_page":
    case "switch_page":
    case "close_page":
      throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, `frame-scoped action '${action.kind}' is unsupported`, { sessionId });
    case "assert":
      if (action.assertion.kind === "url") throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "frame-scoped URL assertion is unsupported", { sessionId });
      return;
    default:
      return;
  }
}

function replaySemanticContext(step: { action: ScriptAction; context?: ScriptContext }): ReplaySemanticContext {
  const safe = (value: string | undefined): string | undefined => {
    if (value === undefined) return undefined;
    return /secret|token|pass(word)?/iu.test(value) ? REDACTED_VALUE : value;
  };
  const page = step.context?.page ?? ((step.action.kind === "wait_page" || step.action.kind === "switch_page" || step.action.kind === "close_page") ? step.action.target : undefined);
  const frame = step.context?.frame;
  return {
    ...(page === undefined ? {} : { page: { ...(safe(page.urlPattern) === undefined ? {} : { urlPattern: safe(page.urlPattern) }), ...(safe(page.title) === undefined ? {} : { title: safe(page.title) }) } }),
    ...(frame === undefined ? {} : { frame: { ...(safe(frame.name) === undefined ? {} : { name: safe(frame.name) }), ...(safe(frame.urlPattern) === undefined ? {} : { urlPattern: safe(frame.urlPattern) }) } }),
  };
}

function recordPreflightFailure(
  ctx: HandlerContext,
  sessionId: string,
  error: AppError,
  step?: { id: string; action: ScriptAction; context?: ScriptContext },
): { stepId: string; ok: false; action: string; semanticContext: ReplaySemanticContext; error: ToolError } {
  const action = step?.action.kind ?? "preflight";
  const semanticContext = step === undefined ? {} : replaySemanticContext(step);
  const recorder = new StepRecorder(sessionId, `replay.${action}`);
  ctx.traceStore.append({ ...recorder.end(false, error.code), semanticContext } as ReturnType<StepRecorder["end"]>);
  return { stepId: step?.id ?? "__preflight", ok: false, action, semanticContext, error: normalizeError(error, sessionId, true) };
}

async function executeReplayPreparation(
  ctx: HandlerContext,
  sessionId: SessionId,
  prepared: ReplayPreparation,
): Promise<unknown> {
  if (prepared.lifecycle !== undefined) {
    if (prepared.lifecycle.kind === "wait_page") {
      return { pageId: await waitForSemanticPage(ctx, sessionId, prepared.lifecycle.target, prepared.lifecycle.timeoutMs) };
    }
    const resolvedPageId = await ctx.driver.resolvePageTarget(sessionId, prepared.lifecycle.target);
    if (prepared.lifecycle.kind === "switch_page") return ctx.driver.switchPage(sessionId, resolvedPageId);
    await ctx.driver.closePage(sessionId, resolvedPageId);
    return {};
  }
  if (prepared.request.kind === "url" || prepared.request.kind === "visible" || prepared.request.kind === "enabled" || prepared.request.kind === "text" || prepared.request.kind === "exists" || prepared.request.kind === "value") {
    const result = await ctx.driver.assert(sessionId, prepared.pageId, prepared.request);
    if (!result.passed) throw new AppError(ErrorCode.ASSERTION_FAILED, `replay assertion '${prepared.request.kind}' failed`, { sessionId });
    return result;
  }
  return ctx.driver.action(sessionId, prepared.pageId, prepared.locator, prepared.request);
}

async function buildReplayRequest(
  ctx: HandlerContext,
  sessionId: SessionId,
  action: ScriptAction,
  inputs: Record<string, string>,
  context?: ScriptContext,
): Promise<ReplayPreparation> {
  if (context?.frame !== undefined) assertFrameContextSupported(action, sessionId);
  const materializedTypeText = action.kind === "type"
    ? materializeScriptValue(action.value, inputs)
    : undefined;
  const pageId = context?.page === undefined
    ? undefined
    : await ctx.driver.resolvePageTarget(sessionId, context.page);
  const frameSelector = context?.frame === undefined
    ? undefined
    : await ctx.driver.resolveFrameTarget(sessionId, pageId, context.frame);
  if (frameSelector !== undefined && (action.kind === "press_key" || action.kind === "key_sequence" || action.kind === "scroll" && action.target === undefined || action.kind === "wait")) {
    throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, `frame-scoped targetless action '${action.kind}' is unsupported`, { sessionId });
  }
  switch (action.kind) {
    case "navigate": {
      const request: ActionReq = { kind: "navigate", url: action.url };
      if (action.waitUntil !== undefined) request.waitUntil = action.waitUntil;
      return { request, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "click": {
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      const request: ActionReq = { kind: "click", locator };
      if (action.button !== undefined) request.button = action.button;
      if (action.doubleClick !== undefined) request.doubleClick = action.doubleClick;
      return { request, locator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "type": {
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      const request: ActionReq = { kind: "type", locator, text: materializedTypeText! };
      if (action.clearFirst !== undefined) request.clearFirst = action.clearFirst;
      // secret 输入只向 trace 暴露脱敏值；执行值仍为明文（M2 验收：敏感值不出现在 trace）
      const traceRequest: ActionReq = action.value.kind === "input" && action.value.secret === true
        ? { ...request, text: REDACTED_VALUE }
        : request;
      return { request, locator, traceRequest, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "select": {
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      return { request: { kind: "select", locator, values: action.values }, locator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "scroll": {
      if (action.target === undefined) {
        const locator: Locator = { kind: "coord", x: 0, y: 0 };
        return { request: { kind: "scroll", target: locator, dx: action.dx, dy: action.dy }, locator, ...(pageId === undefined ? {} : { pageId }) };
      }
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      return { request: { kind: "scroll", target: locator, dx: action.dx, dy: action.dy }, locator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "press_key":
      return { request: { kind: "press_key", key: action.key }, ...(pageId === undefined ? {} : { pageId }) };
    case "key_sequence":
      return { request: { kind: "key_sequence", keys: action.keys }, ...(pageId === undefined ? {} : { pageId }) };
    case "wait_page":
      return { request: { kind: "wait", condition: { type: "page-count", count: 1, ...(action.timeoutMs === undefined ? {} : { timeoutMs: action.timeoutMs }) } }, lifecycle: { kind: "wait_page", target: action.target, ...(action.timeoutMs === undefined ? {} : { timeoutMs: action.timeoutMs }) } };
    case "switch_page":
      return { request: { kind: "wait", condition: { type: "page-count", count: 1 } }, lifecycle: { kind: "switch_page", target: action.target } };
    case "close_page":
      return { request: { kind: "wait", condition: { type: "page-count", count: 1 } }, lifecycle: { kind: "close_page", target: action.target } };
    case "wait":
      return { request: { kind: "wait", condition: action.condition }, ...(pageId === undefined ? {} : { pageId }) };
    case "assert":
      if (action.assertion.kind === "url") return { request: { kind: "url", expected: action.assertion.expected }, ...(pageId === undefined ? {} : { pageId }) };
      {
        const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.assertion.target, frameSelector);
        return { request: { kind: "text", locator, expected: action.assertion.expected }, locator, ...(pageId === undefined ? {} : { pageId }) };
      }
    case "hover": {
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      return { request: { kind: "hover", locator }, locator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "toggle": {
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      return { request: { kind: "toggle", locator, checked: action.checked, ...(action.force === undefined ? {} : { force: action.force }) }, locator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "scroll_until_visible": {
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      return { request: { kind: "scroll_until_visible", locator, maxScrolls: action.maxScrolls, stepY: action.stepY }, locator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "upload": {
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      return { request: { kind: "upload", locator, filePath: action.filePath }, locator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "download": {
      const locator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, frameSelector);
      return { request: { kind: "download", locator, ...(action.suggestedName === undefined ? {} : { suggestedName: action.suggestedName }) }, locator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "drag": {
      const sourceLocator = await resolveReplayLocator(ctx, sessionId, pageId, action.source, undefined);
      const targetLocator = await resolveReplayLocator(ctx, sessionId, pageId, action.target, undefined);
      return { request: { kind: "drag", source: sourceLocator, target: targetLocator }, locator: sourceLocator, ...(pageId === undefined ? {} : { pageId }) };
    }
    case "navigation_history":
      return { request: { kind: "navigation_history", direction: action.direction }, ...(pageId === undefined ? {} : { pageId }) };
  }
  const exhaustiveAction: never = action;
  throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, `unsupported replay action '${String((exhaustiveAction as { kind?: unknown }).kind)}'`, { sessionId });
}

export async function handleReplayScript(
  ctx: HandlerContext,
  args: { script_id: string; inputs?: Record<string, string> },
): Promise<ToolResponse> {
  const script = await getScript(ctx, args.script_id);
  if (script === undefined) return { ok: false, error: { code: ErrorCode.NOT_FOUND, message: "script not found" } };
  const inputs = args.inputs ?? {};
  const replaySessionId = randomUUID();
  const reports: Array<{ stepId: string; ok: boolean; action: string; semanticContext?: ReplaySemanticContext; error?: ToolError }> = [];
  try {
    await ctx.driver.createSession(replaySessionId, { headless: true });
    ctx.sessionStore.create(replaySessionId, {});

    const missing = script.inputs.filter((input) => input.required && !Object.prototype.hasOwnProperty.call(inputs, input.name));
    if (missing.length > 0) {
      const error = new AppError(ErrorCode.INVALID_SCRIPT, `required input '${missing[0]!.name}' is missing`, { sessionId: replaySessionId });
      const failedStep = script.steps.find((step) => step.action.kind === "type" && missing.some((input) => input.name === (step.action.kind === "type" && step.action.value.kind === "input" ? step.action.value.name : "")));
      const failure = recordPreflightFailure(ctx, replaySessionId, error, failedStep);
      return { ok: true, data: { replay_session_id: replaySessionId, report: { ok: false, steps: [failure] } } };
    }

    const firstAction = script.steps[0]?.action.kind;
    const actions: Array<{ id: string; action: ScriptAction; context?: ScriptContext }> = firstAction === "navigate"
      ? script.steps
      : [{ id: "__start", action: { kind: "navigate", url: script.startUrl, waitUntil: "domcontentloaded" } }, ...script.steps];

    for (const step of actions) {
      const semanticContext = replaySemanticContext(step);
      const recorder = new StepRecorder(replaySessionId, `replay.${step.action.kind}`);
      let prepared: ReplayPreparation | undefined;
      try {
        prepared = await buildReplayRequest(ctx, replaySessionId, step.action, inputs, step.context);
        await executeReplayPreparation(ctx, replaySessionId, prepared);
        ctx.traceStore.append({
          ...recorder.end(true),
          semanticContext,
          ...(prepared.locator === undefined ? {} : { locator: prepared.locator }),
          request: prepared.traceRequest ?? prepared.request,
        } as ReturnType<StepRecorder["end"]>);
        reports.push({ stepId: step.id, ok: true, action: step.action.kind, semanticContext });
      } catch (error) {
        const toolError = normalizeError(error, replaySessionId, true);
        let evidence: StepEvidence | undefined;
        if (process.env.SCREENSHOT_ON_FAILURE !== "false") {
          try {
            const shot = (await (ctx.driver.screenshot
              ? ctx.driver.screenshot(replaySessionId, prepared?.pageId, {})
              : ctx.driver.observe(replaySessionId, prepared?.pageId, { kind: "screenshot" }))) as ScreenshotResult;
            if (shot.imageContent !== undefined) {
              const screenshotRef = `trace://${replaySessionId}/${recorder.ref}/screenshot`;
              ctx.traceStore.storeScreenshot(screenshotRef, shot.imageContent as Buffer);
              evidence = { screenshotRef };
            }
          } catch {}
        }
        ctx.traceStore.append({
          ...recorder.end(false, toolError.code, evidence),
          semanticContext,
          ...(prepared?.locator === undefined ? {} : { locator: prepared.locator }),
          ...(prepared === undefined ? {} : { request: prepared.traceRequest ?? prepared.request }),
        } as ReturnType<StepRecorder["end"]>);
        reports.push({ stepId: step.id, ok: false, action: step.action.kind, semanticContext, error: toolError });
        break;
      }
    }
    return { ok: true, data: { replay_session_id: replaySessionId, report: { ok: reports.every((step) => step.ok), steps: reports } } };
  } catch (error) {
    return { ok: false, error: normalizeError(error, replaySessionId, true) };
  } finally {
    await ctx.driver.closeSession(replaySessionId).catch(() => undefined);
    await ctx.sessionStore.close(replaySessionId).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Observation
// ---------------------------------------------------------------------------

export async function handleSnapshot(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; frame?: { selector?: string; name?: string; urlPattern?: string } },
): Promise<ToolResponse> {
  const req: ObsReq = { kind: "snapshot", ...(args.frame === undefined ? {} : { frame: args.frame }) };
  return wrap(ctx, args.session_id, "snapshot", undefined, async () => {
    requireSession(ctx, args.session_id);
    const result = await ctx.driver.observe(args.session_id, args.pageId, req);
    return result;
  }, req);
}

export async function handleReadText(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; frame?: { selector?: string; name?: string; urlPattern?: string }; locator: Locator },
): Promise<ToolResponse> {
  const req: ObsReq = { kind: "read_text", locator: args.locator, ...(args.frame === undefined ? {} : { frame: args.frame }) };
  return wrap(ctx, args.session_id, "read_text", args.locator, async () => {
    requireSession(ctx, args.session_id);
    const result = await ctx.driver.observe(args.session_id, args.pageId, req);
    if (typeof result === "object" && result !== null && "value" in result) return { value: String((result as { value: unknown }).value) };
    return result;
  }, req);
}

export async function handleScreenshot(
  ctx: HandlerContext,
  args: {
    session_id: SessionId;
    pageId?: string;
    fullPage?: boolean;
    clip?: { x: number; y: number; width: number; height: number };
  },
): Promise<HandlerResult> {
  requireSession(ctx, args.session_id);
  const rec = new StepRecorder(args.session_id, "screenshot");
  try {
    const screenshotOptions: { fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number } } = {};
    if (args.fullPage !== undefined) screenshotOptions.fullPage = args.fullPage;
    if (args.clip !== undefined) screenshotOptions.clip = args.clip;
    const result = (await (ctx.driver.screenshot
      ? ctx.driver.screenshot(args.session_id, args.pageId, screenshotOptions)
      : ctx.driver.observe(args.session_id, args.pageId, { kind: "screenshot" }))) as ScreenshotResult;
    ctx.traceStore.append(rec.end(true));
    const image = result.imageContent as Buffer;
    return {
      kind: "screenshot",
      image,
      mimeType: "image/png",
      metadata: result.metadata,
      traceStepRef: rec.ref,
    };
  } catch (e) {
    const err = normalizeError(e);
    ctx.traceStore.append(rec.end(false, err.code));
    return { ok: false, error: err, traceStepRef: rec.ref };
  }
}

export async function handleReadAttr(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; locator: Locator; attrs: string[]; frame?: { selector?: string; name?: string; urlPattern?: string } },
): Promise<ToolResponse> {
  const req: ObsReq = { kind: "read_attr", locator: args.locator, attrs: args.attrs, ...(args.frame === undefined ? {} : { frame: args.frame }) };
  return wrap(ctx, args.session_id, "read_attr", args.locator, async () => {
    requireSession(ctx, args.session_id);
    const result = await ctx.driver.observe(args.session_id, args.pageId, req);
    return result;
  }, req);
}

// ---------------------------------------------------------------------------
// Action
// ---------------------------------------------------------------------------

export async function handleNavigate(
  ctx: HandlerContext,
  args: {
    session_id: SessionId;
    pageId?: string;
    url: string;
    waitUntil?: "load" | "domcontentloaded" | "networkidle";
  },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "navigate", url: args.url };
  if (args.waitUntil !== undefined) req.waitUntil = args.waitUntil;
  return wrap(ctx, args.session_id, "navigate", undefined, async () => {
    requireSession(ctx, args.session_id);

    // 预校验入参 URL（http/https + host + allowlist）
    const pre = validateUrl(args.url, ctx.allowlist);
    if (!pre.ok) {
      throw new AppError(ErrorCode.NAVIGATION_FAILED, pre.reason ?? "invalid URL", {
        sessionId: args.session_id,
      });
    }
    if (pre.host !== undefined) {
      const dns = await checkDnsRebinding(pre.host, ctx.allowlist);
      if (!dns.ok) {
        throw new AppError(ErrorCode.NAVIGATION_FAILED, dns.reason ?? "DNS rebinding detected", { sessionId: args.session_id });
      }
    }

    const result = await ctx.driver.action(args.session_id, args.pageId, undefined, req);

    // 逐跳校验 redirect 链（isPrivateHost，拒绝内网/环回/保留；不要求命中 allowlist）
    // 注：redirectChain 由 driver 返回，不含初始 URL（初始 URL 已由 validateUrl 校验）
    const chain = (result.data?.redirectChain as string[] | undefined) ?? [];
    for (const hop of chain) {
      let host: string;
      try {
        host = new URL(hop).hostname;
      } catch {
        continue;
      }
      if (isPrivateHost(host)) {
        await ctx.driver.closeSession(args.session_id);
        await ctx.sessionStore.close(args.session_id);
        throw new AppError(
          ErrorCode.NAVIGATION_FAILED,
          `redirect to private/loopback host '${host}'`,
          { sessionId: args.session_id },
        );
      }
    }

    return { url: args.url, finalUrl: chain.length > 0 ? chain[chain.length - 1] : args.url };
  }, req);
}

export async function handleListPages(ctx: HandlerContext, args: { session_id: SessionId }): Promise<ToolResponse> {
  return wrap(ctx, args.session_id, "list_pages", undefined, async () => {
    requireSession(ctx, args.session_id);
    const pages = await ctx.driver.listPages(args.session_id);
    const record = ctx.sessionStore.get(args.session_id);
    if (record) record.pageCount = pages.length;
    return { pages };
  });
}

export async function handleSwitchPage(ctx: HandlerContext, args: { session_id: SessionId; pageId: string }): Promise<ToolResponse> {
  return wrap(ctx, args.session_id, "switch_page", undefined, async () => {
    requireSession(ctx, args.session_id);
    const pages = await ctx.driver.switchPage(args.session_id, args.pageId);
    const record = ctx.sessionStore.get(args.session_id);
    if (record) record.pageCount = pages.length;
    return { pages, pageId: args.pageId };
  });
}

export async function handleGetTrace(ctx: HandlerContext, args: { session_id: SessionId; from?: number; to?: number }): Promise<ToolResponse> {
  return wrap(ctx, args.session_id, "get_trace", undefined, async () => {
    requireSession(ctx, args.session_id);
    const range: { from?: number; to?: number } = {};
    if (args.from !== undefined) range.from = args.from;
    if (args.to !== undefined) range.to = args.to;
    return { uri: `trace://${args.session_id}`, steps: ctx.traceStore.getTrace(args.session_id, range) };
  });
}

async function runLocatorAction(
  ctx: HandlerContext,
  sessionId: SessionId,
  pageId: string | undefined,
  locator: Locator,
  req: ActionReq,
  tool: string,
): Promise<ToolResponse> {
  return wrap(ctx, sessionId, tool, locator, async () => {
    requireSession(ctx, sessionId);
    // nl 门控（M1 不启用自然语言定位）
    await resolveLocator(sessionId, pageId, locator, ctx.driver);
    const result = await ctx.driver.action(sessionId, pageId, undefined, req);
    return result.data ?? {};
  }, req);
}

export async function handleClick(
  ctx: HandlerContext,
  args: {
    session_id: SessionId;
    pageId?: string;
    locator: Locator;
    button?: "left" | "right" | "middle";
    doubleClick?: boolean;
    modifiers?: Array<"Shift" | "Control" | "Alt" | "Meta">;
  },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "click", locator: args.locator };
  if (args.button !== undefined) req.button = args.button;
  if (args.doubleClick !== undefined) req.doubleClick = args.doubleClick;
  if (args.modifiers !== undefined) req.modifiers = args.modifiers;
  return runLocatorAction(ctx, args.session_id, args.pageId, args.locator, req, "click");
}

export async function handleType(
  ctx: HandlerContext,
  args: {
    session_id: SessionId;
    pageId?: string;
    locator: Locator;
    text: string;
    clearFirst?: boolean;
  },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "type", locator: args.locator, text: args.text };
  if (args.clearFirst !== undefined) req.clearFirst = args.clearFirst;
  return runLocatorAction(ctx, args.session_id, args.pageId, args.locator, req, "type");
}

export async function handleSelect(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; locator: Locator; values: string[] },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "select", locator: args.locator, values: args.values };
  return runLocatorAction(ctx, args.session_id, args.pageId, args.locator, req, "select");
}

export async function handleScroll(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; target: Locator; dx: number; dy: number },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "scroll", target: args.target, dx: args.dx, dy: args.dy };
  return runLocatorAction(ctx, args.session_id, args.pageId, args.target, req, "scroll");
}

export async function handleHover(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; locator: Locator },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "hover", locator: args.locator };
  return runLocatorAction(ctx, args.session_id, args.pageId, args.locator, req, "hover");
}

export async function handlePressKey(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; key: string },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "press_key", key: args.key };
  return wrap(ctx, args.session_id, "press_key", undefined, async () => {
    requireSession(ctx, args.session_id);
    const result = await ctx.driver.action(args.session_id, args.pageId, undefined, req);
    return result.data ?? {};
  }, req);
}

export function isVisualRequestResponse(r: HandlerResult): r is VisualRequestResponse {
  return (r as VisualRequestResponse).kind === "visual_request";
}

export async function handleNavigationHistory(ctx: HandlerContext, args: { session_id: SessionId; pageId?: string; direction: "back" | "forward" | "reload" }): Promise<ToolResponse> {
  const req: ActionReq = { kind: "navigation_history", direction: args.direction };
  return wrap(ctx, args.session_id, "navigation_history", undefined, async () => { requireSession(ctx, args.session_id); const result = await ctx.driver.action(args.session_id, args.pageId, undefined, req); return result.data ?? {}; }, req);
}

export async function handleKeySequence(ctx: HandlerContext, args: { session_id: SessionId; pageId?: string; keys: string[] }): Promise<ToolResponse> {
  const req: ActionReq = { kind: "key_sequence", keys: args.keys };
  return wrap(ctx, args.session_id, "key_sequence", undefined, async () => { requireSession(ctx, args.session_id); const result = await ctx.driver.action(args.session_id, args.pageId, undefined, req); return result.data ?? {}; }, req);
}

export async function handleToggle(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; locator: Locator; checked: boolean; force?: boolean },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "toggle", locator: args.locator, checked: args.checked, ...(args.force === undefined ? {} : { force: args.force }) };
  return runLocatorAction(ctx, args.session_id, args.pageId, args.locator, req, "toggle");
}

export async function handleScrollUntilVisible(
  ctx: HandlerContext,
  args: { session_id: SessionId; pageId?: string; locator: Locator; maxScrolls: number; stepY: number },
): Promise<ToolResponse> {
  const req: ActionReq = { kind: "scroll_until_visible", locator: args.locator, maxScrolls: args.maxScrolls, stepY: args.stepY };
  return runLocatorAction(ctx, args.session_id, args.pageId, args.locator, req, "scroll_until_visible");
}

export async function handleUpload(ctx: HandlerContext, args: { session_id: SessionId; pageId?: string; locator: Locator; filePath: string | string[] }): Promise<ToolResponse> {
  const req: ActionReq = { kind: "upload", locator: args.locator, filePath: safeMcpPaths(ctx, args.filePath, args.session_id) };
  return runLocatorAction(ctx, args.session_id, args.pageId, args.locator, req, "upload");
}

export async function handleDownload(ctx: HandlerContext, args: { session_id: SessionId; pageId?: string; locator: Locator; suggestedName?: string }): Promise<ToolResponse> {
  const req: ActionReq = { kind: "download", locator: args.locator, ...(args.suggestedName === undefined ? {} : { suggestedName: args.suggestedName }) };
  return runLocatorAction(ctx, args.session_id, args.pageId, args.locator, req, "download");
}

export async function handleDrag(ctx: HandlerContext, args: { session_id: SessionId; pageId?: string; source: Locator; target: Locator }): Promise<ToolResponse> {
  const req: ActionReq = { kind: "drag", source: args.source, target: args.target };
  return runLocatorAction(ctx, args.session_id, args.pageId, args.source, req, "drag");
}

export async function handleWait(
  ctx: HandlerContext,
  args: {
    session_id: SessionId;
    pageId?: string;
    condition:
      | { type: "locator-visible"; locator: Locator }
      | { type: "text"; text: string }
      | { type: "url"; url: string }
      | { type: "page-count"; count: number; timeoutMs?: number };
  },
): Promise<ToolResponse> {
  if (args.condition.type !== "page-count") {
    const req: ActionReq = { kind: "wait", condition: args.condition };
    return wrap(ctx, args.session_id, "wait", undefined, async () => {
      requireSession(ctx, args.session_id);
      const result = await ctx.driver.action(args.session_id, args.pageId, undefined, req);
      return result.data ?? {};
    }, req);
  }
  const condition = args.condition as { type: "page-count"; count: number; timeoutMs?: number };
  return wrap(ctx, args.session_id, "wait", undefined, async () => {
    requireSession(ctx, args.session_id);
    const reached = condition.timeoutMs === undefined
      ? await ctx.driver.waitForPageCount(args.session_id, condition.count)
      : await ctx.driver.waitForPageCount(args.session_id, condition.count, condition.timeoutMs);
    if (!reached) {
      throw new AppError(ErrorCode.TIMEOUT, `page count did not reach ${condition.count}`, { sessionId: args.session_id });
    }
    return {};
  });
}

// ---------------------------------------------------------------------------
// Assertion
// ---------------------------------------------------------------------------

function buildAssertionReq(args: {
  kind: "visible" | "enabled" | "text" | "exists" | "value" | "url";
  locator?: Locator;
  expected?: string | boolean;
  match?: "exact" | "contains" | "glob";
  frame?: { selector?: string; name?: string; urlPattern?: string };
}): AssertionReq {
  switch (args.kind) {
    case "url":
      return { kind: "url", expected: args.expected as string, ...(args.match === undefined ? {} : { match: args.match }) };
    case "visible":
      return { kind: "visible", locator: args.locator as Locator, expected: args.expected as boolean, ...(args.frame === undefined ? {} : { frame: args.frame }) };
    case "enabled":
      return { kind: "enabled", locator: args.locator as Locator, expected: args.expected as boolean, ...(args.frame === undefined ? {} : { frame: args.frame }) };
    case "exists":
      return { kind: "exists", locator: args.locator as Locator, expected: args.expected as boolean, ...(args.frame === undefined ? {} : { frame: args.frame }) };
    case "text":
      return { kind: "text", locator: args.locator as Locator, expected: args.expected as string, ...(args.frame === undefined ? {} : { frame: args.frame }) };
    case "value":
      return { kind: "value", locator: args.locator as Locator, expected: args.expected as string, ...(args.frame === undefined ? {} : { frame: args.frame }) };
  }
}

export async function handleAssert(
  ctx: HandlerContext,
  args: {
    session_id: SessionId;
    pageId?: string;
    kind: "visible" | "enabled" | "text" | "exists" | "value" | "url";
    locator?: Locator;
    expected?: string | boolean;
    match?: "exact" | "contains" | "glob";
    frame?: { selector?: string; name?: string; urlPattern?: string };
  },
): Promise<ToolResponse> {
  const req = buildAssertionReq(args);
  return wrap(ctx, args.session_id, "assert", args.locator, async () => {
    requireSession(ctx, args.session_id);
    const result = await ctx.driver.assert(args.session_id, args.pageId, req);
    if (!result.passed) {
      throw new AppError(
        ErrorCode.ASSERTION_FAILED,
        `assertion '${args.kind}' failed${result.actual !== undefined ? `, actual: ${result.actual}` : ""}`,
        { sessionId: args.session_id },
      );
    }
    return { passed: true, actual: result.actual };
  }, req);
}
