import {
  ACTION_KINDS,
  AppError,
  CASE_LOCATOR_KINDS,
  ErrorCode,
  isAppError,
  type ActionReq,
  type ActionResult,
  type AssertionReq,
  type AssertionResult,
  type CreateSessionOptions,
  type Locator,
  type ObservationResult,
  type StorageState,
  type UrlMatchMode,
} from "@ui-auto-agent/driver-contract";
import type { Page } from "playwright";
import { toAppError } from "./playwright-errors.js";
type CapabilitySet = { platform: "web"; actions: string[]; assertions: string[]; observations: string[]; extensions?: Record<string, unknown> };
type HarnessContext = { contextId: string; kind: "page"; title?: string; url?: string };
export type HarnessEvidence = { kind: "screenshot" | "trace" | "snapshot" | "log" | "console" | "network-summary" | "frame-diagnostic"; path?: string; resourceUri?: string; description?: string; mimeType?: string; content?: Uint8Array; diagnostic?: unknown };
export type HarnessSession = { sessionId: string; platform?: "web"; capabilities?: CapabilitySet; currentContext?: HarnessContext };
export type HarnessObservation = { ref?: string; snapshotId?: string; url?: string };
export type HarnessAssertionOutcome = { kind: string; expected?: string; actual?: string; match?: string };
export type HarnessStepExecution = { status: "passed" | "failed" | "blocked"; evidence: HarnessEvidence[]; output?: Record<string, unknown>; observed?: HarnessObservation; assertion?: HarnessAssertionOutcome; error?: { code: string; message: string; retryable?: boolean } };
export interface HarnessDriverPort {
  createSession(options?: { startUrl?: string; storageState?: StorageState }): Promise<HarnessSession>;
  executeAction(session: HarnessSession, action: Record<string, unknown>): Promise<HarnessStepExecution>;
  executeAssertion(session: HarnessSession, assertion: Record<string, unknown>): Promise<HarnessStepExecution>;
  captureEvidence(session: HarnessSession, reason: string): Promise<HarnessEvidence[]>;
  saveStorageState?(session: HarnessSession): Promise<StorageState>;
  closeSession(session: HarnessSession): Promise<void>;
}

export interface AotaWebDriver {
  createSession(sessionId: string, options?: CreateSessionOptions): Promise<void>;
  closeSession(sessionId: string): Promise<void>;
  /** 捕获会话登录态快照（cookie + localStorage）。不支持的实现可不提供。 */
  saveStorageState?(sessionId: string): Promise<StorageState>;
  action(sessionId: string, pageId: undefined, locator: Locator | undefined, action: ActionReq): Promise<ActionResult>;
  assert(sessionId: string, pageId: undefined, assertion: AssertionReq): Promise<AssertionResult>;
  screenshot(sessionId: string, pageId: undefined): Promise<ObservationResult>;
  observe?(sessionId: string, pageId: undefined, request: import("@ui-auto-agent/driver-contract").ObsReq): Promise<ObservationResult>;
  listPages?(sessionId: string): Promise<Array<{ pageId: string; url: string; title: string }>>;
  switchPage?(sessionId: string, pageId: string): Promise<Array<{ pageId: string; url: string; title: string }>>;
  getDiagnostics?(sessionId: string): Promise<{ console?: unknown[]; pageErrors?: unknown[]; failedRequests?: unknown[]; recentResponses?: unknown[] }>;
  getPage?(sessionId: string): Page | undefined;
  capabilities?: { core?: string[]; extensions?: string[]; supportedLocatorKinds?: string[] };
}

