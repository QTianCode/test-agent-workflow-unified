import {
  ATTRIBUTION_LABEL,
  STATUS_LABEL,
  STATUS_MARK,
  buildFailureSummary,
  cell,
  classifyFailure,
  formatAction,
  formatAuthLine,
  formatClock,
  formatDuration,
  formatMillis,
  formatModels,
  type FlowReport,
  type FlowStepReport,
} from "./flow-report.js";
import type { RequestSummary } from "./request-archive.js";
import { VERDICT_LABEL, type RunAnalysis } from "./run-analysis.js";

/** 一次 attempt 的完整报告 + 其在请求归档内的相对目录,用于拼证据链接。 */
export type RequestAttemptReport = {
  attempt: number;
  /** 相对请求根的目录,如 `evidence/attempt-001`。 */
  directory: string;
  report: FlowReport;
};

export type RequestReportInput = {
  summary: RequestSummary;
  attempts: RequestAttemptReport[];
  /** 结论摘要。由 RequestArchive 在收尾时算出,缺省时报告只呈现执行事实。 */
  analysis?: RunAnalysis;
};

const REQUEST_STATUS_MARK: Record<RequestSummary["status"], string> = {
  started: "⏳",
  passed: "✅",
  failed: "❌",
  cancelled: "⛔",
};

const REQUEST_STATUS_LABEL: Record<RequestSummary["status"], string> = {
  started: "执行中",
  passed: "通过",
  failed: "失败",
  cancelled: "已取消",
};

function statusLabel(status: RequestSummary["status"]): string {
  return REQUEST_STATUS_LABEL[status] ?? status;
}

function statusMark(status: RequestSummary["status"]): string {
  return REQUEST_STATUS_MARK[status] ?? "•";
}

/**
 * HTML 实体转义。报告正文虽已在 flow-executor 侧脱敏,但 case 标题、步骤名、
 * 错误信息都是用户可控文本,未转义的 `<` 会破坏文档结构。
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 决定人读报告以哪个 attempt 为主体：优先成功轮,否则最后一轮。 */
export function pickPrimaryAttempt(attempts: RequestAttemptReport[]): RequestAttemptReport | undefined {
  if (attempts.length === 0) return undefined;
  const ordered = [...attempts].sort((a, b) => a.attempt - b.attempt);
  return ordered.find((item) => item.report.status === "passed") ?? ordered.at(-1);
}

function totalDuration(input: RequestReportInput): string | undefined {
  if (input.summary.durationMs !== undefined) return formatMillis(input.summary.durationMs);
  if (input.summary.finishedAt === undefined) return undefined;
  return formatDuration(input.summary.startedAt, input.summary.finishedAt);
}

function attemptDuration(record: { durationMs?: number; startedAt?: string; finishedAt?: string }): string {
  if (record.durationMs !== undefined) return formatMillis(record.durationMs);
  if (record.startedAt === undefined || record.finishedAt === undefined) return "—";
  return formatDuration(record.startedAt, record.finishedAt) ?? "—";
}

function stepDetail(step: FlowStepReport): string {
  const retry = step.attempts === undefined || step.attempts.length === 0 ? "" : ` ↻${step.attempts.length}`;
  const code = step.status === "passed" || step.error === undefined ? "" : ` \`${step.error.code}\``;
  return `${STATUS_MARK[step.status]}${code}${retry}`;
}

