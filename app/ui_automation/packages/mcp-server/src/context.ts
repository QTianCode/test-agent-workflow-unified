import { redactValue, REDACTED_VALUE, resolveAllowlist } from "@ui-auto-agent/security-policy";
import { InMemoryTraceStore } from "@ui-auto-agent/observability";
import { InMemorySessionStore } from "@ui-auto-agent/session-store";
import { PlaywrightDriver } from "@ui-auto-agent/web-driver";
import type { HandlerContext, ManageableDriver } from "./handlers.js";
import type { AutomationScript } from "@ui-auto-agent/automation-script";
import { HarnessFacade, createConfiguredVisionProviderFromFile, resolveWorkspaceRoot } from "@ui-auto-agent/harness";
import { WebHarnessDriverAdapter } from "@ui-auto-agent/web-driver";
import { resolve } from "node:path";
import { McpScriptStore } from "./script-store.js";

/**
 * 组装 HandlerContext（web-driver + session-store + trace-store + security-policy）
 * 供 stdio 入口与 benchmarks runner 复用。
 */
export function createContext(options: { workspaceRoot?: string; reportsRoot?: string } = {}): {
  ctx: HandlerContext;
  driver: ManageableDriver;
} {
  // URL_ALLOWLIST 是额外域名；默认 profile 始终允许本地 fixture 与 rrzuji.com 子域名。
  const allowlist = resolveAllowlist(process.env.URL_ALLOWLIST);
  const driver = new PlaywrightDriver({ allowlist });

  const sessionStore = new InMemorySessionStore({
    onClose: async (record) => {
      await driver.closeSession(record.id);
    },
  });

  const traceStore = new InMemoryTraceStore();
  traceStore.setRedactor((step) => {
    const locator = step.locator;
    if (step.tool !== "type" || locator === undefined) return step;
    const candidate = locator.kind === "role" ? locator.name ?? "" : locator.kind === "label" ? locator.label : "";
    if (candidate && redactValue(candidate, candidate) === REDACTED_VALUE) {
      const request = step.request?.kind === "type"
        ? { ...step.request, text: "[redacted]" }
        : step.request;
      return {
        ...step,
        locator: { ...locator, ...(locator.kind === "role" ? { name: REDACTED_VALUE } : { label: REDACTED_VALUE }) },
        ...(request === undefined ? {} : { request }),
        redacted: true,
      };
    }
    return step;
  });

  const rootResult = options.workspaceRoot === undefined
    ? resolveWorkspaceRoot()
    : resolveWorkspaceRoot({ workspaceRoot: options.workspaceRoot });
  if (!rootResult.ok) throw new Error(rootResult.error.message);
  const workspaceRoot = rootResult.workspaceRoot;
  const visionProvider = createConfiguredVisionProviderFromFile(workspaceRoot);
  const scripts = new Map<string, AutomationScript>();
  const scriptStore = options.workspaceRoot === undefined ? undefined : new McpScriptStore(workspaceRoot);
  const harness = new HarnessFacade({
    workspaceRoot,
    driver: new WebHarnessDriverAdapter(driver),
    reportsRoot: options.reportsRoot ?? resolve(workspaceRoot, "reports"),
    ...(visionProvider === undefined ? {} : { visionProvider }),
  });
  const ctx: HandlerContext = { driver, sessionStore, traceStore, allowlist, scripts, workspaceRoot, ...(scriptStore === undefined ? {} : { scriptStore }), harness };
  return { ctx, driver };
}
