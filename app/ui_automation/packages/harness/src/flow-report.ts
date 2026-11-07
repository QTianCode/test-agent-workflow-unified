import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HarnessEvidence } from "./driver-port.js";
import { summarizeFrameEvidence, toEvidenceManifestEntry, type EvidenceArtifact } from "./evidence-policy.js";
import type { FlowRunStatus } from "./flow-run.js";
import type { CapabilitySet, PlatformKind } from "./platform-contract.js";
import type { CaseDefinition } from "./case-schema.js";
import type { RunArchive } from "./run-archive.js";
import type { HandoffBundle } from "./diagnostics.js";

export type ArtifactType = "report" | "screenshot" | "snapshot" | "trace" | "log" | "visual" | "frame-diagnostic";
export type ArtifactManifest = { files: Array<{ type: ArtifactType; path: string; description?: string }> };

/** 合并进单份 `<stepId>.json` 的证据类别：各自单独落盘都不到 1 KB。 */
const MERGED_DIAGNOSTIC_KINDS = new Set(["console", "network-summary", "frame-diagnostic"]);

/**
 * 证据按类别分目录存放,而不是全部平铺在 evidence/ 下。
 * 一次多步骤的运行会产生几十个文件,平铺后既难浏览也难按类清理。
 */
const EVIDENCE_FOLDER: Record<string, string> = {
  screenshot: "screenshots",
  snapshot: "snapshots",
};

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** 拼接产物路径并确认结果仍在 root 之内,拒绝 `..` 逃逸与绝对路径。 */
function safeJoin(root: string, artifactPath: string): string {
  const target = resolve(root, artifactPath);
  const child = relative(root, target);
  if (child === "" || child.startsWith("..") || isAbsolute(child) || extname(target) === "") throw new Error("INVALID_ARTIFACT_PATH");
  return target;
}

export function artifactPrefix(options: { caseName: string; scriptVersion: string; startedAt: string; stepId?: string; type: ArtifactType }): string {
  const safe = (value: string) => value.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "_").slice(0, 80);
  const time = options.startedAt.replace(/[:.]/g, "-").replace(/T/, "_").replace(/Z$/, "").slice(0, 19);
  return [options.caseName, options.scriptVersion, time, options.stepId, options.type].filter(Boolean).map((value) => safe(String(value))).join("_");
}

/** 单步的一次失败尝试记录。用于让 agent 看出重试发生过几次、每次错在哪。 */
export type FlowStepAttempt = {
  attempt: number;
  code: string;
  message: string;
  /** retried=按退避重试；flow-restarted=step 预算耗尽后重建会话；abandoned=放弃并冒泡 */
  outcome: "retried" | "flow-restarted" | "abandoned";
  reason: string;
};

/**
 * 步骤实际执行的动作。回答「这一步到底做了什么」——此前报告只有 title/status,
 * 无法判断某步是点了哪个元素、用的是哪种 locator。
 *
 * locator 只记 kind 与人读描述,不记原始 selector 之外的结构：报告要能被直接阅读,
 * 且 case.yaml 已经是 action 的权威来源。
 */
export type FlowStepAction = {
  /** 动作类型,如 click / type / navigate。 */
  kind: string;
  /** 目标定位方式,如 role / css / frame。缺省表示该动作无目标（如 navigate）。 */
  locatorKind?: string;
  /** 目标的人读描述,如 `role=button name=查询`。 */
  target?: string;
  /** 该动作声明的副作用等级,决定失败后是否可安全重试。 */
  sideEffect?: string;
};

/** 步骤执行后的运行时观察。用于复盘「当时命中的是哪个元素、页面停在哪」。 */
export type FlowStepObservation = {
  ref?: string;
  snapshotId?: string;
  url?: string;
};

/** 断言的期望值与实际值。失败时缺了它无法区分断言写错还是页面状态不对。 */
export type FlowStepAssertion = {
  kind: string;
  expected?: string;
  actual?: string;
  match?: string;
};

export type FlowStepReport = {
  id: string;
  title: string;
  annotation: string;
  status: "passed" | "failed" | "blocked";
  evidence: HarnessEvidence[];
  /** 实际执行的动作。仅 case 步骤有；成功断言复用本类型时缺省。 */
  action?: FlowStepAction;
  /** driver 观察到的运行时状态。 */
  observed?: FlowStepObservation;
  /** 断言步骤的期望/实际值。 */
  assertion?: FlowStepAssertion;
  output?: { name: string; value: string };
  /** 该步实际用到的输入（secret 已脱敏）。用于回答「填进去的到底是什么」。 */
  inputs?: Record<string, string>;
  error?: { code: string; message: string };
  frame?: { target?: unknown; errorCode?: string; diagnosticRef?: string; traceStepRef?: string };
  startedAt?: string;
  /** 动作执行耗时（含重试与视觉回退），不含步骤后的证据采集。 */
  durationMs?: number;
  /** 仅在发生过失败尝试时出现。 */
  attempts?: FlowStepAttempt[];
};

