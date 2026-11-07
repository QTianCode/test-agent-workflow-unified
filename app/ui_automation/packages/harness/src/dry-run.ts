import { ACTION_KINDS } from "@ui-auto-agent/driver-contract";
import { resolveAuthDefaults, type CaseDefinition, type CaseStep } from "./case-schema.js";
import type { CapabilitySet } from "./platform-contract.js";
import { normalizeLocator, type LocatorPolicyInput } from "./locator-policy.js";

export type DryRunStatus = "ready" | "warnings" | "blocked";
export type DryRunIssueSeverity = "info" | "warning" | "blocked";
export type DryRunIssue = {
  code: string;
  severity: DryRunIssueSeverity;
  message: string;
  stepId?: string;
};

export type DryRunResult = {
  schemaVersion: "dry-run.v1";
  caseName: string;
  status: DryRunStatus;
  summary: string;
  blockedSteps: string[];
  requiredCapabilities: string[];
  inputContract: { required: string[]; optional: string[]; secretNames: string[] };
  outputContract: { names: string[]; secretNames: string[] };
  navigationReview: { status: "approved" | "warnings" | "blocked"; entryUrl: string; urls: string[]; issues: string[] };
  evidencePlan: { default: { on: string[]; include: string[] }; steps: Array<{ stepId: string; on: string[]; include: string[] }> };
  /** 登录态复用计划（仅声明 auth 的 case 出现）。 */
  authPlan?: { profile: string; mode: "reuse" | "fresh"; ttlHours: number; origins: string[]; authStepCount: number };
  issues: DryRunIssue[];
};

export type DryRunOptions = { capabilities?: CapabilitySet; defaultEvidence?: { on?: string[]; include?: string[] } };

// 动作类条目从 driver-contract 的单一事实源 ACTION_KINDS 派生，同名 identity 映射；
// 其余为 case 兼容别名（press）与断言/观察类条目（非动作，不属 ACTION_KINDS）。
const ACTION_CAPABILITY: Record<string, string> = {
  ...Object.fromEntries(ACTION_KINDS.map((kind) => [kind, kind])),
  press: "press_key", assert: "assert", read_attr: "read_attr", read_text: "read_text",
  screenshot: "screenshot", snapshot: "snapshot",
};
const VALID_EVIDENCE_ON = new Set(["failure", "navigation", "frame-resolution", "case-authoring"]);
const VALID_EVIDENCE_INCLUDE = new Set(["snapshot", "screenshot", "console", "network-summary", "frame-diagnostic"]);
const VALID_ACTIONS = new Set(Object.keys(ACTION_CAPABILITY));
const VALID_URL_MATCH = new Set(["exact", "contains", "glob"]);

function recordInputNames(value: unknown, found: Map<string, Set<string>>, stepId: string): void {
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  if (record.kind === "input" && typeof record.name === "string") {
    const steps = found.get(record.name) ?? new Set<string>();
    steps.add(stepId);
    found.set(record.name, steps);
  }
  for (const child of Object.values(record)) recordInputNames(child, found, stepId);
  if (Array.isArray(value)) for (const child of value) recordInputNames(child, found, stepId);
}

function issue(issues: DryRunIssue[], code: string, severity: DryRunIssueSeverity, message: string, stepId?: string): void {
  issues.push({ code, severity, message, ...(stepId === undefined ? {} : { stepId }) });
}

type FrameTargetLike = { selector?: string; name?: string; urlPattern?: string };

function checkFrame(step: CaseStep, issues: DryRunIssue[]): boolean {
  const action = step.action as Record<string, unknown>;
  const actionContext = action.context as Record<string, unknown> | undefined;
  const frame = step.context?.frame ?? actionContext?.frame as FrameTargetLike | undefined;
  if (frame === undefined) return false;
  const fields = [frame.selector, frame.name, frame.urlPattern].filter(Boolean);
  if (fields.length !== 1) issue(issues, "FRAME_TARGET_AMBIGUOUS", "blocked", "frame target must provide exactly one selector, name, or urlPattern", step.id);
  if (frame.urlPattern !== undefined) {
    try { new RegExp(frame.urlPattern); } catch { issue(issues, "FRAME_TARGET_INVALID", "blocked", "frame urlPattern is not a valid pattern", step.id); }
  }
  return true;
}

