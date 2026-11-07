import type { Frame, Page, Request, Response } from "playwright";
import type { FrameTarget } from "@ui-auto-agent/driver-contract";

export type FrameLoadState = "unknown" | "loading" | "domcontentloaded" | "loaded" | "timeout";
export interface FrameContentSummary {
  hasDocument: boolean;
  bodyChildCount: number;
  businessNodeCount: number;
}
export interface FrameDiagnostic {
  target: FrameTarget;
  frameUrl: string;
  loadState: FrameLoadState;
  contentSummary: FrameContentSummary;
  console: Array<{ type?: string; text: string }>;
  pageErrors: string[];
  failedRequests: Array<{ url: string; method?: string; failure?: string }>;
  blockedSubrequests: Array<{ url: string; method?: string; reason: string }>;
  recentResponses: Array<{ url: string; status: number; statusText?: string }>;
  screenshotRef?: string;
  screenshotContent?: Uint8Array;
  traceStepRef: string;
}

export type FrameEvidenceSummary = {
  target?: FrameTarget;
  console: Array<{ type?: string; text: string }>;
  pageErrors: string[];
  blockedSubrequests: Array<{ host: string; method?: string; reason: string }>;
  networkSummary: { failedRequests: number; blockedRequests: number; recentErrorResponses: number };
  redacted: true;
};

type PageEvents = Pick<FrameDiagnostic, "console" | "pageErrors" | "failedRequests" | "blockedSubrequests" | "recentResponses">;
const eventsByPage = new WeakMap<object, PageEvents>();

export function installFrameDiagnostics(page: Page): void {
  if (eventsByPage.has(page)) return;
  const events: PageEvents = { console: [], pageErrors: [], failedRequests: [], blockedSubrequests: [], recentResponses: [] };
  eventsByPage.set(page, events);
  page.on("console", (message) => {
    events.console.push({ type: message.type(), text: message.text() });
    if (events.console.length > 100) events.console.shift();
  });
  page.on("pageerror", (error) => {
    events.pageErrors.push(error instanceof Error ? error.message : String(error));
    if (events.pageErrors.length > 100) events.pageErrors.shift();
  });
  page.on("requestfailed", (request: Request) => {
    const failure = request.failure()?.errorText;
    events.failedRequests.push({ url: request.url(), method: request.method(), ...(failure === undefined ? {} : { failure }) });
    if (events.failedRequests.length > 100) events.failedRequests.shift();
  });
  page.on("response", (response: Response) => {
    const status = response.status();
    if (status >= 400) {
      events.recentResponses.push({ url: response.url(), status, statusText: response.statusText() });
      if (events.recentResponses.length > 20) events.recentResponses.shift();
    }
  });
}

