export type PageLifecycle = "active" | "blank" | "closed";
export type LocatorState = "not-found" | "not-actionable" | "ready";

export type PageDiagnosticInput = { pageId: string; url: string; closed: boolean };
export type PageDiagnostic = { pageId: string; url: string; lifecycle: PageLifecycle };
export type LocatorDiagnosticInput = { matchCount: number; visible?: boolean; actionable?: boolean };
export type LocatorDiagnostic = { state: LocatorState; matchCount: number };
export type NetworkFailureClassification = "SUBREQUEST_POLICY_BLOCKED" | "HTTP_ERROR" | "UNKNOWN_NETWORK_FAILURE";
export type NetworkFailureDiagnostic = {
  code: NetworkFailureClassification;
  hosts: string[];
  nextAction: string;
};
export type HandoffBundle = {
  schemaVersion: "handoff.v1";
  flowRunId: string;
  lastSuccessfulStepId?: string;
  failedStepId: string;
  pages: PageDiagnostic[];
  frames: Array<Record<string, unknown>>;
  locator: LocatorDiagnostic;
  recoveryAttempts: string[];
};

export function classifyPageLifecycle(page: { url: string; closed: boolean }): PageLifecycle {
  if (page.closed) return "closed";
  if (page.url === "about:blank" || page.url.trim() === "") return "blank";
  return "active";
}

export function classifyLocatorState(locator: LocatorDiagnosticInput): LocatorState {
  if (locator.matchCount === 0) return "not-found";
  if (locator.visible === false || locator.actionable === false) return "not-actionable";
  return "ready";
}

export function classifyNetworkFailure(input: {
  console: string[];
  blockedSubrequests: Array<{ host: string; reason: string }>;
  recentResponses: Array<{ status: number }>;
}): NetworkFailureDiagnostic {
  const blockedSignal = input.console.some((text) => text.includes("ERR_BLOCKED_BY_CLIENT")) && input.blockedSubrequests.length > 0;
  if (blockedSignal && input.recentResponses.every((response) => response.status < 400)) {
    return {
      code: "SUBREQUEST_POLICY_BLOCKED",
      hosts: [...new Set(input.blockedSubrequests.map((item) => item.host))],
      nextAction: "inspect allowlist and blocked hosts before retrying locators or diagnosing authentication",
    };
  }
  if (input.recentResponses.some((response) => response.status >= 400)) {
    return { code: "HTTP_ERROR", hosts: [], nextAction: "inspect the HTTP status and response contract before changing browser policy" };
  }
  return { code: "UNKNOWN_NETWORK_FAILURE", hosts: [], nextAction: "collect request, response, console, and frame evidence before changing the flow" };
}

export function buildHandoffBundle(input: {
  flowRunId: string;
  lastSuccessfulStepId?: string;
  failedStepId: string;
  pages: PageDiagnosticInput[];
  frames: Array<Record<string, unknown>>;
  locator: LocatorDiagnosticInput;
  recoveryAttempts: string[];
  inputs?: Record<string, string>;
}): HandoffBundle {
  return {
    schemaVersion: "handoff.v1",
    flowRunId: input.flowRunId,
    ...(input.lastSuccessfulStepId === undefined ? {} : { lastSuccessfulStepId: input.lastSuccessfulStepId }),
    failedStepId: input.failedStepId,
    pages: input.pages.map((page) => ({ pageId: page.pageId, url: page.url, lifecycle: classifyPageLifecycle(page) })),
    frames: input.frames,
    locator: { state: classifyLocatorState(input.locator), matchCount: input.locator.matchCount },
    recoveryAttempts: [...input.recoveryAttempts],
  };
}