function locatorFrom(value: unknown): Locator {
  if (typeof value !== "object" || value === null) throw new Error("target locator is required");
  const target = value as Record<string, unknown>;
  switch (target.kind) {
    case "label": return { kind: "label", label: String(target.value ?? target.label) };
    case "text": return { kind: "text", text: String(target.value ?? target.text) };
    case "role": return { kind: "role", role: String(target.role), ...(target.name === undefined ? {} : { name: String(target.name) }) };
    case "menuItem": {
      const menu = target.menu;
      const menuLocator = menu && typeof menu === "object" ? (() => {
        const value = menu as Record<string, unknown>;
        if (value.kind === "css") return { kind: "css" as const, selector: String(value.selector) };
        if (value.kind === "testId") return { kind: "testId" as const, id: String(value.id) };
        if (value.kind === "role") return { kind: "role" as const, role: String(value.role), ...(value.name === undefined ? {} : { name: String(value.name) }) };
        return undefined;
      })() : undefined;
      return {
        kind: "menuItem",
        name: String(target.name ?? target.value),
        exact: target.exact === undefined ? true : Boolean(target.exact),
        ...(menuLocator === undefined ? {} : { menu: menuLocator }),
      };
    }
    case "testId": return { kind: "testId", id: String(target.id ?? target.value) };
    case "css": return { kind: "css", selector: String(target.selector ?? target.value) };
    case "frame": {
      const inner = target.locator;
      if (typeof inner !== "object" || inner === null) throw new Error("frame locator requires an inner locator");
      const innerLocator = locatorFrom(inner as Record<string, unknown>);
      if (innerLocator.kind === "frame") throw new Error("frame locators cannot nest");
      return { kind: "frame", selector: String(target.selector), locator: innerLocator };
    }
    case "xpath": return { kind: "xpath", expr: String(target.expr ?? target.value) };
    case "coord": return { kind: "coord", x: Number(target.x), y: Number(target.y) };
    default: throw new AppError(
      ErrorCode.UNSUPPORTED_CAPABILITY,
      `unsupported Harness locator '${String(target.kind)}'; supported kinds: ${CASE_LOCATOR_KINDS.join(", ")}`,
      { sessionId: "", diagnostic: { locatorKind: target.kind, supportedKinds: CASE_LOCATOR_KINDS } },
    );
  }
}

function actionFrom(value: Record<string, unknown>): { locator?: Locator; action: ActionReq } {
  if (value.kind === "navigate") return { action: { kind: "navigate", url: String(value.url) } };
  if (value.kind === "navigation_history") return { action: { kind: "navigation_history", direction: String(value.direction) as Extract<ActionReq, { kind: "navigation_history" }>["direction"] } };
  if (value.kind === "press" || value.kind === "press_key") return { action: { kind: "press_key", key: String(value.key) } };
  if (value.kind === "key_sequence") {
    if (!Array.isArray(value.keys) || value.keys.some((entry) => typeof entry !== "string" && (typeof entry !== "object" || entry === null || typeof (entry as Record<string, unknown>).key !== "string" || !["down", "up", "press"].includes(String((entry as Record<string, unknown>).event))))) throw new Error("invalid key_sequence entry");
    return { action: { kind: "key_sequence", keys: value.keys as Extract<ActionReq, { kind: "key_sequence" }>["keys"] } };
  }
  if (value.kind === "scroll") {
    const locator = value.target === undefined && value.locator === undefined
      ? { kind: "coord", x: 0, y: 0 } as const
      : locatorFrom(value.target ?? value.locator);
    const dx = Number(value.dx), dy = Number(value.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error("scroll dx/dy must be finite");
    return { locator, action: { kind: "scroll", target: locator, dx, dy } };
  }
  if (value.kind === "scroll_until_visible") {
    const locator = locatorFrom(value.target ?? value.locator);
    return { locator, action: { kind: "scroll_until_visible", locator, maxScrolls: Number(value.maxScrolls), stepY: Number(value.stepY) } };
  }
  if (value.kind === "wait") {
    const condition = value.condition as Record<string, unknown> | undefined;
    if (condition?.type === "url") {
      return { action: { kind: "wait", condition: { type: "url", url: String(condition.url) } } };
    }
    if (condition?.type === "text") {
      return { action: { kind: "wait", condition: { type: "text", text: String(condition.text) } } };
    }
    if (condition?.type === "locator-visible") {
      return { action: { kind: "wait", condition: { type: "locator-visible", locator: locatorFrom(condition.locator) } } };
    }
    throw new Error(`unsupported Harness wait condition '${String(condition?.type)}'`);
  }
  const locator = locatorFrom(value.target ?? value.locator);
  const frameValue = value.context && typeof value.context === "object" ? (value.context as Record<string, unknown>).frame : undefined;
  const context = frameValue && typeof frameValue === "object" ? { frame: { selector: (frameValue as any).selector, name: (frameValue as any).name, urlPattern: (frameValue as any).urlPattern } } : undefined;
  switch (value.kind) {
    case "click": return { locator, action: { kind: "click", locator, ...(context ? { context } : {}) } };
    case "toggle": return { locator, action: { kind: "toggle", locator, checked: Boolean(value.checked), ...(value.force === undefined ? {} : { force: Boolean(value.force) }), ...(context ? { context } : {}) } };
    case "type": return { locator, action: { kind: "type", locator, text: String(value.value ?? value.text), ...(context ? { context } : {}) } };
    case "select": return { locator, action: { kind: "select", locator, values: value.values as string[], ...(context ? { context } : {}) } };
    case "hover": return { locator, action: { kind: "hover", locator, ...(context ? { context } : {}) } };
    case "upload": return { locator, action: { kind: "upload", locator, filePath: value.filePath as string | string[], ...(context ? { context } : {}) } };
    case "download": return { locator, action: { kind: "download", locator, ...(value.suggestedName === undefined ? {} : { suggestedName: String(value.suggestedName) }), ...(context ? { context } : {}) } };
    case "drag": {
      const target = locatorFrom(value.target);
      return { locator, action: { kind: "drag", source: locator, target, ...(context ? { context } : {}) } };
    }
    default: throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, `unsupported Harness action '${String(value.kind)}'`, { sessionId: "" });
  }
}