export function renderRequestMarkdown(input: RequestReportInput): string {
  const { summary } = input;
  const primary = pickPrimaryAttempt(input.attempts);
  const report = primary?.report;
  const duration = totalDuration(input);
  const mark = statusMark(summary.status);
  const models = summary.models ?? report?.models;

  const finishedClock = summary.finishedAt === undefined ? "进行中" : formatClock(summary.finishedAt);
  const stepTotal = report?.steps.length ?? 0;
  const passedCount = report?.steps.filter((step) => step.status === "passed").length ?? 0;

  const lines = [
    `# ${summary.caseName} — ${mark} ${statusLabel(summary.status)}`,
    "",
    "| | |",
    "|---|---|",
    `| 执行时间 | ${formatClock(summary.startedAt)} → ${finishedClock} |`,
    `| 总耗时 | ${duration ?? "—"} |`,
    `| 模型 | ${cell(formatModels(models))} |`,
    `| 结果 | ${statusLabel(summary.status)}${stepTotal === 0 ? "" : `（${passedCount}/${stepTotal} 步通过）`} · 尝试 ${summary.attemptCount} 次 |`,
    ...(report === undefined ? [] : [`| 脚本 | ${cell(report.scriptVersion)} · ${cell(report.driver.browser ?? "未记录")} |`]),
    ...(report?.auth === undefined ? [] : [`| 登录态 | ${cell(formatAuthLine(report.auth))} |`]),
    `| 请求 | \`${summary.requestRunId}\` |`,
    ...(input.analysis === undefined ? [] : [
      `| 判定 | ${VERDICT_LABEL[input.analysis.comparison.verdict]}${input.analysis.attributionLabel === undefined ? "" : ` · 归因 ${input.analysis.attributionLabel}`} |`,
      ...(input.analysis.stability === undefined ? [] : [`| 稳定性 | 最近 ${input.analysis.stability.sampleSize} 次通过 ${input.analysis.stability.passed} 次 |`]),
    ]),
    "",
  ];

  if (primary !== undefined && primary.report.status !== "passed") {
    const report = primary.report;
    const failure = report.failureSummary ?? buildFailureSummary(report.steps);
    lines.push("## 失败原因", "");
    if (failure === undefined) {
      lines.push(
        report.error === undefined
          ? "流程未通过,但未记录具体失败步骤。"
          : `\`${report.error.code}\` — ${report.error.message}`,
        "",
      );
    } else {
      const retried = failure.attemptCount > 1 ? `（共尝试 ${failure.attemptCount} 次）` : "";
      const step = report.steps[failure.stepIndex - 1];
      lines.push(
        `第 ${failure.stepIndex}/${report.steps.length} 步「${failure.title}」：\`${failure.code}\` — ${failure.message}${retried}`,
        "",
      );
      if (failure.attribution !== undefined) lines.push(`归因：**${ATTRIBUTION_LABEL[failure.attribution]}**`, "");
      if (step?.action?.target !== undefined) lines.push(`- 目标：\`${step.action.target}\`（${step.action.kind}）`);
      if (step?.observed?.url !== undefined) lines.push(`- 失败时 URL：\`${step.observed.url}\``);
      if (step?.assertion?.expected !== undefined || step?.assertion?.actual !== undefined) {
        lines.push(`- 断言：期望 \`${step.assertion?.expected ?? "—"}\`，实际 \`${step.assertion?.actual ?? "—"}\``);
      }
      // 证据路径相对请求根（flow-report 已按 evidence/attempt-NNN/ 记录）,直接引用即可。
      for (const ref of failure.diagnosticRefs) lines.push(`- 证据：\`${ref}\``);
      lines.push("");
    }
  }

  if (report !== undefined && report.steps.length > 0) {
    const anyTimed = report.steps.some((step) => step.durationMs !== undefined);
    // summary 的步骤表是概览,不含动作列;动作/locator/重试明细见 report/detail。
    const header = ["#", "步骤", "结果", ...(anyTimed ? ["耗时"] : [])];
    lines.push(
      "## 步骤概览",
      "",
      `| ${header.join(" | ")} |`,
      `|${header.map(() => "---").join("|")}|`,
    );
    report.steps.forEach((step, index) => {
      const cells = [`${index + 1}`, cell(step.title)];
      cells.push(stepDetail(step));
      if (anyTimed) cells.push(step.durationMs === undefined ? "—" : formatMillis(step.durationMs));
      lines.push(`| ${cells.join(" | ")} |`);
    });
    lines.push("");
  }

  if (summary.attempts.length > 0) {
    lines.push(
      "## 尝试历史",
      "",
      "| 轮次 | 结果 | 耗时 | 失败步骤 | 明细 |",
      "|---|---|---|---|---|",
    );
    for (const record of summary.attempts) {
      const id = String(record.attempt).padStart(3, "0");
      const mark = record.status === "passed" ? "✅" : record.status === "cancelled" ? "⛔" : "❌";
      const failed = record.failedStepTitle ?? record.failedStepId ?? (record.status === "passed" ? "—" : record.errorCode ?? "—");
      lines.push(`| ${id} | ${mark} | ${attemptDuration(record)} | ${cell(failed)} | \`evidence/attempt-${id}/report.json\` |`);
    }
    lines.push("");
  }

  if (report !== undefined && report.assertions.length > 0) {
    // summary 只呈现断言结果,期望 vs 实际见 report/detail。
    lines.push("## 断言", "", "| 断言 | 结果 |", "|------|------|");
    for (const assertion of report.assertions) {
      const detail = assertion.error === undefined ? "" : ` \`${assertion.error.code}\``;
      lines.push(`| ${cell(assertion.title)} | ${STATUS_MARK[assertion.status]}${detail} |`);
    }
    lines.push("");
  }

  const outputs = Object.entries(report?.outputs ?? {});
  if (outputs.length > 0) {
    lines.push("## 输出", "", ...outputs.map(([name, value]) => `- \`${name}\` = ${cell(value)}`), "");
  }

  const inputs = Object.entries(report?.inputs ?? {});
  if (inputs.length > 0) {
    // report.inputs 已由 flow-executor 脱敏,不得回读原始输入。
    lines.push("## 输入", "", inputs.map(([name, value]) => `\`${name}=${value}\``).join(" · "), "");
  }

  return lines.join("\n") + "\n";
}

