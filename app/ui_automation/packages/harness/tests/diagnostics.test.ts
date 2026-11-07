import { describe, expect, it } from "vitest";
import { buildHandoffBundle, classifyPageLifecycle, classifyLocatorState, classifyNetworkFailure } from "../src/diagnostics.js";

describe("runtime diagnostics", () => {
  it("classifies client-blocked requests as an allowlist problem before auth", () => {
    expect(classifyNetworkFailure({
      console: ["Failed to load resource: net::ERR_BLOCKED_BY_CLIENT.Inspector"],
      blockedSubrequests: [{ host: "test1-go-micro.rrzuji.com", reason: "subrequest host is not in allowlist" }],
      recentResponses: [],
    })).toMatchObject({ code: "SUBREQUEST_POLICY_BLOCKED", hosts: ["test1-go-micro.rrzuji.com"] });
  });
  it("classifies blank and closed page lifecycles", () => {
    expect(classifyPageLifecycle({ url: "about:blank", closed: false })).toBe("blank");
    expect(classifyPageLifecycle({ url: "https://example.test", closed: true })).toBe("closed");
    expect(classifyPageLifecycle({ url: "https://example.test", closed: false })).toBe("active");
  });

  it("classifies locator resolution separately from actionability", () => {
    expect(classifyLocatorState({ matchCount: 0 })).toBe("not-found");
    expect(classifyLocatorState({ matchCount: 1, visible: true, actionable: false })).toBe("not-actionable");
    expect(classifyLocatorState({ matchCount: 1, visible: true, actionable: true })).toBe("ready");
  });

  it("builds a deterministic handoff bundle", () => {
    expect(buildHandoffBundle({
      flowRunId: "run-1",
      lastSuccessfulStepId: "open-login",
      failedStepId: "agree-privacy",
      pages: [{ pageId: "page-1", url: "about:blank", closed: false }],
      frames: [],
      locator: { matchCount: 0 },
      recoveryAttempts: ["retry"],
    })).toEqual({
      schemaVersion: "handoff.v1",
      flowRunId: "run-1",
      lastSuccessfulStepId: "open-login",
      failedStepId: "agree-privacy",
      pages: [{ pageId: "page-1", url: "about:blank", lifecycle: "blank" }],
      frames: [],
      locator: { state: "not-found", matchCount: 0 },
      recoveryAttempts: ["retry"],
    });
  });

  it("does not expose input values in handoff metadata", () => {
    const bundle = buildHandoffBundle({ flowRunId: "run-2", failedStepId: "login", pages: [], frames: [], locator: { matchCount: 0 }, recoveryAttempts: [], inputs: { login_password: "secret" } });
    expect(JSON.stringify(bundle)).not.toContain("secret");
  });
});
