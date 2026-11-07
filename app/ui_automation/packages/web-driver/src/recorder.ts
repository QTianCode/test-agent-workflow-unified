import type { BrowserContext, Frame, Page } from "playwright";
import type {
  ElementFingerprint,
  RawEvent,
  RawEventContext,
  RawFrameContext,
  RawRecording,
  RawValue,
  ScriptPageTarget,
} from "@ui-auto-agent/automation-script";
import type { PageManager } from "./page-manager.js";

export interface ManualRecordingOptions {
  id: string;
  name: string;
  startUrl: string;
}

interface BrowserRecordedFrame {
  name?: string;
  url?: string;
  element?: ElementFingerprint;
}

type BrowserRecordedEvent =
  | { type: "navigation"; url: string; title: string; token: string; frame: null }
  | { type: "click"; target: ElementFingerprint; frame: BrowserRecordedFrame | null }
  | { type: "input" | "change"; target: ElementFingerprint; value?: RawValue; frame: BrowserRecordedFrame | null }
  | { type: "key"; key: string; event: "down" | "up" | "press"; target?: ElementFingerprint; frame: BrowserRecordedFrame | null }
  | { type: "scroll"; dx: number; dy: number; target?: ElementFingerprint; frame: BrowserRecordedFrame | null };

type BrowserRecordedPayload = BrowserRecordedEvent extends infer Event
  ? Event extends BrowserRecordedEvent ? Omit<Event, "frame"> : never
  : never;

type RawEventWithoutSequence = RawEvent extends infer Event
  ? Event extends RawEvent ? Omit<Event, "seq"> : never
  : never;

interface RecorderBindingSource {
  page: Page;
}

interface RecorderInstallOptions {
  eventBindingName: string;
  focusBindingName: string;
}

interface ContextBridgeState {
  active: ManualRecorder | undefined;
  eventBindingInstalled: boolean;
  focusBindingInstalled: boolean;
  initScriptInstalled: boolean;
}

interface RecorderPageState {
  opened: boolean;
  closed: boolean;
}

const bridgeStates = new WeakMap<BrowserContext, ContextBridgeState>();
const bindingName = "__uiAutoAgentRecord";
const focusBindingName = "__uiAutoAgentRecordFocus";

class HandledPromiseSet extends Set<Promise<void>> {
  override add(task: Promise<void>): this {
    void task.then(undefined, () => undefined);
    return super.add(task);
  }
}

function sanitizeFingerprint(value: unknown): ElementFingerprint | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const source = value as Record<string, unknown>;
  if (typeof source.tag !== "string" || source.tag.length === 0) return undefined;
  const fingerprint: ElementFingerprint = { tag: source.tag };
  const fields: Array<keyof Omit<ElementFingerprint, "tag">> = [
    "type", "role", "id", "name", "placeholder", "ariaLabel", "title", "dataTestId", "label", "text",
  ];
  for (const field of fields) {
    if (typeof source[field] === "string" && source[field].length > 0) fingerprint[field] = source[field];
  }
  return fingerprint;
}

function sanitizeFrame(value: unknown): BrowserRecordedFrame | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object" || value === null) return undefined;
  const source = value as Record<string, unknown>;
  const element = source.element === undefined ? undefined : sanitizeFingerprint(source.element);
  if (source.element !== undefined && element === undefined) return undefined;
  return {
    ...(typeof source.name === "string" && source.name.length > 0 ? { name: source.name } : {}),
    ...(typeof source.url === "string" && source.url.length > 0 ? { url: source.url } : {}),
    ...(element === undefined ? {} : { element }),
  };
}

function sanitizeRawValue(value: unknown): RawValue | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && (value as { redacted?: unknown }).redacted === true) return { redacted: true };
  return undefined;
}