const HTML_STYLE = `:root{--fg:#1f2328;--muted:#414d59;--line:#d1d9e0;--bg:#fff;--ok:#1a7f37;--bad:#cf222e;--warn:#7d5000}
*{box-sizing:border-box}
body{margin:0;padding:2rem 1.25rem;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:60rem;margin:0 auto}
h1{font-size:1.6rem;margin:0 0 1.25rem;padding-bottom:.6rem;border-bottom:1px solid var(--line)}
h2{font-size:1.15rem;margin:2rem 0 .75rem}
table{border-collapse:collapse;width:100%;margin:0 0 1rem;font-size:.92rem}
th,td{border:1px solid var(--line);padding:.4rem .6rem;text-align:left;vertical-align:top}
th{background:#f6f8fa;font-weight:600}
td.num{width:3rem;color:var(--muted);text-align:right}
code{font:.88em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#000;background:#f6f8fa;padding:.12em .35em;border-radius:4px}
.meta td:first-child{width:8rem;color:#000;background:#eef1f4;font-weight:600}
.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}
.failure{border-left:3px solid var(--bad);background:#fff8f8;padding:.75rem 1rem;margin:0 0 1rem;border-radius:0 4px 4px 0}
.failure p{margin:0 0 .5rem}
ul.refs{margin:.25rem 0 0;padding-left:1.25rem;font-size:.9rem}
figure{margin:1rem 0}
figure img{max-width:100%;border:1px solid var(--line);border-radius:4px}
figcaption{color:var(--muted);font-size:.85rem;margin-top:.35rem}
footer{margin-top:2.5rem;padding-top:.75rem;border-top:1px solid var(--line);color:var(--muted);font-size:.85rem}`;

function statusClass(status: string): string {
  if (status === "passed") return "ok";
  if (status === "failed") return "bad";
  return "warn";
}

function htmlStepDetail(step: FlowStepReport): string {
  const retry = step.attempts === undefined || step.attempts.length === 0 ? "" : ` ↻${step.attempts.length}`;
  const code = step.status === "passed" || step.error === undefined ? "" : ` <code>${escapeHtml(step.error.code)}</code>`;
  return `<span class="${statusClass(step.status)}">${STATUS_MARK[step.status]} ${escapeHtml(STATUS_LABEL[step.status] ?? step.status)}</span>${code}${retry}`;
}