export function recordBlockedSubrequest(page: Page, entry: { url: string; method?: string; reason: string }): void {
  const events = eventsByPage.get(page);
  if (events === undefined) return;
  const safeUrl = (() => {
    try {
      const parsed = new URL(entry.url);
      parsed.search = "";
      parsed.hash = "";
      return parsed.toString();
    } catch {
      return entry.url.split(/[?#]/, 1)[0] ?? entry.url;
    }
  })();
  events.blockedSubrequests.push({ ...entry, url: safeUrl });
  if (events.blockedSubrequests.length > 100) events.blockedSubrequests.shift();
}

function eventSnapshot(page: Page): PageEvents {
  const value = eventsByPage.get(page);
  return value === undefined
    ? { console: [], pageErrors: [], failedRequests: [], blockedSubrequests: [], recentResponses: [] }
    : { console: [...value.console], pageErrors: [...value.pageErrors], failedRequests: [...value.failedRequests], blockedSubrequests: [...value.blockedSubrequests], recentResponses: [...value.recentResponses] };
}

export function summarizePageDiagnostics(page: Page): { console: Array<{ type?: string; text: string }>; pageErrors: string[]; failedRequests: Array<{ method?: string; failure?: string }>; blockedSubrequests: Array<{ host: string; method?: string; reason: string }>; recentResponses: Array<{ status: number; statusText?: string }> } {
  const events = eventSnapshot(page);
  const redact = (value: string) => value.replace(/(?:password|token|authorization|cookie|secret)\s*[:=]\s*[^\s]+/gi, "$1=[REDACTED]").replace(/https?:\/\/[^\s"']+/gi, "[URL_REDACTED]");
  const hostOnly = (value: string) => { try { return new URL(value).hostname; } catch { return "[INVALID_HOST]"; } };
  return {
    console: events.console.slice(-100).map((item) => ({ ...(item.type === undefined ? {} : { type: item.type }), text: redact(item.text) })),
    pageErrors: events.pageErrors.slice(-100).map(redact),
    failedRequests: events.failedRequests.slice(-20).map((item) => ({ ...(item.method === undefined ? {} : { method: item.method }), ...(item.failure === undefined ? {} : { failure: redact(item.failure) }) })),
    blockedSubrequests: events.blockedSubrequests.slice(-20).map((item) => ({ host: hostOnly(item.url), ...(item.method === undefined ? {} : { method: item.method }), reason: item.reason })),
    recentResponses: events.recentResponses.slice(-20).map((item) => ({ status: item.status, ...(item.statusText === undefined ? {} : { statusText: redact(item.statusText) }) })),
  };
}

export async function diagnoseFrame(page: Page, frame: Frame | null, target: FrameTarget, options?: { loadState?: FrameLoadState; screenshotRef?: string; traceStepRef?: string }): Promise<FrameDiagnostic> {
  const contentSummary = frame === null ? { hasDocument: false, bodyChildCount: 0, businessNodeCount: 0 } : await frame.evaluate(() => {
    const doc = document;
    const body = doc?.body;
    const businessNodeCount = body === null ? 0 : Array.from(body.querySelectorAll("button,a,input,select,textarea,[role],[data-testid],h1,h2,h3,h4,h5,h6")).length;
    return { hasDocument: Boolean(doc), bodyChildCount: body?.children.length ?? 0, businessNodeCount };
  }).catch(() => ({ hasDocument: false, bodyChildCount: 0, businessNodeCount: 0 }));
  const screenshotContent = typeof (page as Page & { screenshot?: unknown }).screenshot === "function"
    ? await page.screenshot({ type: "png" }).catch(() => undefined)
    : undefined;
  const frameUrl = frame?.url() ?? page.url();
  const screenshotRef = options?.screenshotRef ?? `evidence/screenshots/frame-${encodeURIComponent(frameUrl).slice(0, 100)}.png`;
  const traceStepRef = options?.traceStepRef ?? `frame:${encodeURIComponent(target.selector ?? target.name ?? target.urlPattern ?? frameUrl)}`;
  return {
    target,
    frameUrl,
    loadState: options?.loadState ?? "unknown",
    contentSummary,
    ...eventSnapshot(page),
    screenshotRef,
    traceStepRef,
    ...(screenshotContent === undefined ? {} : { screenshotContent }),
  };
}

export function frameHasBusinessContent(diagnostic: FrameDiagnostic): boolean {
  return diagnostic.contentSummary.hasDocument && diagnostic.contentSummary.businessNodeCount > 0;
}

/** Returns safe, count-only diagnostics for per-step evidence manifests. */
export function summarizeFrameEvidence(diagnostic: FrameDiagnostic): FrameEvidenceSummary {
  const hostOnly = (value: string) => { try { return new URL(value).hostname; } catch { return "[INVALID_HOST]"; } };
  return {
    ...(diagnostic.target === undefined ? {} : { target: diagnostic.target }),
    console: diagnostic.console.map((item) => ({ ...(item.type === undefined ? {} : { type: item.type }), text: item.text.replace(/(?:password|token|authorization|cookie|secret)\s*[:=]\s*[^\s]+/gi, "$1=[REDACTED]") })),
    pageErrors: diagnostic.pageErrors.map((item) => item.replace(/(?:password|token|authorization|cookie|secret)\s*[:=]\s*[^\s]+/gi, "$1=[REDACTED]").replace(/https?:\/\/[^\s"']+/gi, "[URL_REDACTED]")),
    blockedSubrequests: diagnostic.blockedSubrequests.map((item) => ({ host: hostOnly(item.url), ...(item.method === undefined ? {} : { method: item.method }), reason: item.reason })),
    networkSummary: { failedRequests: diagnostic.failedRequests.length, blockedRequests: diagnostic.blockedSubrequests.length, recentErrorResponses: diagnostic.recentResponses.length },
    redacted: true,
  };
}