function parseBrowserEvent(value: unknown): BrowserRecordedEvent | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  const frame = sanitizeFrame(candidate.frame);
  if (frame === undefined) return undefined;
  if (candidate.type === "navigation") {
    return frame === null
      && typeof candidate.url === "string"
      && typeof candidate.title === "string"
      && typeof candidate.token === "string"
      && candidate.token.length > 0
      ? { type: "navigation", frame, url: candidate.url, title: candidate.title, token: candidate.token }
      : undefined;
  }
  if (candidate.type === "click") {
    const target = sanitizeFingerprint(candidate.target);
    return target === undefined ? undefined : { type: "click", frame, target };
  }
  if (candidate.type === "input" || candidate.type === "change") {
    const target = sanitizeFingerprint(candidate.target);
    const rawValue = sanitizeRawValue(candidate.value);
    return target === undefined || rawValue === undefined
      ? undefined
      : { type: candidate.type, frame, target, value: rawValue };
  }
  if (candidate.type === "key") {
    if (typeof candidate.key !== "string" || candidate.key.length === 0) return undefined;
    if (candidate.event !== "down" && candidate.event !== "up" && candidate.event !== "press") return undefined;
    const target = candidate.target === undefined ? undefined : sanitizeFingerprint(candidate.target);
    if (candidate.target !== undefined && target === undefined) return undefined;
    return { type: "key", frame, key: candidate.key, event: candidate.event, ...(target === undefined ? {} : { target }) };
  }
  if (candidate.type === "scroll") {
    if (typeof candidate.dx !== "number" || !Number.isFinite(candidate.dx)) return undefined;
    if (typeof candidate.dy !== "number" || !Number.isFinite(candidate.dy)) return undefined;
    const target = candidate.target === undefined ? undefined : sanitizeFingerprint(candidate.target);
    if (candidate.target !== undefined && target === undefined) return undefined;
    return { type: "scroll", frame, dx: candidate.dx, dy: candidate.dy, ...(target === undefined ? {} : { target }) };
  }
  return undefined;
}