/** 单文件自包含 HTML：内联 CSS、无 JS、截图用相对路径引用而非 base64。 */
export function renderRequestHtml(input: RequestReportInput): string {
  const { summary } = input;
  const primary = pickPrimaryAttempt(input.attempts);
  const report = primary?.report;
  const models = summary.models ?? report?.models;
  const duration = totalDuration(input);
  const finishedClock = summary.finishedAt === undefined ? "进行中" : formatClock(summary.finishedAt);
  const stepTotal = report?.steps.length ?? 0;
  const passedCount = report?.steps.filter((step) => step.status === "passed").length ?? 0;
  const title = `${summary.caseName} — ${statusLabel(summary.status)}`;

  const parts: string[] = [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${HTML_STYLE}</style>`,
    "</head>",
    "<body>",
    "<main>",
    `<h1>${statusMark(summary.status)} ${escapeHtml(summary.caseName)} — <span class="${statusClass(summary.status)}">${escapeHtml(statusLabel(summary.status))}</span></h1>`,
    '<table class="meta"><tbody>',
    `<tr><td>执行时间</td><td>${escapeHtml(formatClock(summary.startedAt))} → ${escapeHtml(finishedClock)}</td></tr>`,
    `<tr><td>总耗时</td><td>${escapeHtml(duration ?? "—")}</td></tr>`,
    `<tr><td>模型</td><td>${escapeHtml(formatModels(models))}</td></tr>`,
    `<tr><td>结果</td><td>${escapeHtml(statusLabel(summary.status))}${stepTotal === 0 ? "" : escapeHtml(`（${passedCount}/${stepTotal} 步通过）`)} · 尝试 ${summary.attemptCount} 次</td></tr>`,
    ...(report === undefined ? [] : [`<tr><td>脚本</td><td>${escapeHtml(report.scriptVersion)} · ${escapeHtml(report.driver.browser ?? "未记录")}</td></tr>`]),
    ...(report?.auth === undefined ? [] : [`<tr><td>登录态</td><td>${escapeHtml(formatAuthLine(report.auth))}</td></tr>`]),
    `<tr><td>请求</td><td><code>${escapeHtml(summary.requestRunId)}</code></td></tr>`,
    ...(input.analysis === undefined ? [] : [
      `<tr><td>判定</td><td>${escapeHtml(VERDICT_LABEL[input.analysis.comparison.verdict])}${input.analysis.attributionLabel === undefined ? "" : ` · 归因 ${escapeHtml(input.analysis.attributionLabel)}`}</td></tr>`,
      ...(input.analysis.stability === undefined ? [] : [`<tr><td>稳定性</td><td>最近 ${input.analysis.stability.sampleSize} 次通过 ${input.analysis.stability.passed} 次</td></tr>`]),
    ]),
    "</tbody></table>",
  ];

  if (primary !== undefined && primary.report.status !== "passed") {
    const report = primary.report;
    const failure = report.failureSummary ?? buildFailureSummary(report.steps);
    parts.push("<h2>失败原因</h2>", '<div class="failure">');
    if (failure === undefined) {
      parts.push(
        report.error === undefined
          ? "<p>流程未通过,但未记录具体失败步骤。</p>"
          : `<p><code>${escapeHtml(report.error.code)}</code> — ${escapeHtml(report.error.message)}</p>`,
      );
    } else {
      const retried = failure.attemptCount > 1 ? `（共尝试 ${failure.attemptCount} 次）` : "";
      const step = report.steps[failure.stepIndex - 1];
      parts.push(
        `<p>第 ${failure.stepIndex}/${report.steps.length} 步「${escapeHtml(failure.title)}」：<code>${escapeHtml(failure.code)}</code> — ${escapeHtml(failure.message)}${escapeHtml(retried)}</p>`,
      );
      if (failure.attribution !== undefined) parts.push(`<p>归因：<strong>${escapeHtml(ATTRIBUTION_LABEL[failure.attribution])}</strong></p>`);
      const facts: string[] = [];
      if (step?.action?.target !== undefined) facts.push(`目标：<code>${escapeHtml(step.action.target)}</code>（${escapeHtml(step.action.kind)}）`);
      if (step?.observed?.url !== undefined) facts.push(`失败时 URL：<code>${escapeHtml(step.observed.url)}</code>`);
      if (step?.assertion?.expected !== undefined || step?.assertion?.actual !== undefined) {
        facts.push(`断言：期望 <code>${escapeHtml(step.assertion?.expected ?? "—")}</code>，实际 <code>${escapeHtml(step.assertion?.actual ?? "—")}</code>`);
      }
      if (facts.length > 0) parts.push('<ul class="refs">', ...facts.map((item) => `<li>${item}</li>`), "</ul>");
      if (failure.diagnosticRefs.length > 0) {
        parts.push(
          '<ul class="refs">',
          // 证据路径相对请求根（flow-report 已按 evidence/attempt-NNN/ 记录）,直接引用即可。
          ...failure.diagnosticRefs.map((ref) => {
            return `<li><a href="${escapeHtml(ref)}">${escapeHtml(ref)}</a></li>`;
          }),
          "</ul>",
        );
      }
    }
    parts.push("</div>");

    const shot = failure?.diagnosticRefs.find((ref) => /\.(?:png|jpe?g)$/i.test(ref));
    if (shot !== undefined) {
      parts.push(
        "<figure>",
        `<img src="${escapeHtml(shot)}" alt="${escapeHtml(`失败截图 ${shot}`)}" loading="lazy">`,
        `<figcaption>${escapeHtml(shot)}</figcaption>`,
        "</figure>",
      );
    }
  }

  if (report !== undefined && report.steps.length > 0) {
    const anyTimed = report.steps.some((step) => step.durationMs !== undefined);
    // summary 的步骤表是概览,不含动作列;动作/locator/重试明细见 report/detail。
    parts.push(
      "<h2>步骤概览</h2>",
      `<table><thead><tr><th>#</th><th>步骤</th><th>结果</th>${anyTimed ? "<th>耗时</th>" : ""}</tr></thead><tbody>`,
    );
    report.steps.forEach((step, index) => {
      const timing = anyTimed ? `<td>${escapeHtml(step.durationMs === undefined ? "—" : formatMillis(step.durationMs))}</td>` : "";
      parts.push(`<tr><td class="num">${index + 1}</td><td>${escapeHtml(step.title)}</td><td>${htmlStepDetail(step)}</td>${timing}</tr>`);
    });
    parts.push("</tbody></table>");
  }

  if (summary.attempts.length > 0) {
    parts.push(
      "<h2>尝试历史</h2>",
      "<table><thead><tr><th>轮次</th><th>结果</th><th>耗时</th><th>失败步骤</th><th>明细</th></tr></thead><tbody>",
    );
    for (const record of summary.attempts) {
      const id = String(record.attempt).padStart(3, "0");
      const failed = record.failedStepTitle ?? record.failedStepId ?? (record.status === "passed" ? "—" : record.errorCode ?? "—");
      const href = `evidence/attempt-${id}/report.json`;
      parts.push(
        `<tr><td>${id}</td>`,
        `<td><span class="${statusClass(record.status)}">${escapeHtml(STATUS_LABEL[record.status] ?? record.status)}</span></td>`,
        `<td>${escapeHtml(attemptDuration(record))}</td>`,
        `<td>${escapeHtml(failed)}</td>`,
        `<td><a href="${escapeHtml(href)}">report.json</a></td></tr>`,
      );
    }
    parts.push("</tbody></table>");
  }

  if (report !== undefined && report.assertions.length > 0) {
    // summary 只呈现断言结果,期望 vs 实际见 report/detail。
    parts.push("<h2>断言</h2>", "<table><thead><tr><th>断言</th><th>结果</th></tr></thead><tbody>");
    for (const assertion of report.assertions) {
      const detail = assertion.error === undefined ? "" : ` <code>${escapeHtml(assertion.error.code)}</code>`;
      parts.push(`<tr><td>${escapeHtml(assertion.title)}</td><td>${htmlStepDetail(assertion)}${detail}</td></tr>`);
    }
    parts.push("</tbody></table>");
  }

  const outputs = Object.entries(report?.outputs ?? {});
  if (outputs.length > 0) {
    parts.push("<h2>输出</h2>", "<table><thead><tr><th>名称</th><th>值</th></tr></thead><tbody>");
    for (const [name, value] of outputs) parts.push(`<tr><td><code>${escapeHtml(name)}</code></td><td>${escapeHtml(value)}</td></tr>`);
    parts.push("</tbody></table>");
  }

  const inputs = Object.entries(report?.inputs ?? {});
  if (inputs.length > 0) {
    parts.push("<h2>输入</h2>", "<table><thead><tr><th>名称</th><th>值</th></tr></thead><tbody>");
    for (const [name, value] of inputs) parts.push(`<tr><td><code>${escapeHtml(name)}</code></td><td>${escapeHtml(value)}</td></tr>`);
    parts.push("</tbody></table>");
  }

  parts.push(
    `<footer>ui-auto-agent · <code>${escapeHtml(summary.schemaVersion)}</code> · 机读入口 <code>summary.json</code></footer>`,
    "</main>",
    "</body>",
    "</html>",
  );
  return parts.filter((part) => part !== "").join("\n") + "\n";
}