/** 失败定位摘要：让消费方无需遍历 steps 即可拿到失败点与证据入口。 */
export type FlowFailureSummary = {
  /** 1-based，便于与报告表格行号对齐。 */
  stepIndex: number;
  stepId: string;
  title: string;
  code: string;
  message: string;
  attemptCount: number;
  diagnosticRefs: string[];
  /** 失败归因。不同类别对应不同处理人,便于按类统计而不必解析错误文案。 */
  attribution?: FailureAttribution;
};

/**
 * 失败归因分类。按「该找谁修」划分,而非按错误码划分：
 * - locator：页面结构变了或定位写得太脆 → 改 case
 * - assertion：动作都成功了但结果不符预期 → 可能是真 bug,也可能是断言过严
 * - site：目标站点不可用或超时 → 等站点恢复
 * - harness：驱动或框架自身崩溃 → 修工具
 * - cancelled：外部中断,不计入质量统计
 */
export type FailureAttribution = "locator" | "assertion" | "site" | "harness" | "cancelled" | "unknown";

const ATTRIBUTION_BY_CODE: Record<string, FailureAttribution> = {
  NOT_FOUND: "locator",
  AMBIGUOUS_LOCATOR: "locator",
  LOCATOR_UNRESOLVED: "locator",
  STALE_REF: "locator",
  FRAME_NOT_FOUND: "locator",
  FRAME_CONTENT_UNAVAILABLE: "locator",
  NOT_ACTIONABLE: "locator",
  ASSERTION_FAILED: "assertion",
  NAVIGATION_FAILED: "site",
  TIMEOUT: "site",
  UNAUTHORIZED: "site",
  DRIVER_CRASH: "harness",
  INTERNAL_ERROR: "harness",
  UNSUPPORTED_CAPABILITY: "harness",
  SESSION_NOT_FOUND: "harness",
  SESSION_CLEANUP_FAILED: "harness",
  CANCELLED: "cancelled",
};

/** 把错误码归入 attribution 类别。未登记的码返回 unknown,不猜。 */
export function classifyFailure(code: string | undefined): FailureAttribution {
  if (code === undefined) return "unknown";
  return ATTRIBUTION_BY_CODE[code] ?? "unknown";
}

export const ATTRIBUTION_LABEL: Record<FailureAttribution, string> = {
  locator: "定位失效",
  assertion: "断言不符",
  site: "站点问题",
  harness: "工具缺陷",
  cancelled: "已取消",
  unknown: "未分类",
};

/** locator 的人读描述。报告要能直接阅读,不必让人解析 JSON。 */
export function describeLocator(target: unknown): { locatorKind?: string; target?: string } {
  if (typeof target !== "object" || target === null) return {};
  const value = target as Record<string, unknown>;
  const kind = typeof value.kind === "string" ? value.kind : undefined;
  if (kind === undefined) return {};
  const str = (name: string) => (value[name] === undefined ? undefined : String(value[name]));
  switch (kind) {
    case "role": {
      const name = str("name");
      return { locatorKind: kind, target: `role=${str("role") ?? "?"}${name === undefined ? "" : ` name=${name}`}` };
    }
    case "text": return { locatorKind: kind, target: `text=${str("text") ?? str("value") ?? "?"}` };
    case "label": return { locatorKind: kind, target: `label=${str("label") ?? str("value") ?? "?"}` };
    case "testId": return { locatorKind: kind, target: `testId=${str("id") ?? str("value") ?? "?"}` };
    case "css": return { locatorKind: kind, target: `css=${str("selector") ?? str("value") ?? "?"}` };
    case "xpath": return { locatorKind: kind, target: `xpath=${str("expr") ?? str("value") ?? "?"}` };
    case "menuItem": return { locatorKind: kind, target: `menuItem=${str("name") ?? str("value") ?? "?"}` };
    case "coord": return { locatorKind: kind, target: `coord=(${str("x") ?? "?"}, ${str("y") ?? "?"})` };
    case "frame": {
      const inner = describeLocator(value.locator);
      return { locatorKind: kind, target: `frame=${str("selector") ?? "?"} → ${inner.target ?? "?"}` };
    }
    default: return { locatorKind: kind };
  }
}

/**
 * 从已解析的 action 提取报告用摘要。传入的 action 必须是 resolveInputs 之后的版本,
 * 否则 target 里会留下 `{kind:"input"}` 占位而非实际值。
 */