function installRecorderListeners(options: RecorderInstallOptions): void {
  const marker = `__uiAutoAgentRecorderInstalled_${options.eventBindingName}`;
  const installedState = (window as unknown as Record<string, { root?: Element | null; resume?: () => void } | undefined>)[marker];
  if (installedState?.root === document.documentElement) {
    installedState.resume?.();
    return;
  }

  const describe = (element: Element): ElementFingerprint => {
    const formElement = element instanceof HTMLInputElement
      || element instanceof HTMLTextAreaElement
      || element instanceof HTMLSelectElement
      ? element
      : undefined;
    const htmlElement = element as HTMLElement;
    const result: ElementFingerprint = { tag: element.tagName.toLowerCase() };
    const fields: Array<[keyof ElementFingerprint, string | undefined]> = [
      ["type", element.getAttribute("type") ?? undefined],
      ["role", element.getAttribute("role") ?? undefined],
      ["id", htmlElement.id || undefined],
      ["name", element.getAttribute("name") ?? undefined],
      ["placeholder", element.getAttribute("placeholder") ?? undefined],
      ["ariaLabel", element.getAttribute("aria-label") ?? undefined],
      ["title", element.getAttribute("title") ?? undefined],
      ["dataTestId", element.getAttribute("data-testid") ?? undefined],
      ["label", formElement?.labels?.[0]?.textContent?.trim()],
      ["text", htmlElement.innerText?.trim().replace(/\s+/g, " ").slice(0, 120)],
    ];
    for (const [key, fieldValue] of fields) {
      if (fieldValue !== undefined && fieldValue.length > 0) result[key] = fieldValue;
    }
    return result;
  };

  const currentFrame = (): BrowserRecordedFrame | null => {
    if (window === window.top) return null;
    const result: BrowserRecordedFrame = {};
    if (window.name.length > 0) result.name = window.name;
    if (window.location.href.length > 0) result.url = window.location.href;
    const element = window.frameElement;
    if (element !== null) result.element = describe(element);
    return result;
  };

  const inFlightEmits = new Set<Promise<void>>();
  let acceptingEvents = true;
  const trackBridge = (operation: Promise<void>): Promise<void> => {
    const settled = operation.catch(() => undefined);
    inFlightEmits.add(settled);
    void settled.then(() => inFlightEmits.delete(settled));
    return settled;
  };
  const sendEvent = (event: BrowserRecordedPayload): Promise<void> => {
    const bridge = (window as unknown as Record<string, ((payload: BrowserRecordedEvent) => Promise<void>) | undefined>)[options.eventBindingName];
    if (bridge === undefined) return Promise.resolve();
    try {
      return trackBridge(bridge({ ...event, frame: currentFrame() } as BrowserRecordedEvent));
    } catch {
      return Promise.resolve();
    }
  };
  const emit = (event: BrowserRecordedPayload): Promise<void> => acceptingEvents ? sendEvent(event) : Promise.resolve();
  const sendFocus = (): Promise<void> => {
    const bridge = (window as unknown as Record<string, (() => Promise<void>) | undefined>)[options.focusBindingName];
    if (bridge === undefined) return Promise.resolve();
    try {
      return trackBridge(bridge());
    } catch {
      return Promise.resolve();
    }
  };
  const emitFocus = (): void => { if (acceptingEvents) void sendFocus(); };
  const documentToken = `${performance.timeOrigin}`;
  let navigationSequence = 0;
  let lastNavigationUrl = window.location.href;
  const getNavigationToken = (): string => `${documentToken}:${navigationSequence}`;
  const emitNavigation = (force = false): Promise<void> => {
    if (window === window.top) {
      lastNavigationUrl = window.location.href;
      const payload: BrowserRecordedPayload = {
        type: "navigation",
        url: window.location.href,
        title: document.title,
        token: getNavigationToken(),
      };
      return force ? sendEvent(payload) : emit(payload);
    }
    return Promise.resolve();
  };
  const advanceNavigation = (): void => {
    navigationSequence += 1;
    void emitNavigation();
  };
  let historyNavigationScheduled = false;
  const scheduleHistoryNavigation = (): void => {
    if (historyNavigationScheduled) return;
    historyNavigationScheduled = true;
    queueMicrotask(() => {
      historyNavigationScheduled = false;
      if (window.location.href === lastNavigationUrl) return;
      advanceNavigation();
    });
  };
  window.addEventListener("focus", emitFocus, true);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") emitFocus();
  }, true);
  window.addEventListener("load", () => { void emitNavigation(); }, true);
  const historyMarker = `${marker}_history`;
  const historyWindow = window as unknown as Record<string, {
    advanceNavigation: () => void;
    scheduleHistoryNavigation: () => void;
  } | undefined>;
  let historyState = historyWindow[historyMarker];
  if (historyState === undefined) {
    historyState = { advanceNavigation, scheduleHistoryNavigation };
    historyWindow[historyMarker] = historyState;
    const stableHistoryState = historyState;
    const originalPushState = history.pushState.bind(history);
    history.pushState = (data, unused, url) => {
      originalPushState(data, unused, url);
      stableHistoryState.advanceNavigation();
    };
    const originalReplaceState = history.replaceState.bind(history);
    history.replaceState = (data, unused, url) => {
      originalReplaceState(data, unused, url);
      stableHistoryState.advanceNavigation();
    };
    window.addEventListener("hashchange", () => stableHistoryState.scheduleHistoryNavigation(), true);
    window.addEventListener("popstate", () => stableHistoryState.scheduleHistoryNavigation(), true);
  } else {
    historyState.advanceNavigation = advanceNavigation;
    historyState.scheduleHistoryNavigation = scheduleHistoryNavigation;
  }

  document.addEventListener("click", (event) => {
    if (event.target instanceof Element) void emit({ type: "click", target: describe(event.target) });
  }, true);
  document.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    const value: RawValue = target instanceof HTMLInputElement && target.type === "password" ? { redacted: true } : target.value;
    void emit({ type: "input", target: describe(target), value });
  }, true);
  document.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
    const value: RawValue = target instanceof HTMLInputElement && target.type === "password" ? { redacted: true } : target.value;
    void emit({ type: "change", target: describe(target), value });
  }, true);

  const modifiers = new Set(["Alt", "Control", "Meta", "Shift"]);
  const pendingModifiers = new Set<string>();
  const emittedModifiers = new Set<string>();
  const suppressedModifiers = new Set<string>();
  const flushPendingModifiers = (target: ElementFingerprint | undefined): void => {
    for (const modifier of pendingModifiers) {
      void emit({ type: "key", key: modifier, event: "down", ...(target === undefined ? {} : { target }) });
      emittedModifiers.add(modifier);
    }
    pendingModifiers.clear();
  };
  const suppressPendingModifiers = (): void => {
    for (const modifier of pendingModifiers) suppressedModifiers.add(modifier);
    pendingModifiers.clear();
  };
  document.addEventListener("keydown", (event) => {
    if (event.repeat) return;
    const target = event.target instanceof Element ? describe(event.target) : undefined;
    if (modifiers.has(event.key)) {
      pendingModifiers.add(event.key);
      return;
    }
    const editableTarget = event.target instanceof HTMLInputElement
      || event.target instanceof HTMLTextAreaElement
      || event.target instanceof HTMLSelectElement
      || (event.target instanceof HTMLElement && event.target.isContentEditable);
    const printable = event.key.length === 1;
    const pasteOrCut = editableTarget && (event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === "v" || event.key.toLowerCase() === "x");
    const composition = event.isComposing || event.key === "Process" || event.key === "Dead" || event.key === "Unidentified";
    const altGraph = editableTarget && printable && (event.getModifierState("AltGraph") || (event.ctrlKey && event.altKey));
    const textMutation = editableTarget && (composition || pasteOrCut || altGraph || (printable && !event.ctrlKey && !event.metaKey));
    if (event.target instanceof HTMLInputElement && event.target.type === "password" && printable) {
      suppressPendingModifiers();
      return;
    }
    if (textMutation) {
      suppressPendingModifiers();
      return;
    }
    flushPendingModifiers(target);
    void emit({ type: "key", key: event.key, event: "press", ...(target === undefined ? {} : { target }) });
  }, true);
  document.addEventListener("keyup", (event) => {
    if (!modifiers.has(event.key)) return;
    const target = event.target instanceof Element ? describe(event.target) : undefined;
    if (pendingModifiers.delete(event.key) || suppressedModifiers.delete(event.key)) return;
    if (!emittedModifiers.delete(event.key)) return;
    void emit({ type: "key", key: event.key, event: "up", ...(target === undefined ? {} : { target }) });
  }, true);

  let windowX = window.scrollX;
  let windowY = window.scrollY;
  const elementPositions = new WeakMap<Element, { x: number; y: number }>();
  const pendingScrolls = new Map<EventTarget, { dx: number; dy: number; target?: ElementFingerprint }>();
  let scrollFrame = 0;
  const flushScrolls = async (): Promise<void> => {
    if (scrollFrame !== 0) cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    const scrolls = [...pendingScrolls.values()];
    pendingScrolls.clear();
    await Promise.all(scrolls.map((scroll) => sendEvent({ type: "scroll", ...scroll })));
  };
  const flushModifiers = async (): Promise<void> => {
    const releases = [...emittedModifiers];
    emittedModifiers.clear();
    pendingModifiers.clear();
    suppressedModifiers.clear();
    await Promise.all(releases.map((key) => sendEvent({ type: "key", key, event: "up" })));
  };
  const flush = async (): Promise<void> => {
    acceptingEvents = false;
    if (window === window.top && window.location.href !== lastNavigationUrl) {
      navigationSequence += 1;
      await emitNavigation(true);
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await Promise.all([flushScrolls(), flushModifiers()]);
    while (inFlightEmits.size > 0) await Promise.allSettled([...inFlightEmits]);
  };
  window.addEventListener("pagehide", () => { void flush(); }, true);
  window.addEventListener("beforeunload", () => { void flush(); }, true);
  document.addEventListener("scroll", (event) => {
    const target = event.target;
    let dx = 0;
    let dy = 0;
    let fingerprint: ElementFingerprint | undefined;
    if (target === document) {
      dx = window.scrollX - windowX;
      dy = window.scrollY - windowY;
      windowX = window.scrollX;
      windowY = window.scrollY;
    } else if (target instanceof Element) {
      const element = target as HTMLElement;
      const previous = elementPositions.get(target) ?? { x: 0, y: 0 };
      dx = element.scrollLeft - previous.x;
      dy = element.scrollTop - previous.y;
      elementPositions.set(target, { x: element.scrollLeft, y: element.scrollTop });
      fingerprint = describe(target);
    }
    const key = target ?? document;
    const pending = pendingScrolls.get(key);
    pendingScrolls.set(key, {
      dx: (pending?.dx ?? 0) + dx,
      dy: (pending?.dy ?? 0) + dy,
      ...(fingerprint === undefined ? {} : { target: fingerprint }),
    });
    if (scrollFrame !== 0) return;
    scrollFrame = requestAnimationFrame(() => {
      void flushScrolls();
    });
  }, true);
  (window as unknown as Record<string, unknown>)[marker] = {
    root: document.documentElement,
    flush,
    getNavigationToken,
    resume: () => { acceptingEvents = true; },
  };
}