const FLOW_STATUS_MARK: Record<string, string> = {
  passed: "✅",
  failed: "❌",
  blocked: "⛔",
  cancelled: "⛔",
  visual_required: "👁",
};

function flowStatusMark(status: string): string {
  return FLOW_STATUS_MARK[status] ?? "•";
}

/**
 * detail 报告（HTML）。以主 attempt 的 flow report 为渲染源,内容对齐
 * flow-report.ts 的 renderMarkdown：每步动作/locator/耗时/↻N、断言期望 vs 实际、
 * 步骤 annotation、失败步骤的完整尝试明细。与 summary.html 同风格、同 CSS。
 */
export function renderDetailHtml(report: FlowReport): string {
  const passedCount = report.steps.filter((step) => step.status === "passed").length;
  const duration = report.durationMs === undefined ? formatDuration(report.startedAt, report.finishedAt) : formatMillis(report.durationMs);
  const restarts = report.flowRestarts ?? 0;
  const title = `${report.caseName} — ${STATUS_LABEL[report.status] ?? report.status}`;

  const parts: string[] = [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${HTML_STYLE}</style>`,
    "</head>",
    "<body>",
    "<main>",
    `<h1>${flowStatusMark(report.status)} ${escapeHtml(report.caseName)} — <span class="${statusClass(report.status)}">${escapeHtml(STATUS_LABEL[report.status] ?? report.status)}</span></h1>`,
    '<table class="meta"><tbody>',
    `<tr><td>时间</td><td>${escapeHtml(formatClock(report.startedAt))} → ${escapeHtml(formatClock(report.finishedAt))}${duration === undefined ? "" : `（耗时 ${escapeHtml(duration)}）`}</td></tr>`,
    `<tr><td>模型</td><td>${escapeHtml(formatModels(report.models))}</td></tr>`,
    `<tr><td>脚本</td><td>${escapeHtml(report.scriptVersion)} · ${escapeHtml(report.driver.browser ?? "未记录")} · ${passedCount}/${report.steps.length} 步通过${restarts > 0 ? ` · 会话重建 ${restarts} 次` : ""}</td></tr>`,
    ...(report.auth === undefined ? [] : [`<tr><td>登录态</td><td>${escapeHtml(formatAuthLine(report.auth))}</td></tr>`]),
    `<tr><td>Flow</td><td><code>${escapeHtml(report.flowRunId)}</code></td></tr>`,
    "</tbody></table>",
  ];

  if (report.status !== "passed") {
    const summary = report.failureSummary ?? buildFailureSummary(report.steps);
    parts.push("<h2>失败原因</h2>", '<div class="failure">');
    if (summary === undefined) {
      parts.push(
        report.error === undefined
          ? "<p>流程未通过,但未记录具体失败步骤。</p>"
          : `<p><code>${escapeHtml(report.error.code)}</code> — ${escapeHtml(report.error.message)}</p>`,
      );
    } else {
      const retried = summary.attemptCount > 1 ? `（共尝试 ${summary.attemptCount} 次）` : "";
      const step = report.steps[summary.stepIndex - 1];
      parts.push(
        `<p>第 ${summary.stepIndex}/${report.steps.length} 步「${escapeHtml(summary.title)}」：<code>${escapeHtml(summary.code)}</code> — ${escapeHtml(summary.message)}${escapeHtml(retried)}</p>`,
      );
      const attribution = summary.attribution ?? classifyFailure(summary.code);
      parts.push(`<p>归因：<strong>${escapeHtml(ATTRIBUTION_LABEL[attribution])}</strong></p>`);
      const facts: string[] = [];
      if (step?.action?.target !== undefined) facts.push(`目标：<code>${escapeHtml(step.action.target)}</code>（${escapeHtml(step.action.kind)}）`);
      if (step?.observed?.url !== undefined) facts.push(`失败时 URL：<code>${escapeHtml(step.observed.url)}</code>`);
      if (step?.assertion?.expected !== undefined || step?.assertion?.actual !== undefined) {
        facts.push(`断言：期望 <code>${escapeHtml(step.assertion?.expected ?? "—")}</code>，实际 <code>${escapeHtml(step.assertion?.actual ?? "—")}</code>`);
      }
      if (step?.frame?.target !== undefined) facts.push(`frame 目标：<code>${escapeHtml(JSON.stringify(step.frame.target))}</code>`);
      if (facts.length > 0) parts.push('<ul class="refs">', ...facts.map((item) => `<li>${item}</li>`), "</ul>");
      for (const ref of summary.diagnosticRefs) parts.push(`<p>证据：<a href="${escapeHtml(ref)}">${escapeHtml(ref)}</a></p>`);
      if (step?.attempts !== undefined && step.attempts.length > 0) {
        parts.push("<p><strong>尝试历史</strong></p>", '<ul class="refs">');
        for (const item of step.attempts) parts.push(`<li>第 ${item.attempt} 次 <code>${escapeHtml(item.code)}</code> → ${escapeHtml(item.outcome)}（${escapeHtml(item.reason)}）</li>`);
        parts.push("</ul>");
      }
    }
    parts.push("</div>");
  }

  if (report.visualDecision !== undefined) {
    const { source, kind, confidence, reason } = report.visualDecision;
    parts.push(
      "<h2>视觉回退</h2>",
      `<p>决策：${escapeHtml(kind)}（来源 ${escapeHtml(source)}${confidence === undefined ? "" : `，置信度 ${confidence}`}）${reason === undefined ? "" : ` — ${escapeHtml(reason)}`}</p>`,
    );
  }

  if (report.steps.length > 0) {
    const anyTimed = report.steps.some((step) => step.durationMs !== undefined);
    const anyAction = report.steps.some((step) => step.action !== undefined);
    parts.push(
      "<h2>步骤</h2>",
      `<table><thead><tr><th>#</th><th>步骤</th>${anyAction ? "<th>动作</th>" : ""}<th>结果</th>${anyTimed ? "<th>耗时</th>" : ""}</tr></thead><tbody>`,
    );
    report.steps.forEach((step, index) => {
      const action = anyAction ? `<td>${step.action === undefined ? "—" : `<code>${escapeHtml(formatAction(step.action))}</code>`}</td>` : "";
      const timing = anyTimed ? `<td>${escapeHtml(step.durationMs === undefined ? "—" : formatMillis(step.durationMs))}</td>` : "";
      parts.push(`<tr><td class="num">${index + 1}</td><td>${escapeHtml(step.title)}</td>${action}<td>${htmlStepDetail(step)}</td>${timing}</tr>`);
    });
    parts.push("</tbody></table>");
  }

  if (report.assertions.length > 0) {
    const anyValues = report.assertions.some((item) => item.assertion?.expected !== undefined || item.assertion?.actual !== undefined);
    parts.push("<h2>断言</h2>", `<table><thead><tr><th>断言</th>${anyValues ? "<th>期望</th><th>实际</th>" : ""}<th>结果</th></tr></thead><tbody>`);
    for (const assertion of report.assertions) {
      const detail = assertion.error === undefined ? "" : ` <code>${escapeHtml(assertion.error.code)}</code>`;
      const values = anyValues
        ? `<td><code>${escapeHtml(assertion.assertion?.expected ?? "—")}</code></td><td><code>${escapeHtml(assertion.assertion?.actual ?? "—")}</code></td>`
        : "";
      parts.push(`<tr><td>${escapeHtml(assertion.title)}</td>${values}<td>${htmlStepDetail(assertion)}${detail}</td></tr>`);
    }
    parts.push("</tbody></table>");
  }

  const outputs = Object.entries(report.outputs);
  if (outputs.length > 0) {
    parts.push("<h2>输出</h2>", "<table><thead><tr><th>名称</th><th>值</th></tr></thead><tbody>");
    for (const [name, value] of outputs) parts.push(`<tr><td><code>${escapeHtml(name)}</code></td><td>${escapeHtml(value)}</td></tr>`);
    parts.push("</tbody></table>");
  }

  const inputs = Object.entries(report.inputs);
  if (inputs.length > 0) {
    parts.push("<h2>输入</h2>", "<table><thead><tr><th>名称</th><th>值</th></tr></thead><tbody>");
    for (const [name, value] of inputs) parts.push(`<tr><td><code>${escapeHtml(name)}</code></td><td>${escapeHtml(value)}</td></tr>`);
    parts.push("</tbody></table>");
  }

  if (report.steps.length > 0) {
    parts.push("<h2>步骤说明</h2>", "<details><summary>展开 case 适配备注</summary>", "<ul>");
    for (const [index, step] of report.steps.entries()) {
      parts.push(`<li><strong>${index + 1} ${escapeHtml(step.title)}</strong> — 记录内容：${escapeHtml(step.annotation)}</li>`);
    }
    parts.push("</ul>", "</details>");
  }

  parts.push(
    "<footer>ui-auto-agent · 详细汇报 · 机读入口 <code>evidence/attempt-NNN/report.json</code></footer>",
    "</main>",
    "</body>",
    "</html>",
  );
  return parts.filter((part) => part !== "").join("\n") + "\n";
}