function checkEvidence(step: CaseStep, issues: DryRunIssue[]): void {
  const evidence = (step as unknown as { evidence?: unknown }).evidence;
  if (evidence === undefined) return;
  if (typeof evidence !== "object" || evidence === null) { issue(issues, "ILLEGAL_EVIDENCE", "blocked", "evidence must be an object", step.id); return; }
  const value = evidence as { on?: unknown; include?: unknown };
  for (const item of [...(Array.isArray(value.on) ? value.on : []), ...(Array.isArray(value.include) ? value.include : [])]) {
    if (typeof item !== "string" || (Array.isArray(value.on) && value.on.includes(item) && !VALID_EVIDENCE_ON.has(item)) || (Array.isArray(value.include) && value.include.includes(item) && !VALID_EVIDENCE_INCLUDE.has(item))) {
      issue(issues, "ILLEGAL_EVIDENCE", "blocked", `unsupported evidence '${String(item)}'`, step.id);
    }
  }
}

/** 递归检测 action/context 内是否包含 `kind: "frame"` 定位器（wait 条件的 locator、注入后的 locator 等）。 */
function actionUsesFrameLocator(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(actionUsesFrameLocator);
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.kind === "frame" && typeof record.selector === "string") return true;
  return Object.values(record).some(actionUsesFrameLocator);
}

/** 判定是否为"主框架就绪信号"等待：wait + text 条件（自带自动等待，不依赖 frame 解析）。
 *  注意：url 条件在 SPA 下依赖 load 事件并不可靠，不作为 iframe 就绪信号。 */
function isMainFrameReadyWait(step: CaseStep): boolean {
  const action = step.action as Record<string, unknown>;
  if (action.kind !== "wait") return false;
  const condition = action.condition as Record<string, unknown> | undefined;
  if (condition === undefined) return false;
  return condition.type === "text";
}

/** 判定步骤是否为"触发类"步骤（改变页面状态，重置就绪信号窗口）。
 *  带 frame 上下文的步骤作用于 iframe 内部，不改变主框架/iframe 注入状态，不算触发。 */
function isTriggerStep(step: CaseStep): boolean {
  const action = step.action as Record<string, unknown>;
  const kind = typeof action.kind === "string" ? action.kind : "";
  if (!["navigate", "click", "select", "toggle", "drag", "navigation_history", "press", "press_key", "key_sequence"].includes(kind)) return false;
  if (step.context?.frame !== undefined) return false;
  const actionContext = action.context as Record<string, unknown> | undefined;
  if (actionContext?.frame !== undefined) return false;
  return true;
}

function navigationReview(definition: CaseDefinition, issues: DryRunIssue[]): DryRunResult["navigationReview"] {
  const urls = [definition.entry.url, ...definition.steps.flatMap((step) => typeof step.action.url === "string" ? [step.action.url] : [])];
  const reviewIssues: string[] = [];
  for (const value of urls) {
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      if (host === "business.example" || host.endsWith(".example") || host.includes("placeholder") || host.includes("your-")) {
        reviewIssues.push("BUSINESS_URL_GUESS");
        issue(issues, "BUSINESS_URL_GUESS", "blocked", `navigation URL appears guessed: ${host}`);
      }
    } catch { issue(issues, "INVALID_NAVIGATION_URL", "blocked", `invalid navigation URL: ${value}`); reviewIssues.push("INVALID_NAVIGATION_URL"); }
  }
  return { status: reviewIssues.length > 0 ? "blocked" : "approved", entryUrl: definition.entry.url, urls, issues: [...new Set(reviewIssues)] };
}

/**
 * 收集步骤中所有 locator 位置。Case 标准写法是 `action.target`，
 * 同时兼容 `action.locator`，并覆盖 assert 与 wait 条件内的嵌套 locator。
 */
