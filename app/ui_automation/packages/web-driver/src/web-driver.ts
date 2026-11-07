import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
import {
  AppError,
  ErrorCode,
  type ActionReq,
  type ActionResult,
  type AssertionReq,
  type AssertionResult,
  type CreateSessionOptions,
  type Driver,
  type DriverCapabilities,
  type LocateResult,
  type Locator,
  type ObservationResult,
  type ObsReq,
  type PageId,
  type SessionId,
  type Snapshot,
  type StorageState,
} from "@ui-auto-agent/driver-contract";
import { DEFAULT_ALLOWLIST_HOSTS, isHostAllowed, parseAllowlist, type ParsedAllowlist } from "@ui-auto-agent/security-policy";
import { WEB_DRIVER_CAPABILITIES } from "./capabilities.js";
import { RefTable } from "./ref-table.js";
import { buildSnapshot } from "./snapshot.js";
import { locate, toPlaywrightLocator, type LocatorWait } from "./locate.js";
import { runAction } from "./actions.js";
import { runObserve } from "./observations.js";
import { runAssertion } from "./assertions.js";
import { toAppError } from "./playwright-errors.js";
import { PageManager } from "./page-manager.js";
import type { PageSummary } from "./page-manager.js";
import type { ScreenshotExtOptions } from "./screenshot-ext.js";
import { installSubrequestGuard } from "./subrequest-guard.js";
import { ManualRecorder, type ManualRecordingOptions } from "./recorder.js";
import { getReplayCandidates, type RawRecording, type ScriptFrameTarget, type ScriptPageTarget, type ScriptTarget } from "@ui-auto-agent/automation-script";
import { resolveFrame } from "./frame-utils.js";
import { installFrameDiagnostics, recordBlockedSubrequest, summarizePageDiagnostics } from "./frame-diagnostics.js";

/**
 * PlaywrightDriver — 实现 AOTA Driver 接口（设计文档 §7.3）
 * 持有 browser + contexts，ref 表；session 隔离；M1 单 page。
 */

interface SessionContext {
  context: BrowserContext;
  pageManager: PageManager;
  refTable: RefTable;
  refGeneration: number;
  snapshotCounter: number;
  cdpAttached?: boolean;
  recorder?: ManualRecorder | undefined;
}

export class PlaywrightDriver implements Driver {
  readonly capabilities: DriverCapabilities = WEB_DRIVER_CAPABILITIES;

  /** 按 headless 模式各持一个浏览器实例；有头探索 session 与无头 case 执行可并存 */
  private readonly browsers = new Map<boolean, Browser>();
  private readonly allowlist: ParsedAllowlist;
  private readonly downloadsDir: string | undefined;
  private readonly locatorWait: LocatorWait | undefined;
  private readonly sessions = new Map<SessionId, SessionContext>();
  private sessionGeneration = 0;
  private refCounter = 0;

  constructor(options?: { allowlist?: ParsedAllowlist; downloadsDir?: string; locatorWait?: LocatorWait }) {
    // 直接使用 web-driver 的集成测试/库调用也采用统一默认 profile；运行时 URL_ALLOWLIST 只追加额外 host。
    this.allowlist = options?.allowlist ?? parseAllowlist([...DEFAULT_ALLOWLIST_HOSTS, ...(process.env.URL_ALLOWLIST ?? "").split(",").filter(Boolean)]);
    this.downloadsDir = options?.downloadsDir;
    this.locatorWait = options?.locatorWait;
  }

  private nextSnapshotId(session: SessionContext): string {
    return `snap-${session.refGeneration}-${++session.snapshotCounter}`;
  }

  private nextRef(): string {
    return `hit-${++this.refCounter}`;
  }

  private async ensureBrowser(headless: boolean): Promise<Browser> {
    const existing = this.browsers.get(headless);
    if (existing !== undefined) return existing;
    const browser = await chromium.launch({ headless });
    this.browsers.set(headless, browser);
    return browser;
  }