export function summarizeAction(action: Record<string, unknown>, sideEffect?: string): FlowStepAction {
  const kind = typeof action.kind === "string" ? action.kind : "unknown";
  const located = describeLocator(action.target ?? action.locator);
  const navigate = kind === "navigate" && action.url !== undefined ? String(action.url) : undefined;
  return {
    kind,
    ...(located.locatorKind === undefined ? {} : { locatorKind: located.locatorKind }),
    ...(located.target === undefined ? (navigate === undefined ? {} : { target: navigate }) : { target: located.target }),
    ...(sideEffect === undefined || sideEffect === "none" ? {} : { sideEffect }),
  };
}

/** 执行使用的模型身份。缺省表示未记录,不阻塞执行。 */
export type ReportModels = {
  /** 调用方 Agent 模型,由 MCP / CLI 显式传入或从环境变量探测。 */
  agent?: string;
  /**
   * agent 模型身份的来源,供报告自证「为什么是这个名字」：
   * explicit=调用方显式传入;environment=从环境变量探测;缺省=未记录。
   */
  agentSource?: "explicit" | "environment";
  /** 来源为 environment 时的环境变量名(如 UI_AUTO_AGENT_AGENT_MODEL)。 */
  agentVariable?: string;
  /** 内置视觉模型。默认取自 config.vision.model,回退实际发生时以服务端返回值覆盖。 */
  vision?: string;
};

/**
 * 本次运行的登录态复用结论。只记录元数据（profile/mode/年龄）,
 * 任何 cookie/token 值都不得出现在报告里。
 */
export type FlowAuthReport = {
  profile: string;
  /** reused=命中有效登录态并跳过登录步骤;fallback=未命中或校验失败回退全量登录;fresh=强制全量登录。 */
  mode: "reused" | "fallback" | "fresh";
  /** fallback 的原因（mode 为 reused/fresh 时缺省）。 */
  reason?: "no-profile" | "expired" | "account-mismatch" | "origin-not-covered" | "verify-failed" | "store-unavailable";
  /** 复用命中时被跳过的登录步骤 id。这些步骤不在 steps 数组中。 */
  skippedStepIds?: string[];
  /** 本次运行是否捕获并写入了新登录态。 */
  captured?: boolean;
  /** 复用时登录态的年龄（小时,保留一位小数）。 */
  ageHours?: number;
};

export type FlowReport = {
  schemaVersion: "flow-report.v2";
  flowRunId: string;
  caseName: string;
  scriptVersion: string;
  status: Exclude<FlowRunStatus, "created" | "running">;
  platform: PlatformKind;
  driver: CaseDefinition["driver"];
  capabilities?: CapabilitySet;
  models?: ReportModels;
  artifacts: ArtifactManifest;
  visualRequest?: { stepId: string; targetDescription: string; evidence: HarnessEvidence[] };
  visualDecision?: { source: "provider" | "awaiting-host" | "host-agent" | "none"; kind: "execute" | "confirmation-required" | "agent-vision-required" | "resume-failed" | "blocked"; confidence?: number; reason?: string };
  error?: { code: string; message: string };
  failureSummary?: FlowFailureSummary;
  /** 会话重建次数（step 预算耗尽触发）。 */
  flowRestarts?: number;
  startedAt: string;
  finishedAt: string;
  /** 落盘固化的总耗时,避免每次渲染从时间戳现算。 */
  durationMs?: number;
  inputs: Record<string, string>;
  steps: FlowStepReport[];
  assertions: FlowStepReport[];
  outputs: Record<string, string>;
  handoff?: HandoffBundle;
  /** 登录态复用结论（仅声明 auth 的 case）。 */
  auth?: FlowAuthReport;
};

/** 从已完成的步骤列表推导失败摘要;无失败步骤时返回 undefined。 */
export function buildFailureSummary(steps: FlowStepReport[]): FlowFailureSummary | undefined {
  const index = steps.findIndex((step) => step.status !== "passed");
  if (index === -1) return undefined;
  const step = steps[index]!;
  const refs = new Set<string>();
  if (step.frame?.diagnosticRef !== undefined) refs.add(step.frame.diagnosticRef);
  for (const item of step.evidence) if (item.path !== undefined) refs.add(item.path);
  const code = step.error?.code ?? `STEP_${step.status.toUpperCase()}`;
  return {
    stepIndex: index + 1,
    stepId: step.id,
    title: step.title,
    code,
    message: step.error?.message ?? `step ended with status ${step.status}`,
    attemptCount: (step.attempts?.length ?? 0) + 1,
    diagnosticRefs: [...refs],
    attribution: classifyFailure(step.error?.code),
  };
}

export const STATUS_MARK: Record<FlowStepReport["status"], string> = { passed: "✅", failed: "❌", blocked: "⛔" };
export const STATUS_LABEL: Record<string, string> = { passed: "通过", failed: "失败", blocked: "阻塞", cancelled: "已取消", visual_required: "待视觉确认" };