function safeUrlPattern(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === "http:" || url.protocol === "https:") return `${url.origin}${url.pathname}`;
    if (url.protocol === "about:") return `${url.protocol}${url.pathname}`;
    return url.protocol;
  } catch {
    return /^[a-z][a-z0-9+.-]*:/iu.exec(rawUrl)?.[0]?.toLowerCase() ?? "";
  }
}

function sanitizeStartUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
    return `${url.origin}${url.pathname}`;
  } catch {
    throw new Error("manual recorder startUrl must use http or https");
  }
}

export class ManualRecorder {
  private readonly context: BrowserContext;
  private readonly pageManager: PageManager;
  private readonly options: ManualRecordingOptions;
  private readonly events: RawEvent[] = [];
  private readonly pageTargets = new Map<string, ScriptPageTarget>();
  private readonly pageStates = new Map<string, RecorderPageState>();
  private readonly cleanups: Array<() => void> = [];
  private readonly pending = new HandledPromiseSet();
  private readonly attachedPages = new Set<Page>();
  private readonly pageQueues = new Map<string, Promise<void>>();
  private readonly navigationTokens = new Map<string, Set<string>>();
  private readonly unmatchedNavigations = new Map<string, Array<{
    url: string;
    source: "browser" | "frame";
    token?: string;
  }>>();
  private readonly trackedTasks = new WeakSet<Promise<void>>();
  private readonly taskFailures: unknown[] = [];
  private frameNavigationSequence = 0;
  private sequence = 0;
  private activePageId: string;
  private running = false;
  private acceptingTasks = false;
  private safeStartUrl: string | undefined;
  private stopPromise: Promise<RawRecording> | undefined;
  private stoppedRecording: RawRecording | undefined;