function assertionFrom(value: Record<string, unknown>): AssertionReq {
  const frameValue = value.frame ?? (value.context && typeof value.context === "object" ? (value.context as Record<string, unknown>).frame : undefined);
  const frame = frameValue && typeof frameValue === "object" ? {
    selector: (frameValue as any).selector,
    name: (frameValue as any).name,
    urlPattern: (frameValue as any).urlPattern,
  } : undefined;
  const withFrame = <T extends AssertionReq>(assertion: T): T => frame === undefined ? assertion : { ...assertion, frame } as T;
  if (value.kind === "url") {
    const match = value.match === undefined ? undefined : String(value.match) as UrlMatchMode;
    if (match !== undefined && !["exact", "contains", "glob"].includes(match)) {
      throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, `unsupported url match mode '${match}'; supported: exact, contains, glob`, { sessionId: "" });
    }
    return { kind: "url", expected: String(value.expected), ...(match === undefined ? {} : { match }) };
  }
  if (value.kind === "text" && value.locator === undefined && value.target === undefined) {
    return withFrame({ kind: "visible", locator: { kind: "text", text: String(value.expected) }, expected: true });
  }
  const locator = locatorFrom(value.target ?? value.locator);
  switch (value.kind) {
    case "visible": return withFrame({ kind: "visible", locator, expected: value.expected !== false });
    case "enabled": return withFrame({ kind: "enabled", locator, expected: value.expected !== false });
    case "exists": return withFrame({ kind: "exists", locator, expected: value.expected !== false });
    case "text": return withFrame({ kind: "text", locator, expected: String(value.expected) });
    case "value": return withFrame({ kind: "value", locator, expected: String(value.expected) });
    default: throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, `unsupported Harness assertion '${String(value.kind)}'`, { sessionId: "" });
  }
}

function failed(error: unknown, sessionId: string): HarnessStepExecution {
  const normalized = isAppError(error) ? error : toAppError(error, { sessionId });
  const rawCode = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : undefined;
  const code: string = rawCode === "FRAME_CONTENT_UNAVAILABLE" ? rawCode : normalized.code satisfies typeof ErrorCode[keyof typeof ErrorCode];
  const diagnostic = isAppError(error) ? normalized.diagnostic : (typeof error === "object" && error !== null && "diagnostic" in error ? (error as { diagnostic?: unknown }).diagnostic : undefined);
  return {
    status: "failed",
    evidence: diagnostic === undefined ? [] : [{ kind: "frame-diagnostic", diagnostic }],
    error: { code, message: normalized.message },
  };
}

export class WebHarnessDriverAdapter implements HarnessDriverPort {
  private readonly driver: AotaWebDriver;
  private readonly sessionIdFactory: () => string;
  readonly capabilities: CapabilitySet = { platform: "web", actions: [...ACTION_KINDS], assertions: ["url", "text", "value", "visible", "enabled", "exists"], observations: ["screenshot", "snapshot", "read_attr", "read_text"], extensions: { browser: "chromium" } };

  constructor(driver: AotaWebDriver, options?: { sessionIdFactory?: () => string }) {
    this.driver = driver;
    this.sessionIdFactory = options?.sessionIdFactory ?? (() => `flow-${crypto.randomUUID()}`);
  }