/** 表格单元格内的 `|` 与换行会破坏 Markdown 表格结构。 */
export function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** 报告里的时间一律用本地时区,与请求目录名的 `<YYYYMMDD-HHmm>` 保持同一时钟。 */
export function formatClock(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso.replace("T", " ").replace(/\.\d+Z$/, "").replace(/Z$/, "");
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `${date} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

export function formatDuration(startedAt: string, finishedAt: string): string | undefined {
  const ms = Date.parse(finishedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return formatMillis(ms);
}

/** 模型身份行。agent 由调用方显式传入或环境变量探测,并标注来源以便审计;vision 来自配置或服务端实际返回值。 */
export function formatModels(models: ReportModels | undefined): string {
  const agent = models?.agent === undefined
    ? "未记录"
    : models.agentSource === "environment" && models.agentVariable !== undefined
      ? `${models.agent} (env ${models.agentVariable})`
      : models.agentSource === "explicit"
        ? `${models.agent} (显式)`
        : models.agent;
  const parts = [`agent: ${agent}`, `vision: ${models?.vision ?? "未记录"}`];
  return parts.join(" · ");
}

export function formatMillis(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const totalSeconds = Math.round(ms / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  return `${Math.floor(totalSeconds / 60)}m${String(totalSeconds % 60).padStart(2, "0")}s`;
}

/** 步骤表格里的动作单元格：`click role=button name=查询`。 */
export function formatAction(action: FlowStepAction): string {
  return action.target === undefined ? action.kind : `${action.kind} ${action.target}`;
}

/**
 * 登录态复用人读描述（单行，无 token 值）。Markdown 与 HTML 报告共用，
 * 保证措辞一致且只有一个地方能写登录态文案。
 */
export function formatAuthLine(auth: FlowAuthReport): string {
  const modeLabel = auth.mode === "reused" ? "复用登录态" : auth.mode === "fallback" ? "回退全量登录" : "强制全量登录";
  const parts = [
    `profile: ${auth.profile}`,
    modeLabel,
    ...(auth.reason === undefined ? [] : [`原因：${auth.reason}`]),
    ...(auth.ageHours === undefined ? [] : [`态龄 ${auth.ageHours}h`]),
    ...(auth.captured === true ? ["已刷新登录态"] : []),
  ];
  const skipped = auth.skippedStepIds === undefined || auth.skippedStepIds.length === 0
    ? ""
    : ` · 跳过登录步骤：${auth.skippedStepIds.join("、")}`;
  return parts.join(" · ") + skipped;
}

/** 失败步骤的定位与证据引用：人读报告时最先要看的内容,置于文首。 */
function renderFailureSection(report: FlowReport): string[] {
  const summary = report.failureSummary ?? buildFailureSummary(report.steps);
  if (summary === undefined) {
    return report.error === undefined
      ? []
      : ["## 失败原因", "", `\`${report.error.code}\` — ${report.error.message}`, ""];
  }
  const step = report.steps[summary.stepIndex - 1];
  const retried = summary.attemptCount > 1 ? `（共尝试 ${summary.attemptCount} 次）` : "";
  const attribution = summary.attribution ?? classifyFailure(summary.code);
  const lines = [
    "## 失败原因",
    "",
    `第 ${summary.stepIndex} 步「${summary.title}」：\`${summary.code}\` — ${summary.message}${retried}`,
    "",
    `归因：**${ATTRIBUTION_LABEL[attribution]}**`,
    "",
  ];
  const details: string[] = [];
  if (step?.action?.target !== undefined) details.push(`- 目标：\`${step.action.target}\`（${step.action.kind}）`);
  if (step?.observed?.url !== undefined) details.push(`- 失败时 URL：\`${step.observed.url}\``);
  if (step?.assertion !== undefined) {
    const { expected, actual } = step.assertion;
    if (expected !== undefined || actual !== undefined) {
      details.push(`- 断言：期望 \`${expected ?? "—"}\`，实际 \`${actual ?? "—"}\``);
    }
  }
  const frameTarget = step?.frame?.target;
  if (frameTarget !== undefined) details.push(`- frame 目标：\`${JSON.stringify(frameTarget)}\``);
  for (const ref of summary.diagnosticRefs) details.push(`- 证据：\`${ref}\``);
  if (details.length > 0) lines.push(...details, "");
  if (step?.attempts !== undefined && step.attempts.length > 0) {
    lines.push("尝试历史：", "");
    for (const item of step.attempts) {
      lines.push(`- 第 ${item.attempt} 次 \`${item.code}\` → ${item.outcome}（${item.reason}）`);
    }
    lines.push("");
  }
  return lines;
}