  constructor(context: BrowserContext, pageManager: PageManager, initialPageId: string, options: ManualRecordingOptions) {
    this.context = context;
    this.pageManager = pageManager;
    this.activePageId = initialPageId;
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.stoppedRecording !== undefined) throw new Error("manual recorder has already stopped");
    if (this.running) throw new Error("manual recorder is already running");
    const safeStartUrl = sanitizeStartUrl(this.options.startUrl);
    let bridgeState = bridgeStates.get(this.context);
    if (bridgeState === undefined) {
      bridgeState = {
        active: undefined,
        eventBindingInstalled: false,
        focusBindingInstalled: false,
        initScriptInstalled: false,
      };
      bridgeStates.set(this.context, bridgeState);
    }
    if (bridgeState.active !== undefined) throw new Error("manual recorder is already running");
    try {
      const stableState = bridgeState;
      if (!bridgeState.eventBindingInstalled) {
        await this.context.exposeBinding(bindingName, (source, payload: unknown) => {
          stableState.active?.acceptBrowserEvent(source, payload);
        });
        bridgeState.eventBindingInstalled = true;
      }
      if (!bridgeState.focusBindingInstalled) {
        await this.context.exposeBinding(focusBindingName, (source) => {
          stableState.active?.acceptFocus(source);
        });
        bridgeState.focusBindingInstalled = true;
      }
      if (!bridgeState.initScriptInstalled) {
        await this.context.addInitScript(installRecorderListeners, { eventBindingName: bindingName, focusBindingName });
        bridgeState.initScriptInstalled = true;
      }

      this.safeStartUrl = safeStartUrl;
      bridgeState.active = this;
      this.running = true;
      this.acceptingTasks = true;
      const onPage = (page: Page): void => this.attachNewPage(page);
      this.context.on("page", onPage);
      this.cleanups.push(() => this.context.off("page", onPage));
      for (const page of this.context.pages()) this.attachExistingPage(page);
      await this.drainPending();
      await Promise.all([...this.attachedPages].map((page) => this.installInPage(page)));
      await this.drainPending();
    } catch (error) {
      this.acceptingTasks = false;
      this.running = false;
      if (bridgeState.active === this) bridgeState.active = undefined;
      let failure: unknown = this.runCleanups(error);
      try {
        await this.drainPending();
      } catch (pendingError) {
        failure = new AggregateError([failure, pendingError], "manual recorder start rollback failed");
      }
      this.attachedPages.clear();
      this.pageQueues.clear();
      this.pageStates.clear();
      this.pageTargets.clear();
      this.events.length = 0;
      this.sequence = 0;
      throw failure;
    }
  }

  stop(): Promise<RawRecording> {
    if (this.stoppedRecording !== undefined) return Promise.resolve(this.stoppedRecording);
    if (this.stopPromise !== undefined) return this.stopPromise;
    if (!this.running) return Promise.reject(new Error("manual recorder is not running"));
    this.stopPromise = this.performStop();
    return this.stopPromise;
  }

  private async performStop(): Promise<RawRecording> {
    let failure: unknown;
    try {
      await this.flushBrowserState();
    } catch (error) {
      failure = error;
    }
    this.acceptingTasks = false;
    failure = this.runCleanups(failure);
    try {
      await this.drainPending();
    } catch (error) {
      failure = failure === undefined ? error : new AggregateError([failure, error], "manual recorder stop failed");
    }
    this.running = false;
    const bridgeState = bridgeStates.get(this.context);
    if (bridgeState?.active === this) bridgeState.active = undefined;
    this.stoppedRecording = this.buildRecording();
    if (failure !== undefined) throw failure;
    return this.stoppedRecording;
  }

  private buildRecording(): RawRecording {
    return {
      schemaVersion: "m2.raw.v1",
      id: this.options.id,
      name: this.options.name,
      startUrl: this.safeStartUrl ?? sanitizeStartUrl(this.options.startUrl),
      events: [...this.events],
    };
  }

  private acceptFocus(source: RecorderBindingSource): void {
    if (!this.acceptingTasks) return;
    const pageId = this.pageManager.getPageId(source.page);
    if (pageId === undefined) return;
    const pageState = this.pageStates.get(pageId);
    if (pageState?.opened !== true || pageState.closed) return;
    this.enqueuePageLifecycle(pageId, () => this.switchForActivity(source.page, pageId));
  }

  private emit(event: RawEventWithoutSequence): void {
    if (!this.running) return;
    this.events.push({ seq: ++this.sequence, ...event } as RawEvent);
  }

  private acceptBrowserEvent(source: RecorderBindingSource, payload: unknown): void {
    if (!this.running) return;
    const event = parseBrowserEvent(payload);
    if (event === undefined) return;
    const pageId = this.pageManager.getPageId(source.page);
    if (pageId === undefined) return;
    this.switchForActivity(source.page, pageId);
    const context = this.eventContext(pageId, event.frame);
    switch (event.type) {
      case "navigation": {
        const url = safeUrlPattern(event.url);
        this.enqueuePageLifecycle(pageId, () => this.recordNavigation(pageId, url, Promise.resolve(event.title), event.token, "browser"));
        break;
      }
      case "click":
        this.emit({ type: "click", context, target: event.target });
        break;
      case "input":
      case "change":
        this.emit({ type: event.type, context, target: event.target, value: event.value ?? "" });
        break;
      case "key":
        this.emit({ type: "key", context, key: event.key, event: event.event });
        break;
      case "scroll":
        this.emit({ type: "scroll", context, dx: event.dx, dy: event.dy, ...(event.target === undefined ? {} : { target: event.target }) });
        break;
    }
  }

  private eventContext(pageId: string, frame: BrowserRecordedFrame | null): RawEventContext {
    if (frame === null) return { pageId };
    const frameContext: RawFrameContext = {
      ...(frame.name === undefined ? {} : { name: frame.name }),
      ...(frame.url === undefined ? {} : { url: safeUrlPattern(frame.url) }),
      ...(frame.element === undefined ? {} : { element: frame.element }),
    };
    return { pageId, frame: frameContext };
  }

  private switchForActivity(page: Page, pageId: string): void {
    if (this.activePageId === pageId) return;
    const target = this.pageTargets.get(pageId) ?? { urlPattern: safeUrlPattern(page.url()) };
    this.activePageId = pageId;
    this.pageManager.setActivePage(pageId);
    this.emit({ type: "page-switch", context: { pageId }, page: target });
  }

  private attachPage(page: Page): void {
    if (this.attachedPages.has(page)) return;
    this.attachedPages.add(page);
    const pageId = this.pageManager.getPageId(page) ?? this.pageManager.register(page);
    const pageState = this.pageStates.get(pageId) ?? { opened: false, closed: false };
    this.pageStates.set(pageId, pageState);
    const onFrameNavigated = (frame: Frame): void => {
      if (frame !== page.mainFrame()) return;
      const url = safeUrlPattern(frame.url());
      const fallbackToken = `frame:${++this.frameNavigationSequence}`;
      const marker = `__uiAutoAgentRecorderInstalled_${bindingName}`;
      const snapshot = frame.evaluate(async (markerName) => {
        const state = (window as unknown as Record<string, { getNavigationToken?: () => string } | undefined>)[markerName];
        if (document.readyState === "loading") {
          await new Promise<void>((resolve) => document.addEventListener("DOMContentLoaded", () => resolve(), { once: true }));
        }
        return { title: document.title, token: state?.getNavigationToken?.() };
      }, marker).catch(() => ({ title: "", token: undefined }));
      this.enqueuePageLifecycle(pageId, async () => {
        const captured = await snapshot;
        await this.recordNavigation(pageId, url, Promise.resolve(captured.title), captured.token ?? fallbackToken, "frame");
      });
    };
    const onPopup = (popup: Page): void => {
      if (this.pageManager.getPageId(popup) === undefined) this.pageManager.register(popup);
    };
    const onClose = (): void => {
      const target = this.pageTargets.get(pageId) ?? { urlPattern: safeUrlPattern(page.url()) };
      this.enqueuePageLifecycle(pageId, () => {
        if (!pageState.opened) this.emitPageOpen(pageId, target, pageState);
        pageState.closed = true;
        this.emit({ type: "page-close", context: { pageId }, page: target });
        this.navigationTokens.delete(pageId);
        this.unmatchedNavigations.delete(pageId);
        if (this.activePageId !== pageId) return;
        const nextPageId = this.pageManager.getActivePageId();
        if (nextPageId === undefined || nextPageId === pageId) return;
        const nextTarget = this.pageTargets.get(nextPageId);
        if (nextTarget === undefined) return;
        this.activePageId = nextPageId;
        this.emit({ type: "page-switch", context: { pageId: nextPageId }, page: nextTarget });
      });
    };
    page.on("framenavigated", onFrameNavigated);
    page.on("popup", onPopup);
    page.on("close", onClose);
    this.cleanups.push(() => {
      page.off("framenavigated", onFrameNavigated);
      page.off("popup", onPopup);
      page.off("close", onClose);
    });
  }

  private attachExistingPage(page: Page): void {
    const pageId = this.pageManager.getPageId(page) ?? this.pageManager.register(page);
    if (!this.pageStates.has(pageId)) this.pageStates.set(pageId, { opened: true, closed: false });
    this.attachPage(page);
    this.trackTask((async () => {
      this.pageTargets.set(pageId, await this.buildPageTarget(page));
      await this.installInPage(page);
    })());
  }

  private attachNewPage(page: Page): void {
    if (!this.acceptingTasks || this.attachedPages.has(page)) return;
    const pageId = this.pageManager.getPageId(page) ?? this.pageManager.register(page);
    const pageState = { opened: false, closed: false };
    this.pageStates.set(pageId, pageState);
    this.attachPage(page);
    this.enqueuePageLifecycle(pageId, () => this.handlePageOpen(page, pageId, pageState));
  }

  private async handlePageOpen(page: Page, pageId: string, pageState: RecorderPageState): Promise<void> {
    await page.waitForLoadState("domcontentloaded").catch(() => undefined);
    await this.installInPage(page);
    const target = await this.buildPageTarget(page);
    this.pageTargets.set(pageId, target);
    if (pageState.closed) return;
    this.emitPageOpen(pageId, target, pageState);
  }

  private async recordNavigation(
    pageId: string,
    url: string,
    titlePromise: Promise<string>,
    token?: string,
    source?: "browser" | "frame",
  ): Promise<void> {
    const unmatched = this.unmatchedNavigations.get(pageId) ?? [];
    let oppositeIndex = -1;
    if (source !== undefined) {
      for (let index = unmatched.length - 1; index >= 0; index -= 1) {
        const candidate = unmatched[index]!;
        const exactToken = token !== undefined && candidate.token === token;
        const fallbackToken = token?.startsWith("frame:") === true || candidate.token?.startsWith("frame:") === true;
        if (candidate.url === url && candidate.source !== source && (exactToken || fallbackToken)) {
          oppositeIndex = index;
          break;
        }
      }
    }
    if (token !== undefined) {
      const tokens = this.navigationTokens.get(pageId) ?? new Set<string>();
      this.navigationTokens.set(pageId, tokens);
      if (tokens.has(token)) {
        if (oppositeIndex >= 0) unmatched.splice(oppositeIndex, 1);
        return;
      }
      tokens.add(token);
      if (tokens.size > 32) tokens.delete(tokens.values().next().value!);
    }
    if (oppositeIndex >= 0) {
      unmatched.splice(oppositeIndex, 1);
      return;
    }
    if (source !== undefined) {
      unmatched.push({ url, source, ...(token === undefined ? {} : { token }) });
      if (unmatched.length > 8) unmatched.shift();
      this.unmatchedNavigations.set(pageId, unmatched);
    }
    const title = await titlePromise;
    const target: ScriptPageTarget = { urlPattern: url, ...(title.length === 0 ? {} : { title }) };
    this.pageTargets.set(pageId, target);
    const pageState = this.pageStates.get(pageId);
    if (pageState?.closed === true) return;
    if (pageState !== undefined && !pageState.opened) {
      this.emitPageOpen(pageId, target, pageState);
      return;
    }
    this.emit({
      type: "navigate",
      context: { pageId },
      url,
      ...(title.length === 0 ? {} : { title }),
    });
  }

  private emitPageOpen(pageId: string, target: ScriptPageTarget, pageState: RecorderPageState): void {
    if (pageState.opened || pageState.closed) return;
    pageState.opened = true;
    this.emit({ type: "page-open", context: { pageId }, page: target });
    if (this.activePageId === pageId) return;
    this.activePageId = pageId;
    this.pageManager.setActivePage(pageId);
    this.emit({ type: "page-switch", context: { pageId }, page: target });
  }

  private async installInPage(page: Page): Promise<void> {
    await Promise.all(page.frames().map((frame) => frame.evaluate(
      installRecorderListeners,
      { eventBindingName: bindingName, focusBindingName },
    ).catch(() => undefined)));
  }

  private async buildPageTarget(page: Page): Promise<ScriptPageTarget> {
    const urlPattern = safeUrlPattern(page.url());
    const title = await page.title().catch(() => "");
    const pageId = this.pageManager.getPageId(page);
    const opener = pageId === undefined ? undefined : await this.pageManager.getOpener(pageId);
    if (opener === undefined) return { urlPattern, ...(title.length === 0 ? {} : { title }) };
    return {
      urlPattern,
      ...(title.length === 0 ? {} : { title }),
      opener: {
        urlPattern: safeUrlPattern(opener.url),
        ...(opener.title.length === 0 ? {} : { title: opener.title }),
      },
    };
  }

  private trackTask(task: Promise<void>): void {
    this.trackedTasks.add(task);
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      (error) => {
        this.pending.delete(task);
        this.taskFailures.push(error);
      },
    );
  }

  private enqueuePageLifecycle(pageId: string, work: () => Promise<void> | void): void {
    if (!this.acceptingTasks) return;
    const previous = this.pageQueues.get(pageId) ?? Promise.resolve();
    const task = previous.then(work, work);
    this.pageQueues.set(pageId, task);
    this.trackTask(task);
    void task.then(
      () => { if (this.pageQueues.get(pageId) === task) this.pageQueues.delete(pageId); },
      () => { if (this.pageQueues.get(pageId) === task) this.pageQueues.delete(pageId); },
    );
  }

  private async drainPending(): Promise<void> {
    const failures: unknown[] = [];
    while (this.pending.size > 0) {
      const tasks = [...this.pending];
      const results = await Promise.allSettled(tasks);
      for (const task of tasks) this.pending.delete(task);
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected" && !this.trackedTasks.has(tasks[index]!)) failures.push(result.reason);
      }
    }
    await Promise.resolve();
    failures.push(...this.taskFailures.splice(0));
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "manual recorder tasks failed");
  }

  private runCleanups(existingFailure: unknown): unknown {
    let failure = existingFailure;
    for (const cleanup of this.cleanups.splice(0)) {
      try {
        cleanup();
      } catch (error) {
        failure = failure === undefined
          ? error
          : new AggregateError([failure, error], "manual recorder cleanup failed");
      }
    }
    return failure;
  }

  private async flushBrowserState(): Promise<void> {
    const marker = `__uiAutoAgentRecorderInstalled_${bindingName}`;
    await Promise.all(this.context.pages().flatMap((page) => page.frames().map(async (frame) => {
      await frame.evaluate(async (markerName) => {
        const state = (window as unknown as Record<string, { flush?: () => Promise<void> } | undefined>)[markerName];
        await state?.flush?.();
      }, marker).catch(() => undefined);
    })));
  }
}