function collectLocators(step: CaseStep): unknown[] {
  const action = step.action as Record<string, unknown>;
  const assertion = action.assertion as Record<string, unknown> | undefined;
  const condition = action.condition as Record<string, unknown> | undefined;
  const verify = step.verify as Record<string, unknown> | undefined;
  return [
    action.target, action.locator,
    assertion?.target, assertion?.locator,
    condition?.locator,
    verify?.target, verify?.locator,
  ].filter((value) => value !== undefined && typeof value === "object" && value !== null && "kind" in (value as object));
}

function checkLocators(step: CaseStep, issues: DryRunIssue[]): boolean {
  let blocked = false;
  for (const locator of collectLocators(step)) {
    try {
      normalizeLocator(locator as LocatorPolicyInput);
    } catch (error) {
      issue(issues, "ILLEGAL_LOCATOR", "blocked", error instanceof Error ? error.message : String(error), step.id);
      blocked = true;
    }
  }
  return blocked;
}

export function dryRunCase(definition: CaseDefinition, options: DryRunOptions = {}): DryRunResult {
  const issues: DryRunIssue[] = [];
  const requiredCapabilities = new Set<string>();
  const blockedSteps = new Set<string>();
  const capabilities = options.capabilities ?? { platform: definition.platform, actions: [...VALID_ACTIONS], assertions: ["text", "url", "visible", "enabled", "exists", "value"], observations: ["snapshot", "screenshot", "read_attr", "read_text"] };
  const outputNames = new Set<string>();
  const inputRefs = new Map<string, Set<string>>();
  const stepEvidence: DryRunResult["evidencePlan"]["steps"] = [];
  const caseEvidence = definition.evidence;
  const defaultEvidence = { on: options.defaultEvidence?.on ?? caseEvidence?.on ?? ["failure", "frame-resolution"], include: options.defaultEvidence?.include ?? caseEvidence?.include ?? ["snapshot", "screenshot", "console", "network-summary"] };
  let readyWaitSeenSinceTrigger = false;

  for (const step of definition.steps) {
    const action = step.action as Record<string, unknown>;
    const assertion = action.assertion as Record<string, unknown> | undefined;
    const kind = typeof action.kind === "string" ? action.kind : "";
    const capability = ACTION_CAPABILITY[kind];
    if (!VALID_ACTIONS.has(kind)) { issue(issues, "ILLEGAL_KIND", "blocked", `unsupported action kind '${kind || "<missing>"}'`, step.id); blockedSteps.add(step.id); }
    else {
      requiredCapabilities.add(`${kind === "assert" ? "assertion" : kind.startsWith("read_") || kind === "snapshot" || kind === "screenshot" ? "observation" : "action"}:${capability}`);
      const available = kind === "assert" ? capabilities.assertions : kind.startsWith("read_") || kind === "snapshot" || kind === "screenshot" ? capabilities.observations : capabilities.actions;
      const actual = kind === "assert" && typeof assertion?.kind === "string" ? assertion.kind : capability;
      if (!available.includes(actual)) { issue(issues, "MISSING_CAPABILITY", "blocked", `driver does not provide '${actual}'`, step.id); blockedSteps.add(step.id); }
    }
    if (step.output !== undefined) {
      if (outputNames.has(step.output.name)) { issue(issues, "DUPLICATE_OUTPUT", "blocked", `output '${step.output.name}' is declared more than once`, step.id); blockedSteps.add(step.id); }
      outputNames.add(step.output.name);
    }
    recordInputNames(step.action, inputRefs, step.id);
    const hasFrame = checkFrame(step, issues);
    if (hasFrame) requiredCapabilities.add("frame-resolution");
    // SPA 异步注入：driver 层已内置 auto-wait（locate 对结构化 locator 轮询等待目标出现、
    // frame 解析两段式等待），case 无需强制手写 text wait 就绪信号；此处仅为可选的提示。
    const usesFrameLocator = hasFrame || actionUsesFrameLocator(step.action) || actionUsesFrameLocator((step.action as Record<string, unknown>).context);
    if (usesFrameLocator && !readyWaitSeenSinceTrigger) {
      issue(issues, "FRAME_READY_SIGNAL_MISSING", "info", "此步骤在触发步骤（navigate/click）后直接定位 frame；driver 已内置 auto-wait，可正常运行。若想缩短单步等待预算，可在其前加一个主框架 text wait 就绪信号", step.id);
    }
    if (isMainFrameReadyWait(step)) readyWaitSeenSinceTrigger = true;
    if (isTriggerStep(step)) readyWaitSeenSinceTrigger = false;
    checkEvidence(step, issues);
    if (issues.some((entry) => entry.stepId === step.id && entry.severity === "blocked")) blockedSteps.add(step.id);
    const evidence = (step as unknown as { evidence?: { on?: string[]; include?: string[] } }).evidence;
    stepEvidence.push({ stepId: step.id, on: evidence?.on ?? defaultEvidence.on, include: evidence?.include ?? defaultEvidence.include });
    if (checkLocators(step, issues)) blockedSteps.add(step.id);
  }
  const required = definition.requiredInputs.filter((input) => input.required).map((input) => input.name);
  const optional = definition.requiredInputs.filter((input) => !input.required).map((input) => input.name);
  const declared = new Set(definition.requiredInputs.map((input) => input.name));
  for (const [name, stepIds] of inputRefs) if (!declared.has(name)) {
    for (const stepId of stepIds) {
      issue(issues, "UNDECLARED_REQUIRED_INPUT", "blocked", `input '${name}' is used but not declared`, stepId);
      blockedSteps.add(stepId);
    }
  }
  // successAssertions 此前完全不过静态校验：断言 kind、locator 与 url match 模式
  // 写错只能在执行末尾暴露。这里与步骤断言同规则检查。
  for (const [index, assertion] of definition.successAssertions.entries()) {
    const label = `successAssertions[${index}]`;
    const kind = typeof assertion.kind === "string" ? assertion.kind : "";
    if (!capabilities.assertions.includes(kind)) {
      issue(issues, "MISSING_CAPABILITY", "blocked", `${label}: driver does not provide assertion '${kind || "<missing>"}'`);
      continue;
    }
    requiredCapabilities.add(`assertion:${kind}`);
    if (kind === "url") {
      const match = assertion.match;
      if (match !== undefined && !VALID_URL_MATCH.has(String(match))) {
        issue(issues, "ILLEGAL_URL_MATCH", "blocked", `${label}: unsupported url match '${String(match)}'; supported: ${[...VALID_URL_MATCH].join(", ")}`);
      }
      if (match === undefined && /[?&#]|\*/u.test(String(assertion.expected ?? ""))) {
        issue(issues, "URL_ASSERTION_EXACT_RISK", "warning", `${label}: url 断言默认精确匹配，expected 含查询参数或通配符时建议显式声明 match: contains 或 glob`);
      }
    }
    const locator = assertion.target ?? assertion.locator;
    if (locator !== undefined && typeof locator === "object" && locator !== null && "kind" in locator) {
      try { normalizeLocator(locator as LocatorPolicyInput); }
      catch (error) { issue(issues, "ILLEGAL_LOCATOR", "blocked", `${label}: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  const navigation = navigationReview(definition, issues);
  const authPlan = checkAuth(definition, issues, capabilities, blockedSteps, requiredCapabilities);
  const status: DryRunStatus = issues.some((entry) => entry.severity === "blocked") ? "blocked" : issues.some((entry) => entry.severity === "warning") ? "warnings" : "ready";
  const secretNames = definition.requiredInputs.filter((input) => input.secret).map((input) => input.name);
  return {
    schemaVersion: "dry-run.v1", caseName: definition.name, status,
    summary: status === "ready" ? "Case 可执行，dry-run 未发现阻断项。" : status === "warnings" ? "Case 可执行，但存在需要关注的警告。" : "Case 暂不可执行，请先处理阻断项。",
    blockedSteps: [...blockedSteps], requiredCapabilities: [...requiredCapabilities],
    inputContract: { required, optional, secretNames }, outputContract: { names: [...outputNames], secretNames: [] },
    navigationReview: navigation, evidencePlan: { default: defaultEvidence, steps: stepEvidence },
    ...(authPlan === undefined ? {} : { authPlan }),
    issues,
  };
}

/**
 * 登录态复用配置静态校验：
 * - 声明 auth 必须存在至少一个 phase=auth 步骤，且全部位于业务步骤之前（跳步语义无歧义）；
 * - phase=auth 步骤不得产出 output（跳过会丢契约）；
 * - origins 必须覆盖 entry 与 landingUrl 的 origin（否则注入的态对目标页无效）；
 * - verify 断言按与步骤断言相同的规则校验。
 * 未声明 auth 时出现 phase=auth 步骤视为配置错误（阻断）。
 */
function checkAuth(definition: CaseDefinition, issues: DryRunIssue[], capabilities: CapabilitySet, blockedSteps: Set<string>, requiredCapabilities: Set<string>): DryRunResult["authPlan"] {
  const authSteps = definition.steps.filter((step) => step.phase === "auth");
  if (definition.auth === undefined) {
    for (const step of authSteps) {
      issue(issues, "AUTH_PHASE_WITHOUT_AUTH", "blocked", "step declares phase: auth but the case has no auth block", step.id);
      blockedSteps.add(step.id);
    }
    return undefined;
  }
  const auth = definition.auth;
  if (authSteps.length === 0) {
    issue(issues, "AUTH_NO_AUTH_STEPS", "blocked", "auth block is declared but no step has phase: auth");
  }
  const firstBusinessIndex = definition.steps.findIndex((step) => step.phase !== "auth");
  for (const step of authSteps) {
    const index = definition.steps.indexOf(step);
    if (firstBusinessIndex !== -1 && index > firstBusinessIndex) {
      issue(issues, "AUTH_PHASE_ORDER", "blocked", "phase: auth steps must all appear before business steps", step.id);
      blockedSteps.add(step.id);
    }
    if (step.output !== undefined) {
      issue(issues, "AUTH_STEP_HAS_OUTPUT", "blocked", "phase: auth steps cannot declare output (skipping would break the output contract)", step.id);
      blockedSteps.add(step.id);
    }
  }
  const coveredOrigins = new Set(auth.origins.map((origin) => { try { return new URL(origin).origin; } catch { return origin; } }));
  for (const [label, url] of [["entry.url", definition.entry.url], ...(auth.landingUrl === undefined ? [] : [["auth.landingUrl", auth.landingUrl]] as Array<[string, string]>)]) {
    try {
      const origin = new URL(url).origin;
      if (!coveredOrigins.has(origin)) {
        issue(issues, "AUTH_ORIGIN_NOT_COVERED", "blocked", `auth.origins does not cover the origin of ${label} (${origin}); the injected state would not apply`);
      }
    } catch {
      issue(issues, "INVALID_NAVIGATION_URL", "blocked", `invalid ${label}: ${url}`);
    }
  }
  const verify = auth.verify;
  const verifyKind = typeof verify.kind === "string" ? verify.kind : "";
  if (!capabilities.assertions.includes(verifyKind)) {
    issue(issues, "MISSING_CAPABILITY", "blocked", `auth.verify: driver does not provide assertion '${verifyKind || "<missing>"}'`);
  } else {
    requiredCapabilities.add(`assertion:${verifyKind}`);
  }
  const verifyLocator = verify.target ?? verify.locator;
  if (verifyLocator !== undefined && typeof verifyLocator === "object" && verifyLocator !== null && "kind" in verifyLocator) {
    try { normalizeLocator(verifyLocator as LocatorPolicyInput); }
    catch (error) { issue(issues, "ILLEGAL_LOCATOR", "blocked", `auth.verify: ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (verifyKind === "url" && verify.match !== undefined && !VALID_URL_MATCH.has(String(verify.match))) {
    issue(issues, "ILLEGAL_URL_MATCH", "blocked", `auth.verify: unsupported url match '${String(verify.match)}'; supported: ${[...VALID_URL_MATCH].join(", ")}`);
  }
  const resolved = resolveAuthDefaults(auth);
  return { profile: resolved.profile, mode: resolved.mode, ttlHours: resolved.ttlHours, origins: resolved.origins, authStepCount: authSteps.length };
}