/** 单次 flow 的详细人读报告（Markdown）。请求级 detail 报告直接复用本渲染。 */
export function renderMarkdown(report: FlowReport): string {
  const passedCount = report.steps.filter((step) => step.status === "passed").length;
  const duration = report.durationMs === undefined ? formatDuration(report.startedAt, report.finishedAt) : formatMillis(report.durationMs);
  const mark = report.status === "passed" ? "✅" : report.status === "blocked" ? "⛔" : "❌";
  const restarts = report.flowRestarts ?? 0;
  const lines = [
    `# ${report.caseName} — ${mark} ${STATUS_LABEL[report.status] ?? report.status}`,
    "",
    `- 时间：${formatClock(report.startedAt)} → ${formatClock(report.finishedAt)}${duration === undefined ? "" : `（耗时 ${duration}）`}`,
    `- 模型：${formatModels(report.models)}`,
    `- 脚本：${report.scriptVersion} · ${report.driver.browser} · ${passedCount}/${report.steps.length} 步通过${restarts > 0 ? ` · 会话重建 ${restarts} 次` : ""}`,
    `- Flow: \`${report.flowRunId}\``,
    "",
  ];

  if (report.status !== "passed") lines.push(...renderFailureSection(report));

  if (report.auth !== undefined) {
    lines.push("## 登录态", "", formatAuthLine(report.auth), "");
  }

  if (report.visualDecision !== undefined) {
    const { source, kind, confidence, reason } = report.visualDecision;
    lines.push(
      "## 视觉回退",
      "",
      `- 决策：${kind}（来源 ${source}${confidence === undefined ? "" : `，置信度 ${confidence}`}）`,
      ...(reason === undefined ? [] : [`- 原因：${reason}`]),
      "",
    );
  }

  const anyTimed = report.steps.some((step) => step.durationMs !== undefined);
  const anyAction = report.steps.some((step) => step.action !== undefined);
  const header = ["#", "步骤", ...(anyAction ? ["动作"] : []), "结果", ...(anyTimed ? ["耗时"] : [])];
  lines.push(
    "## 步骤",
    "",
    `| ${header.join(" | ")} |`,
    `|${header.map(() => "---").join("|")}|`,
  );
  report.steps.forEach((step, index) => {
    const retry = step.attempts === undefined || step.attempts.length === 0 ? "" : ` ↻${step.attempts.length}`;
    const detail = step.status === "passed" ? "" : step.error === undefined ? "" : ` \`${step.error.code}\``;
    const cells = [`${index + 1}`, cell(step.title)];
    if (anyAction) cells.push(step.action === undefined ? "—" : cell(formatAction(step.action)));
    cells.push(`${STATUS_MARK[step.status]}${detail}${retry}`);
    if (anyTimed) cells.push(step.durationMs === undefined ? "—" : formatMillis(step.durationMs));
    lines.push(`| ${cells.join(" | ")} |`);
  });
  lines.push("");

  lines.push("## 断言", "");
  if (report.assertions.length === 0) {
    lines.push(report.status === "passed" ? "本 case 未声明成功断言。" : "未执行（流程提前中断）。", "");
  } else {
    const anyValues = report.assertions.some((item) => item.assertion?.expected !== undefined || item.assertion?.actual !== undefined);
    lines.push(
      anyValues ? "| 断言 | 期望 | 实际 | 结果 |" : "| 断言 | 结果 |",
      anyValues ? "|------|------|------|------|" : "|------|------|",
    );
    for (const assertion of report.assertions) {
      const detail = assertion.error === undefined ? "" : ` \`${assertion.error.code}\``;
      const cells = [cell(assertion.title)];
      if (anyValues) cells.push(cell(assertion.assertion?.expected ?? "—"), cell(assertion.assertion?.actual ?? "—"));
      cells.push(`${STATUS_MARK[assertion.status]}${detail}`);
      lines.push(`| ${cells.join(" | ")} |`);
    }
    lines.push("");
  }

  const outputs = Object.entries(report.outputs);
  if (outputs.length > 0) {
    lines.push("## 输出", "", ...outputs.map(([name, value]) => `- \`${name}\` = ${cell(value)}`), "");
  }

  const inputs = Object.entries(report.inputs);
  if (inputs.length > 0) {
    // report.inputs 已由 flow-executor 脱敏,此处直接使用,不得回读原始输入。
    lines.push("## 输入", "", inputs.map(([name, value]) => `\`${name}=${value}\``).join(" · "), "");
  }

  lines.push(
    "## 步骤说明",
    "",
    "<details><summary>展开 case 适配备注</summary>",
    "",
    ...report.steps.map((step, index) => `- **${index + 1} ${step.title}** — 记录内容：${step.annotation}`),
    "",
    "</details>",
    "",
  );
  return lines.join("\n");
}

export class FlowReportStore {
  readonly root: string;
  private readonly archives = new Map<string, RunArchive>();

  constructor(root: string, private readonly archive?: RunArchive) {
    this.root = resolve(root);
  }