  async createSession(options?: { startUrl?: string; storageState?: StorageState }): Promise<HarnessSession> {
    const sessionId = this.sessionIdFactory();
    await this.driver.createSession(sessionId, { headless: true, ...(options?.storageState === undefined ? {} : { storageState: options.storageState }) });
    if (options?.startUrl !== undefined) {
      const page = this.driver.getPage?.(sessionId);
      if (page !== undefined) {
        await page.goto(options.startUrl, { waitUntil: "load" });
        await page.waitForFunction(() => document.body.children.length > 0, undefined, { timeout: 5000 }).catch(() => {});
      }
    }
    return { sessionId, platform: "web", capabilities: this.capabilities, currentContext: { contextId: "page-1", kind: "page" } };
  }

  async saveStorageState(session: HarnessSession): Promise<StorageState> {
    if (this.driver.saveStorageState === undefined) throw new Error("driver does not support storageState capture");
    return this.driver.saveStorageState(session.sessionId);
  }

  async getCapabilities(session: HarnessSession): Promise<CapabilitySet> {
    return session.capabilities ?? { platform: "web", actions: [], assertions: [], observations: [], extensions: { browser: "chromium" } };
  }

  async listContexts(session: HarnessSession): Promise<HarnessContext[]> {
    const pages = this.driver.listPages === undefined ? [] : await this.driver.listPages(session.sessionId);
    return pages.map((page) => ({ contextId: page.pageId, kind: "page", title: page.title, url: page.url }));
  }

  async switchContext(session: HarnessSession, contextId: string): Promise<HarnessSession> {
    if (this.driver.switchPage !== undefined) await this.driver.switchPage(session.sessionId, contextId);
    return { ...session, currentContext: { contextId, kind: "page" } };
  }

  async executeAction(session: HarnessSession, value: Record<string, unknown>): Promise<HarnessStepExecution> {
    try {
      if (value.kind === "assert") {
        return this.executeAssertion(session, (value.assertion && typeof value.assertion === "object" ? value.assertion as Record<string, unknown> : value));
      }
      if (value.kind === "read_text") {
        if (this.driver.observe === undefined) throw new Error("driver observe is not available");
        const locator = locatorFrom(value.target ?? value.locator);
        const frameValue = value.context && typeof value.context === "object" ? (value.context as Record<string, unknown>).frame : undefined;
        const frame = frameValue && typeof frameValue === "object" ? { selector: (frameValue as any).selector, name: (frameValue as any).name, urlPattern: (frameValue as any).urlPattern } : undefined;
        const result = await this.driver.observe(session.sessionId, undefined, { kind: "read_text", locator, ...(frame ? { frame } : {}) });
        return { status: "passed", evidence: [], output: { value: (result as any).value } };
      }
      if (value.kind === "read_attr") {
        if (this.driver.observe === undefined) throw new Error("driver observe is not available");
        const locator = locatorFrom(value.target ?? value.locator);
        const frameValue = value.frame ?? (value.context && typeof value.context === "object" ? (value.context as Record<string, unknown>).frame : undefined);
        const frame = frameValue && typeof frameValue === "object" ? { selector: (frameValue as any).selector, name: (frameValue as any).name, urlPattern: (frameValue as any).urlPattern } : undefined;
        const result = await this.driver.observe(session.sessionId, undefined, { kind: "read_attr", locator, attrs: Array.isArray(value.attrs) ? value.attrs.map(String) : [], ...(frame ? { frame } : {}) });
        return { status: "passed", evidence: [], output: { values: (result as any).values } };
      }
      if (value.kind === "screenshot" || value.kind === "snapshot") {
        return { status: "passed", evidence: await this.captureEvidence(session, `${value.kind} for step`) };
      }
      const { locator, action } = actionFrom(value);
      const result = await this.driver.action(session.sessionId, undefined, locator, action);
      const observed = this.observe(session, result);
      return { status: "passed", evidence: [], ...(observed === undefined ? {} : { observed }) };
    } catch (error) {
      return failed(error, session.sessionId);
    }
  }