  private getSession(sessionId: SessionId): SessionContext {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new AppError(ErrorCode.SESSION_NOT_FOUND, "session not found", {
        sessionId,
      });
    }
    return session;
  }

  private resolvePage(
    sessionId: SessionId,
    pageId: PageId | undefined,
  ): { page: Page; pageId: PageId; refTable: RefTable } {
    const session = this.getSession(sessionId);
    if (pageId !== undefined) {
      const page = session.pageManager.getPage(pageId);
      if (page === undefined) {
        throw new AppError(ErrorCode.AMBIGUOUS_PAGE, "page not found in session", { sessionId });
      }
      return { page, pageId, refTable: session.refTable };
    }
    const ids = session.pageManager.ids();
    if (ids.length !== 1) {
      throw new AppError(ErrorCode.AMBIGUOUS_PAGE, "multiple pages exist; pageId is required", {
        sessionId,
      });
    }
    const only = ids[0]!;
    return { page: session.pageManager.getPage(only)!, pageId: only, refTable: session.refTable };
  }

  async createSession(
    sessionId: SessionId,
    options: CreateSessionOptions = {},
  ): Promise<void> {
    if (options.browser !== undefined && options.browser !== "chromium") {
      throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, `browser '${options.browser}' is not supported by the Playwright Web driver`, { sessionId });
    }
    let browser: Browser;
    let context: BrowserContext;
    if (options.cdpEndpoint !== undefined) {
      if (options.storageState !== undefined) {
        // CDP 会话接管的是别人正在使用的浏览器，注入登录态快照既不可控
        // 也可能污染宿主会话；捕获同理被禁止（见 saveStorageState）。
        throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "storageState cannot be injected into a CDP-attached session", { sessionId });
      }
      if (process.env.ALLOW_CDP_ATTACH !== "true") {
        throw new AppError(ErrorCode.UNAUTHORIZED, "CDP attach requires ALLOW_CDP_ATTACH=true", { sessionId });
      }
      const parsed = new URL(options.cdpEndpoint);
      if (!isHostAllowed(parsed.hostname, this.allowlist) && parsed.hostname !== "localhost") {
        throw new AppError(ErrorCode.UNAUTHORIZED, `CDP host '${parsed.hostname}' is not in allowlist`, { sessionId });
      }
      browser = await chromium.connectOverCDP(options.cdpEndpoint);
      context = browser.contexts()[0] ?? await browser.newContext();
    } else {
      browser = await this.ensureBrowser(options.headless ?? true);
      const ctxOpts: { viewport?: { width: number; height: number }; locale?: string; storageState?: StorageState } = {};
      if (options.viewport !== undefined) ctxOpts.viewport = options.viewport;
      if (options.locale !== undefined) ctxOpts.locale = options.locale;
      if (options.storageState !== undefined) ctxOpts.storageState = options.storageState;
      context = await browser.newContext(ctxOpts);
    }
    if (context.pages().length === 0) await context.newPage();
    const refTable = new RefTable();
    const pageManager = new PageManager(context, (pageId) => refTable.clear(pageId));
    for (const page of context.pages()) installFrameDiagnostics(page);
    context.on("page", (page) => { installFrameDiagnostics(page); });
    if (process.env.SUBREQUEST_GUARD !== "false") {
      for (const page of context.pages()) await installSubrequestGuard(page, this.allowlist, (entry) => recordBlockedSubrequest(page, entry));
      context.on("page", (page) => { void installSubrequestGuard(page, this.allowlist, (entry) => recordBlockedSubrequest(page, entry)); });
    }
    context.on("dialog", async (dialog) => {
      if (dialog.type() === "prompt") await dialog.dismiss();
      else await dialog.dismiss();
    });
    this.sessions.set(sessionId, { context, pageManager, refTable, refGeneration: ++this.sessionGeneration, snapshotCounter: 0, cdpAttached: options.cdpEndpoint !== undefined });
  }

  /**
   * 捕获会话当前的登录态快照（cookie + localStorage）。
   * 返回结构化对象；持久化与脱敏策略由上层（auth-store）负责，
   * driver 本身不落盘、不进报告。
   */
  async saveStorageState(sessionId: SessionId): Promise<StorageState> {
    const session = this.getSession(sessionId);
    if (session.cdpAttached) {
      throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "storageState cannot be captured from a CDP-attached session", { sessionId });
    }
    const state = await session.context.storageState();
    return {
      cookies: state.cookies.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite,
      })),
      origins: state.origins.map((origin) => ({
        origin: origin.origin,
        localStorage: origin.localStorage.map((entry) => ({ name: entry.name, value: entry.value })),
      })),
    };
  }

  async closeSession(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return;
    let failure: unknown;
    try {
      if (session.recorder !== undefined) await session.recorder.stop();
    } catch (error) {
      failure = error;
    }
    try {
      if (!session.cdpAttached) await session.context.close();
    } catch (error) {
      failure = failure === undefined
        ? error
        : new AggregateError([failure, error], "session cleanup failed");
    } finally {
      session.refTable.clearAll();
      this.sessions.delete(sessionId);
    }
    if (failure !== undefined) throw failure;
  }

  async dispose(): Promise<void> {
    for (const sessionId of [...this.sessions.keys()]) {
      await this.closeSession(sessionId);
    }
    for (const browser of this.browsers.values()) {
      await browser.close();
    }
    this.browsers.clear();
    // CDP 附加的外部浏览器保存在各 session 的 context 里，closeSession 已跳过关闭，这里无需处理。
  }

  async snapshot(sessionId: SessionId, pageId?: PageId): Promise<Snapshot> {
    const { page, pageId: pid } = this.resolvePage(sessionId, pageId);
    const session = this.getSession(sessionId);
    return buildSnapshot(page, pid, {
      refTable: session.refTable,
      nextSnapshotId: () => this.nextSnapshotId(session),
    });
  }

  async locate(
    sessionId: SessionId,
    pageId: PageId | undefined,
    locator: Locator,
  ): Promise<LocateResult> {
    const { page, pageId: pid } = this.resolvePage(sessionId, pageId);
    return locate(page, pid, locator, sessionId, {
      refTable: this.getSession(sessionId).refTable,
      nextRef: this.nextRef.bind(this),
      ...(this.locatorWait === undefined ? {} : { locatorWait: this.locatorWait }),
    });
  }

  async action(
    sessionId: SessionId,
    pageId: PageId | undefined,
    _locator: Locator | undefined,
    req: ActionReq,
  ): Promise<ActionResult> {
    try {
      if (req.kind === "wait" && req.condition.type === "page-count") {
        const reached = await this.getSession(sessionId).pageManager.waitForCount(req.condition.count, req.condition.timeoutMs);
        if (!reached) {
          throw new AppError(ErrorCode.TIMEOUT, `page count did not reach ${req.condition.count}`, { sessionId });
        }
        return {};
      }
      const { page, pageId: pid } = this.resolvePage(sessionId, pageId);
      const refTable = this.getSession(sessionId).refTable;
      if (req.kind === "navigate") refTable.clear(pid);
      if ((req as any).context?.frame && (req as any).locator && (req as any).locator.kind !== "frame") {
        const target = (req as any).context.frame;
        const frame = await resolveFrame(page, target, sessionId, (req as any).traceStepRef);
        let selector = target.selector as string | undefined;
        if (selector === undefined) {
          const owner = await frame.frameElement();
          try {
            const attrs = await owner.evaluate((node) => { const element = node as Element; return { id: element.getAttribute("id"), name: element.getAttribute("name"), title: element.getAttribute("title") }; });
            const candidates = [attrs.id ? `iframe#${attrs.id}` : undefined, attrs.name ? `iframe[name=${JSON.stringify(attrs.name)}]` : undefined, attrs.title ? `iframe[title=${JSON.stringify(attrs.title)}]` : undefined].filter((value): value is string => value !== undefined);
            selector = candidates[0];
          } finally { await owner.dispose(); }
        }
        if (selector === undefined) throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "frame target has no stable selector", { sessionId });
        (req as any).locator = { kind: "frame", selector, locator: (req as any).locator };
      }
      return await runAction(page, pid, req, sessionId, {
        refTable,
        nextRef: this.nextRef.bind(this),
        ...(this.downloadsDir === undefined ? {} : { downloadsDir: this.downloadsDir }),
        ...(this.locatorWait === undefined ? {} : { locatorWait: this.locatorWait }),
      });
    } catch (error) {
      throw toAppError(error, { sessionId, ...(pageId === undefined ? {} : { pageId }) });
    }
  }

  async observe(
    sessionId: SessionId,
    pageId: PageId | undefined,
    req: ObsReq,
  ): Promise<ObservationResult> {
    const { page, pageId: pid } = this.resolvePage(sessionId, pageId);
    const session = this.getSession(sessionId);
      return runObserve(page, pid, req, {
        refTable: session.refTable,
        nextSnapshotId: () => this.nextSnapshotId(session),
        nextRef: this.nextRef.bind(this),
        sessionId,
      });
  }

  async assert(
    sessionId: SessionId,
    pageId: PageId | undefined,
    req: AssertionReq,
  ): Promise<AssertionResult> {
    try {
      const { page, pageId: pid } = this.resolvePage(sessionId, pageId);
      return await runAssertion(page, pid, req, sessionId, {
        refTable: this.getSession(sessionId).refTable,
        nextRef: this.nextRef.bind(this),
        ...(this.locatorWait === undefined ? {} : { locatorWait: this.locatorWait }),
      });
    } catch (error) {
      throw toAppError(error, { sessionId, ...(pageId === undefined ? {} : { pageId }) });
    }
  }

  async listPages(sessionId: SessionId): Promise<PageSummary[]> {
    return this.getSession(sessionId).pageManager.listPages();
  }

  async getDiagnostics(sessionId: SessionId): Promise<ReturnType<typeof summarizePageDiagnostics>> {
    return summarizePageDiagnostics(this.resolvePage(sessionId, undefined).page);
  }

  async resolvePageTarget(sessionId: SessionId, target: ScriptPageTarget): Promise<PageId> {
    try {
      return await this.getSession(sessionId).pageManager.resolveTarget(target);
    } catch (error) {
      if (error instanceof AppError && (error.code === ErrorCode.PAGE_NOT_FOUND || error.code === ErrorCode.AMBIGUOUS_PAGE)) {
        throw new AppError(error.code, error.message, { sessionId, cause: error });
      }
      throw error;
    }
  }

  async resolveFrameTarget(sessionId: SessionId, pageId: PageId | undefined, target: ScriptFrameTarget): Promise<string> {
    const resolved = this.resolvePage(sessionId, pageId);
    const signalMatches = resolved.page.frames().filter((frame) =>
      frame.parentFrame() !== null &&
      (target.name === undefined || frame.name() === target.name) &&
      (target.urlPattern === undefined || frame.url().includes(target.urlPattern)),
    );
    let matches = signalMatches;
    let matchedStableSelector: string | undefined;
    if (target.element !== undefined) {
      matches = [];
      for (const candidate of getReplayCandidates(target.element)) {
        const candidateLocator = await toPlaywrightLocator(resolved.page, candidate, sessionId);
        const candidateHandles = await candidateLocator.elementHandles();
        const candidateMatches = [];
        try {
          for (const frame of signalMatches) {
            const owner = await frame.frameElement();
            try {
              for (const candidateHandle of candidateHandles) {
                if (await owner.evaluate((element, other) => element === other, candidateHandle)) {
                  candidateMatches.push(frame);
                  break;
                }
              }
            } finally {
              await owner.dispose();
            }
          }
        } finally {
          await Promise.all(candidateHandles.map((handle) => handle.dispose()));
        }
        if (candidateMatches.length > 1) {
          throw new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "semantic frame element matched multiple frames", { sessionId });
        }
        if (candidateMatches.length === 1) {
          matches = candidateMatches;
          if (candidate.kind === "css") matchedStableSelector = candidate.selector;
          if (candidate.kind === "xpath") matchedStableSelector = `xpath=${candidate.expr}`;
          break;
        }
      }
    }
    if (matches.length === 0) throw new AppError(ErrorCode.FRAME_NOT_FOUND, "semantic frame target matched no frame", { sessionId });
    if (matches.length > 1) throw new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "semantic frame target matched multiple frames", { sessionId });

    if (matchedStableSelector !== undefined && await resolved.page.locator(matchedStableSelector).count() === 1) {
      return matchedStableSelector;
    }

    const owner = await matches[0]!.frameElement();
    try {
      const attributes = await owner.evaluate((node) => {
        const element = node as Element;
        return {
          id: element.getAttribute("id"),
          name: element.getAttribute("name"),
          title: element.getAttribute("title"),
          src: element.getAttribute("src"),
        };
      });
      const selectors = [
        attributes.id === null ? undefined : `iframe[id=${JSON.stringify(attributes.id)}]`,
        attributes.name === null ? undefined : `iframe[name=${JSON.stringify(attributes.name)}]`,
        attributes.title === null ? undefined : `iframe[title=${JSON.stringify(attributes.title)}]`,
        attributes.src === null ? undefined : `iframe[src=${JSON.stringify(attributes.src)}]`,
      ].filter((selector): selector is string => selector !== undefined);
      for (const selector of selectors) {
        if (await resolved.page.locator(selector).count() === 1) return selector;
      }
    } finally {
      await owner.dispose();
    }
    throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "semantic frame has no unique stable element selector", { sessionId });
  }

  async resolveLocatorTarget(
    sessionId: SessionId,
    pageId: PageId | undefined,
    target: ScriptTarget,
    frameSelector?: string,
  ): Promise<Locator> {
    const resolved = this.resolvePage(sessionId, pageId);
    let lastError: AppError | undefined;
    let ambiguousError: AppError | undefined;
    for (const candidate of getReplayCandidates(target) as Array<Exclude<Locator, { kind: "frame" }>>) {
      const locator: Locator = frameSelector === undefined
        ? candidate
        : { kind: "frame", selector: frameSelector, locator: candidate };
      const count = await (await toPlaywrightLocator(resolved.page, locator, sessionId)).count();
      if (count === 0) {
        lastError = new AppError(ErrorCode.NOT_FOUND, "recorded locator candidate matched no element", { sessionId });
        continue;
      }
      if (count > 1) {
        ambiguousError = new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "recorded locator candidate matched multiple elements", { sessionId });
        continue;
      }
      return locator;
    }
    if (ambiguousError !== undefined) throw ambiguousError;
    if (lastError !== undefined) throw lastError;
    throw new AppError(ErrorCode.NOT_FOUND, "recorded locator candidates matched no element", { sessionId });
  }

  async switchPage(sessionId: SessionId, pageId: PageId): Promise<PageSummary[]> {
    const session = this.getSession(sessionId);
    if (session.pageManager.getPage(pageId) === undefined) {
      throw new AppError(ErrorCode.AMBIGUOUS_PAGE, `page '${pageId}' not found`, { sessionId });
    }
    session.pageManager.setActivePage(pageId);
    session.refTable.clear(pageId);
    return session.pageManager.listPages();
  }

  async closePage(sessionId: SessionId, pageId: PageId): Promise<void> {
    const session = this.getSession(sessionId);
    session.refTable.clear(pageId);
    await session.pageManager.closePage(pageId);
  }

  async waitForPageCount(sessionId: SessionId, count: number, timeoutMs?: number): Promise<boolean> {
    return this.getSession(sessionId).pageManager.waitForCount(count, timeoutMs);
  }

  async startRecording(sessionId: SessionId, pageId: PageId | undefined, options: ManualRecordingOptions): Promise<void> {
    const session = this.getSession(sessionId);
    if (session.recorder !== undefined) {
      throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "manual recording is already active", { sessionId });
    }
    const resolved = this.resolvePage(sessionId, pageId);
    const recorder = new ManualRecorder(session.context, session.pageManager, resolved.pageId, options);
    await recorder.start();
    session.recorder = recorder;
  }

  async stopRecording(sessionId: SessionId): Promise<RawRecording> {
    const session = this.getSession(sessionId);
    if (session.recorder === undefined) {
      throw new AppError(ErrorCode.NOT_FOUND, "manual recording is not active", { sessionId });
    }
    const recorder = session.recorder;
    const recording = await recorder.stop();
    session.recorder = undefined;
    return recording;
  }

  async screenshot(sessionId: SessionId, pageId: PageId | undefined, options: ScreenshotExtOptions = {}): Promise<ObservationResult> {
    const { page, pageId: pid } = this.resolvePage(sessionId, pageId);
    const session = this.getSession(sessionId);
    return runObserve(page, pid, { kind: "screenshot" }, {
      refTable: session.refTable,
      nextSnapshotId: () => this.nextSnapshotId(session),
      nextRef: this.nextRef.bind(this),
      sessionId,
      screenshot: options,
    });
  }

  getPage(sessionId: string): Page | undefined {
    return this.resolvePage(sessionId, undefined).page;
  }
}