  async write(report: FlowReport, options?: { overwrite?: boolean }): Promise<{ jsonPath: string; markdownPath: string }> {
    const directory = join(this.root, report.flowRunId);
    const jsonPath = join(directory, "report.json");
    const markdownPath = join(directory, "report.md");
    const archive = this.archives.get(report.flowRunId) ?? this.archive;
    if (archive === undefined) await mkdir(directory, { recursive: true });
    if (options?.overwrite !== true) {
      try {
        await readFile(jsonPath, "utf8");
        return { jsonPath, markdownPath };
      } catch (error) {
        if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
    if (archive === undefined) {
      await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
      await writeFile(markdownPath, renderMarkdown(report), "utf8");
    } else {
      // 归档模式下 attempt 的机读报告统一落 evidence/attempt-NNN/report.json
      // （scoped archive 自动加 evidence/attempt-NNN/ 前缀）,人读入口由请求级
      // report/summary + report/detail 承担,attempt 不再单独写 report.md。
      // 先修正 report 自身机读入口的登记路径再序列化,保证内存与磁盘一致。
      report.artifacts.files = report.artifacts.files.map((file) =>
        file.type === "report" && file.path === "report.json" ? { ...file, path: `${archive.scopePrefix}/report.json` } : file,
      );
      await archive.replaceArtifact("evidence", "report.json", JSON.stringify(report, null, 2) + "\n", { kind: "flow-report" });
    }
    return archive === undefined ? { jsonPath, markdownPath } : { jsonPath: join(archive.root, "report.json"), markdownPath: join(archive.root, "report.md") };
  }

  async read(flowRunId: string): Promise<FlowReport> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(flowRunId)) {
      throw new Error(`invalid flow run id '${flowRunId}'`);
    }
    const archive = this.archives.get(flowRunId) ?? this.archive;
    if (archive !== undefined) return JSON.parse(await readFile(join(archive.root, "report.json"), "utf8")) as FlowReport;
    return JSON.parse(await readFile(join(this.root, flowRunId, "report.json"), "utf8")) as FlowReport;
  }