  /** 命中的 ref/snapshotId 来自 driver 返回值,URL 从当前 page 现读。 */
  private observe(session: HarnessSession, result: { hit?: { ref: string; snapshotId: string } } | undefined): HarnessObservation | undefined {
    const url = this.driver.getPage?.(session.sessionId)?.url();
    const observation: HarnessObservation = {
      ...(result?.hit?.ref === undefined ? {} : { ref: result.hit.ref }),
      ...(result?.hit?.snapshotId === undefined ? {} : { snapshotId: result.hit.snapshotId }),
      ...(url === undefined || url === "" ? {} : { url }),
    };
    return Object.keys(observation).length === 0 ? undefined : observation;
  }

  async executeAssertion(session: HarnessSession, value: Record<string, unknown>): Promise<HarnessStepExecution> {
    try {
      const request = assertionFrom(value);
      const result = await this.driver.assert(session.sessionId, undefined, request);
      const expected = "expected" in request ? String(request.expected) : undefined;
      const match = request.kind === "url" ? request.match ?? "exact" : undefined;
      // expected/actual 既进 message（人读）也进 assertion（机读）：报告表格要能直接
      // 展示「期望 X / 实际 Y」而不必解析错误文案。
      const outcome: HarnessAssertionOutcome = {
        kind: request.kind,
        ...(expected === undefined ? {} : { expected }),
        ...(result.actual === undefined ? {} : { actual: result.actual }),
        ...(match === undefined ? {} : { match }),
      };
      if (result.passed) return { status: "passed", evidence: [], assertion: outcome };
      // 透传 expected/actual：Case 路径的报告此前只有 "assertion did not pass"，
      // 无法判断是断言写法问题还是页面状态问题（如 URL 携带动态参数）。
      const detail = [
        expected === undefined ? undefined : `expected: ${expected}`,
        result.actual === undefined ? undefined : `actual: ${result.actual}`,
      ].filter((part) => part !== undefined).join(", ");
      const matchNote = request.kind === "url" ? ` (match: ${match})` : "";
      return {
        status: "failed",
        evidence: [],
        assertion: outcome,
        error: {
          code: "ASSERTION_FAILED",
          message: `assertion '${request.kind}' did not pass${matchNote}${detail === "" ? "" : `; ${detail}`}`,
        },
      };
    } catch (error) {
      return failed(error, session.sessionId);
    }
  }

  async captureEvidence(session: HarnessSession, reason: string, include: string[] = ["screenshot"]): Promise<HarnessEvidence[]> {
    const evidence: HarnessEvidence[] = [];
    if (include.includes("screenshot")) {
      const result = await this.driver.screenshot(session.sessionId, undefined) as { imageContent?: unknown };
      const content = result.imageContent instanceof Uint8Array ? result.imageContent : undefined;
      evidence.push({ kind: "screenshot", description: reason, mimeType: "image/png", ...(content === undefined ? {} : { content }) });
    }
    if (include.includes("snapshot") && this.driver.observe !== undefined) {
      const result = await this.driver.observe(session.sessionId, undefined, { kind: "snapshot" });
      evidence.push({ kind: "snapshot", description: reason, diagnostic: result });
    }
    if (include.includes("console") || include.includes("network-summary")) {
      const diagnostics = (this.driver as AotaWebDriver & { getDiagnostics?: (sessionId: string) => Promise<{ console?: unknown[]; pageErrors?: unknown[]; failedRequests?: unknown[]; recentResponses?: unknown[] }> }).getDiagnostics === undefined
        ? undefined : await (this.driver as AotaWebDriver & { getDiagnostics: (sessionId: string) => Promise<{ console?: unknown[]; pageErrors?: unknown[]; failedRequests?: unknown[]; recentResponses?: unknown[] }> }).getDiagnostics(session.sessionId);
      if (include.includes("console")) evidence.push({ kind: "console", description: reason, diagnostic: { entries: (diagnostics?.console ?? []).slice(-100), pageErrors: (diagnostics?.pageErrors ?? []).slice(-100), redacted: true } });
      if (include.includes("network-summary")) evidence.push({ kind: "network-summary", description: reason, diagnostic: { failedRequests: (diagnostics?.failedRequests ?? []).slice(-20), recentResponses: (diagnostics?.recentResponses ?? []).slice(-20), redacted: true } });
    }
    return evidence;
  }

  async closeSession(session: HarnessSession): Promise<void> {
    await this.driver.closeSession(session.sessionId);
  }
}