  async persistVisualEvidence(flowRunId: string, stepId: string, evidence: HarnessEvidence[]): Promise<{ evidence: HarnessEvidence[]; files: ArtifactManifest["files"] }> {
    const archive = this.archives.get(flowRunId) ?? this.archive;
    const directory = join(this.root, flowRunId, "visual");
    if (archive === undefined) await mkdir(directory, { recursive: true });
    const safeStepId = stepId.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const files: ArtifactManifest["files"] = [];
    const persisted: HarnessEvidence[] = [];
    for (const item of evidence) {
      if (item.kind !== "screenshot" || item.content === undefined) {
        const { content: _content, ...metadata } = item;
        persisted.push(metadata);
        continue;
      }
      const extension = item.mimeType === "image/jpeg" ? "jpg" : "png";
      const localPath = `visual/${safeStepId}-screenshot.${extension}`;
      // 归档模式：证据落 evidence/attempt-NNN/visual/ 下,path 直接记「相对请求根」
      // 的完整路径（scopePrefix 即 evidence/attempt-NNN）,报告渲染时无需再拼目录。
      const artifactPath = archive === undefined ? localPath : `${archive.scopePrefix}/${localPath}`;
      if (archive === undefined) {
        const target = join(this.root, flowRunId, localPath);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, item.content);
      } else {
        await archive.replaceArtifact("evidence", localPath, item.content, { stepId, source: "visual", category: "screenshot", redacted: false });
      }
      persisted.push({ kind: "screenshot", path: artifactPath, resourceUri: `visual://${flowRunId}/${safeStepId}-screenshot.${extension}`, mimeType: item.mimeType ?? "image/png", ...(item.description === undefined ? {} : { description: item.description }) });
      files.push({ type: "visual", path: artifactPath, description: "visual fallback screenshot" });
    }
    return { evidence: persisted, files };
  }

  attachArchive(flowRunId: string, archive: RunArchive): void { this.archives.set(flowRunId, archive); }

  async persistHandoff(flowRunId: string, handoff: HandoffBundle): Promise<ArtifactManifest["files"][number]> {
    const content = `${JSON.stringify(handoff, null, 2)}\n`;
    const archive = this.archives.get(flowRunId) ?? this.archive;
    if (archive === undefined) {
      await mkdir(join(this.root, flowRunId, "handoff"), { recursive: true });
      await writeFile(join(this.root, flowRunId, "handoff/context.json"), content, "utf8");
      return { type: "log", path: "handoff/context.json", description: "runtime handoff bundle" };
    }
    // 归档模式下产物落在 evidence/ 分类内,path 记相对请求根的完整路径（含
    // evidence/attempt-NNN/ 前缀）,与磁盘一致,report.md / report.html 的链接
    // 才能直接点开。
    await archive.writeArtifact("evidence", "handoff/context.json", content, { source: "handoff", category: "handoff", redacted: true });
    return { type: "log", path: `${archive.scopePrefix}/handoff/context.json`, description: "runtime handoff bundle" };
  }

  async persistFrameEvidence(flowRunId: string, stepId: string, evidence: HarnessEvidence): Promise<{ evidence: HarnessEvidence[]; files: ArtifactManifest["files"] }> {
    if (evidence.kind !== "frame-diagnostic") return { evidence: [evidence], files: [] };
    const safeStepId = stepId.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const archive = this.archives.get(flowRunId) ?? this.archive;
    const artifactPath = archive === undefined ? `evidence/frame/${safeStepId}.json` : `${archive.scopePrefix}/frame/${safeStepId}.json`;
    const filePath = join(this.root, flowRunId, artifactPath);
    if (archive === undefined) await mkdir(join(this.root, flowRunId, "evidence", "frame"), { recursive: true });
    const diagnostic = evidence.diagnostic as Record<string, unknown> | undefined;
    const screenshotContent = diagnostic?.screenshotContent;
    const suggestedRef = typeof diagnostic?.screenshotRef === "string" ? diagnostic.screenshotRef : undefined;
    // driver 建议的文件名是 URL 编码的整条地址（frame-https%3A%2F%2F...png）,
    // 既难读又接近路径长度上限。落盘统一按 stepId 命名,原 URL 由
    // summarizeFrameEvidence 的 frameUrl 字段保留。
    const screenshotRef = suggestedRef === undefined ? undefined : (archive === undefined ? `evidence/screenshots/${safeStepId}-frame.png` : `${archive.scopePrefix}/screenshots/${safeStepId}-frame.png`);
    if (screenshotContent instanceof Uint8Array && screenshotRef !== undefined) {
      const screenshotPath = join(this.root, flowRunId, screenshotRef);
      if (archive === undefined) {
        await mkdir(join(this.root, flowRunId, "evidence", "screenshots"), { recursive: true });
        await writeFile(screenshotPath, screenshotContent);
      }
      else await archive.writeArtifact("evidence", screenshotRef.replace(/^evidence\//, ""), screenshotContent, { stepId, source: "frame-diagnostic", category: "screenshot", redacted: true });
    }
    const serializable = diagnostic === undefined ? {} : summarizeFrameEvidence(diagnostic);
    if (screenshotRef !== undefined) (serializable as Record<string, unknown>).screenshotRef = screenshotRef;
    if (archive === undefined) await writeFile(filePath, `${JSON.stringify(serializable, null, 2)}\n`, "utf8");
    else await archive.writeArtifact("evidence", `frame/${safeStepId}.json`, `${JSON.stringify(serializable, null, 2)}\n`, { stepId, source: "frame-diagnostic", category: "frame-diagnostic", redacted: true });
    const screenshotArtifact = screenshotRef === undefined ? [] : [{ type: "screenshot" as const, path: screenshotRef, description: "frame diagnostic screenshot" }];
    return {
      evidence: [{ ...evidence, path: artifactPath, diagnostic: undefined }],
      files: [{ type: "frame-diagnostic", path: artifactPath, description: "frame diagnostic" }, ...screenshotArtifact],
    };
  }

  async persistStepEvidence(flowRunId: string, stepId: string, source: string, evidence: HarnessEvidence[], options?: { redacted?: boolean }): Promise<{ evidence: HarnessEvidence[]; files: ArtifactManifest["files"] }> {
    const archive = this.archives.get(flowRunId) ?? this.archive;
    const base = join(this.root, flowRunId, "evidence");
    if (archive === undefined) await mkdir(base, { recursive: true });
    const safeStepId = stepId.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const persisted: HarnessEvidence[] = [];
    const files: ArtifactManifest["files"] = [];
    const manifestPath = join(base, "manifest.json");
    let manifest: { artifacts: Array<Record<string, unknown>> } = { artifacts: [] };
    try { manifest = JSON.parse(await readFile(manifestPath, "utf8")) as typeof manifest; } catch { /* first artifact */ }
    // console / network-summary / frame-diagnostic 单独落盘时每个都不到 1 KB,
    // 合并成一份 diagnostics.json,排查所需字段不减。
    const diagnostics: Record<string, unknown> = {};
    const diagnosticsLocal = `diagnostics/${safeStepId}.json`;
    const diagnosticsPath = archive === undefined ? `evidence/${diagnosticsLocal}` : `${archive.scopePrefix}/${diagnosticsLocal}`;
    for (const item of evidence) {
      const category = item.kind as EvidenceArtifact;
      if (!["snapshot", "screenshot", "console", "network-summary", "frame-diagnostic"].includes(category)) continue;
      if (MERGED_DIAGNOSTIC_KINDS.has(category)) {
        diagnostics[category] = item.diagnostic ?? (item.content === undefined ? { description: item.description } : Buffer.from(item.content).toString("utf8"));
        const persistedItem = { ...item, path: diagnosticsPath };
        delete persistedItem.content;
        if (options?.redacted === true) delete persistedItem.diagnostic;
        persisted.push(persistedItem);
        manifest.artifacts.push(toEvidenceManifestEntry({ stepId, source, category, redacted: options?.redacted ?? false }));
        continue;
      }
      const ext = category === "screenshot" ? "png" : "json";
      const localPath = `${EVIDENCE_FOLDER[category] ?? category}/${safeStepId}.${ext}`;
      // 归档模式：path 记相对请求根的完整路径（含 evidence/attempt-NNN/ 前缀）。
      const artifactPath = archive === undefined ? `evidence/${localPath}` : `${archive.scopePrefix}/${localPath}`;
      const body = item.content ?? `${JSON.stringify(item.diagnostic ?? { description: item.description }, null, 2)}\n`;
      if (archive !== undefined) {
        await archive.replaceArtifact("evidence", localPath, body, {
          stepId, source, category, redacted: options?.redacted ?? false,
        });
      } else {
        const target = join(this.root, flowRunId, artifactPath);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, body);
      }
      const persistedItem = { ...item, path: artifactPath };
      delete persistedItem.content;
      if (options?.redacted === true) delete persistedItem.diagnostic;
      persisted.push(persistedItem);
      files.push({ type: category === "screenshot" ? "screenshot" : category === "snapshot" ? "snapshot" : "log", path: artifactPath, ...(item.description === undefined ? {} : { description: item.description }) });
      manifest.artifacts.push(toEvidenceManifestEntry({ stepId, source, category, redacted: options?.redacted ?? false }));
    }
    if (Object.keys(diagnostics).length > 0) {
      const content = `${JSON.stringify(diagnostics, null, 2)}\n`;
      if (archive === undefined) {
        const target = join(this.root, flowRunId, diagnosticsPath);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
      } else {
        await archive.replaceArtifact("evidence", diagnosticsLocal, content, { stepId, source, category: "diagnostics", redacted: options?.redacted ?? false });
      }
      files.push({ type: "log", path: diagnosticsPath, description: `${Object.keys(diagnostics).join(" + ")} diagnostics` });
    }
    if (archive === undefined) await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    return { evidence: persisted, files };
  }

  async writeVisualJson(flowRunId: string, stepId: string, kind: "request" | "response" | "candidate" | "decision" | "raw-response" | "normalized-candidates" | "verification", value: unknown): Promise<ArtifactManifest["files"][number]> {
    const safeStepId = stepId.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const localPath = `visual/${safeStepId}-${kind}.json`;
    const archive = this.archives.get(flowRunId) ?? this.archive;
    const content = `${JSON.stringify(value, null, 2)}\n`;
    if (archive === undefined) {
      await mkdir(join(this.root, flowRunId, "visual"), { recursive: true });
      await writeFile(join(this.root, flowRunId, localPath), content, "utf8");
      return { type: "visual", path: localPath, description: `visual ${kind}` };
    }
    // 归档模式下落在 evidence/attempt-NNN/visual/ 下,path 记相对请求根的完整路径。
    await archive.replaceArtifact("evidence", localPath, content, { stepId, source: "visual", category: kind, redacted: true });
    return { type: "visual", path: `${archive.scopePrefix}/${localPath}`, description: `visual ${kind}` };
  }

  async readArtifact(flowRunId: string, artifactPath: string): Promise<Buffer> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(flowRunId)) throw new Error(`invalid flow run id '${flowRunId}'`);
    const archive = this.archives.get(flowRunId) ?? this.archive;
    if (archive !== undefined) {
      // 先按调用方给的相对路径在 attempt 目录内直读（旧报告中相对 attempt 根的格式）。
      const target = safeJoin(archive.root, artifactPath);
      try { return await readFile(target); } catch (error) {
        if (!isMissing(error)) throw error;
      }
      // 再回落到 manifest。调用方可能持有两种基准：
      // - 新结构：report.json 里的 path 已相对请求根（含 evidence/attempt-NNN/ 前缀）,可精确匹配;
      // - 旧结构：path 相对 attempt 根,需要拼上 scope 前缀再匹配。
      const manifestRoot = archive.manifestRoot;
      const manifest = JSON.parse(await readFile(join(manifestRoot, "manifest.json"), "utf8")) as { artifacts?: Array<{ path: string }> };
      const scope = relative(manifestRoot, archive.root).split(sep).filter(Boolean).join("/");
      const candidates = [artifactPath, scope === "" ? undefined : `${scope}/${artifactPath}`].filter((value): value is string => value !== undefined);
      const matched = manifest.artifacts?.find((item) => candidates.includes(item.path))
        ?? manifest.artifacts?.find((item) => candidates.some((candidate) => item.path.endsWith(`/${candidate}`)));
      if (matched === undefined) throw new Error("ARTIFACT_NOT_FOUND");
      return readFile(safeJoin(manifestRoot, matched.path));
    }
    return readFile(safeJoin(resolve(this.root, flowRunId), artifactPath));
  }
}
