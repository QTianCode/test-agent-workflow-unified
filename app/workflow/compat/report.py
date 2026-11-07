"""需求目录总报告 `DELIVERY.md`：一个目录一份报告，**一个渲染器**。

为什么坚持单一渲染器：`DELIVERY.md` 曾经有两个生产者（Demo 生成器、以及后来的
`workflow report`），只要字段有一处不同，`workflow report demo` 就会把 checked-in 的
演示报告改坏——同一份产物两种内容。同类问题在 `compile-report.yaml` 上已经发生过一次，
所以这里从一开始就只留一个渲染入口：`workflow demo` 与 `workflow report` 都走 :func:`render_report`。

报告必须是**可复现**的：不写时间戳、不写机器路径、遍历顺序固定。
机器相关信息（绝对路径、运行时刻）属于 manifest 的 ``run`` 段与 CLI 人读输出。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable

import yaml

from . import attribution as attribution_module
from . import orchestrator as orchestrator_module
from . import risk as risk_module
from .manifest_store import ManifestStore, atomic_write_text
from .stages import BY_NAME, KIND_LABELS

REPORT_FILENAME = "DELIVERY.md"

# 归因到"该找谁修"的对应关系，让人不必先读设计文档才知道要改哪里
_FIX_OWNER: dict[str, str] = {
    "assertion": "可能是真 bug，也可能是断言过严 → 先复现再定",
    "site": "目标站点/环境 → 等恢复，不是产品缺陷",
    "locator": "case 的定位写法 → 改自动化用例",
    "harness": "驱动或工具链 → 修工具",
    "cancelled": "外部中断 → 不计入质量统计",
    "unknown": "证据不足 → 先补证据再定论",
}

# 产物分类（与 requirements/README.md 的目录约定一致），顺序即展示顺序
CATEGORY_ORDER: tuple[str, ...] = (
    "source",
    "requirement",
    "testcases",
    "impact",
    "review",
    "automation",
    "coverage",
)

CATEGORY_TITLES: dict[str, str] = {
    "source": "原始输入",
    "requirement": "需求与页面元素",
    "testcases": "测试用例",
    "impact": "代码变更影响",
    "review": "用例评审",
    "automation": "自动化 case",
    "coverage": "覆盖矩阵",
}

# 与"整体状态"并列展示的三行结论，避免用户看到 exitCode=0 + partial 却不知成败
CONCLUSION_FIELDS: tuple[tuple[str, str], ...] = (
    ("localStages", "本地离线阶段"),
    ("uiExecution", "真实 UI 执行"),
    ("coverageWriteback", "COV 回写"),
    ("overall", "整体状态"),
)

CONCLUSION_LABELS: dict[str, str] = {
    "completed": "完成",
    "incomplete": "未完成",
    "not_started": "未开始",
    "partial": "完成（外部阶段有意跳过）",
    "passed": "通过",
    "failed": "失败",
    "blocked": "阻断",
    "awaiting_review": "等待人工审核",
    "executed": "已执行",
    "not-executed": "未执行",
}


def classify_files(file_names: Iterable[str]) -> dict[str, list[str]]:
    """按目录约定把产物归类；顺序固定，保证报告可复现。"""
    grouped: dict[str, list[str]] = {category: [] for category in CATEGORY_ORDER}
    for name in sorted(file_names):
        for category in CATEGORY_ORDER:
            prefix = f"{category}/"
            if name.startswith(prefix) and name != prefix:
                grouped[category].append(name)
                break
    return grouped


# 执行结果里原样保留的字段（不含时间戳，保证报告可复现）
_COVERAGE_FIELDS: tuple[str, ...] = (
    "testcaseId",
    "caseName",
    "runId",
    "status",
    "attribution",
    "failedStep",
    "error",
    "retry",
    "evidence",
    "environment",
    "frame",
)


def normalize_coverage(payload: Any) -> list[dict[str, Any]]:
    """从覆盖矩阵资产里抽出执行结果。

    归因、失败步骤、重试、证据必须**原样带过来**——报告最需要回答的
    "该找谁修、断在哪一步"就藏在这些字段里，丢掉它们等于把 COV 降级成一张状态表。
    """
    if not isinstance(payload, dict):
        return []
    results = []
    for item in payload.get("results") or []:
        if not isinstance(item, dict):
            continue
        results.append({key: item[key] for key in _COVERAGE_FIELDS if item.get(key) is not None})
    return sorted(results, key=lambda row: str(row.get("testcaseId") or ""))


def read_coverage(req_dir: Path | str) -> list[dict[str, Any]]:
    """读取 `coverage/*.yaml` 的执行结果；解析失败时忽略而不是让报告整体失败。"""
    req_dir = Path(req_dir)
    results: list[dict[str, Any]] = []
    for path in sorted((req_dir / "coverage").glob("*.yaml")):
        try:
            payload = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError):
            continue
        results.extend(normalize_coverage(payload))
    return sorted(results, key=lambda row: str(row.get("testcaseId") or ""))


def collect_file_names(req_dir: Path | str) -> list[str]:
    """收集需求目录内的产物文件名（相对 POSIX 路径）。"""
    req_dir = Path(req_dir)
    names: list[str] = []
    for category in CATEGORY_ORDER:
        directory = req_dir / category
        if not directory.is_dir():
            continue
        for path in sorted(directory.rglob("*")):
            if path.is_file():
                names.append(path.relative_to(req_dir).as_posix())
    return names


def conclusion_for(manifest: dict[str, Any], stages: dict[str, Any], run_status: str) -> dict[str, str]:
    """把握住"partial 到底算不算成功"讲清楚——这是用户最容易误读的地方。

    报告与 CLI 共用这一份映射，避免"报告说未执行、CLI 说通过"这种口径分裂。
    """
    ui_status = (stages.get("ui_automation") or {}).get("status")
    cov_status = (stages.get("coverage") or {}).get("status")

    if run_status in ("completed", "partial"):
        local = "completed"
    elif run_status == "not_started":
        local = "not_started"
    else:
        local = "incomplete"

    return {
        "localStages": local,
        "uiExecution": "executed" if ui_status == "passed" else "not-executed",
        "coverageWriteback": "executed" if cov_status == "passed" else "not-executed",
        "overall": run_status,
    }


def _portable_action(action: dict[str, Any], req_dir_label: str) -> dict[str, Any]:
    """把 nextAction 里的需求目录替换成 ``.``，让报告可移植、可 diff。

    否则同一条建议在生成器（``workflow run .``）与 ``workflow report``
    （``workflow run D:\\...\\REQ-900``）下会写出两种文本——报告立刻变成机器相关，
    同一份产物也就有了两个版本。
    """
    command = str(action.get("command") or "")
    if command and req_dir_label and req_dir_label != ".":
        command = command.replace(req_dir_label.replace("\\", "/"), ".")
        command = command.replace(req_dir_label, ".")
    return {**action, "command": command}


def _pct(value: Any) -> str:
    return f"{float(value):.1%}" if isinstance(value, (int, float)) else "—"


def build_report(
    *,
    manifest: dict[str, Any],
    file_names: Iterable[str],
    status_payload: dict[str, Any],
    coverage: list[dict[str, Any]] | None = None,
    risk_payload: dict[str, Any] | None = None,
    req_dir_label: str = ".",
) -> dict[str, Any]:
    """组装报告数据（纯函数，不碰磁盘）。"""
    run = status_payload.get("run") or {}
    stages = status_payload.get("stages") or {}
    run_status = str(run.get("status") or "not_started")
    demo = manifest.get("demo") if isinstance(manifest.get("demo"), dict) else None

    return {
        "command": "report",
        "reqDir": req_dir_label.replace("\\", "/"),
        "title": str(manifest.get("title") or req_dir_label),
        "reqId": manifest.get("reqId"),
        "isDemo": bool(demo),
        "simulated": bool(demo),
        "run": run,
        "stages": stages,
        # 运行归档由 RunStore 维护；总报告只做索引，避免复制事件日志或改变事实。
        "runs": manifest.get("runs") if isinstance(manifest.get("runs"), dict) else {},
        "approvals": status_payload.get("approvals") or [],
        "failures": status_payload.get("failures") or [],
        "needsReapproval": status_payload.get("needsReapproval") or {},
        "nextAction": _portable_action(status_payload.get("nextAction") or {}, req_dir_label),
        "conclusion": conclusion_for(manifest, stages, run_status),
        "artifacts": classify_files(file_names),
        "coverage": list(coverage or []),
        "risk": risk_payload or {},
        "markdownPath": REPORT_FILENAME,
    }


# ── 渲染 ──────────────────────────────────────────────────────────────────────


def _stage_note(name: str, state: dict[str, Any]) -> str:
    if state.get("skipReason"):
        return f"跳过原因 `{state['skipReason']}`：{state.get('note') or ''}".strip()
    error = state.get("error") or {}
    if error:
        return f"`{error.get('code')}` {error.get('message') or ''}".strip()
    if state.get("reused"):
        return "本轮复用，未重新执行"
    return ""


def render_report(payload: dict[str, Any]) -> str:
    """把报告数据渲染成 Markdown。"""
    lines: list[str] = []
    title = payload.get("title") or payload.get("reqDir") or "需求"
    suffix = "（离线 Demo）" if payload.get("isDemo") else ""
    lines.append(f"# {title} — 交付总览{suffix}")
    lines.append("")
    if payload.get("simulated"):
        lines.append("> 由 `python -m workflow demo --offline` 生成。**不联网、不启动浏览器、不需要 API Key。**")
        lines.append("> 其中的执行结果是**模拟**的，不代表真实站点的行为。")
        lines.append("")

    # 1. 结论速览
    lines.append("## 1. 结论速览")
    lines.append("")
    conclusion = payload.get("conclusion") or {}
    for key, label in CONCLUSION_FIELDS:
        value = conclusion.get(key)
        lines.append(f"- {label}：`{value}`（{CONCLUSION_LABELS.get(str(value), '未知')}）")
    lines.append("")
    lines.append("> `partial` 不是失败，也不代表真实 UI 验证成功：它表示**本地离线阶段已完成，外部阶段有意跳过**。")
    if payload.get("simulated") and conclusion.get("overall") == "not_started":
        lines.append(">")
        lines.append("> 本目录是离线 Demo：产物已生成，但**尚未运行编排**（运行状态为未开始）。")
        lines.append("> 下文「执行结果」来自模拟，不代表真实执行。")
    lines.append("")

    # 2. 运行概况
    run = payload.get("run") or {}
    lines.append("## 2. 运行概况")
    lines.append("")
    lines.append(f"- 需求 ID：`{payload.get('reqId') or '—'}`")
    lines.append(f"- 运行状态：`{run.get('status')}`")
    lines.append(f"- 当前阶段：`{run.get('currentStage') or '—'}`")
    lines.append(f"- runId：`{run.get('runId') or '—'}`")
    lines.append("")

    # 3. 阶段状态
    stages = payload.get("stages") or {}
    lines.append("## 3. 阶段状态")
    lines.append("")
    if not stages:
        lines.append("尚无阶段记录（该需求还没跑过 `workflow run`）。")
        lines.append("")
    else:
        lines.append("| 阶段 | 类型 | 状态 | 执行次数 | 复用次数 | 说明 |")
        lines.append("|---|---|---|---|---|---|")
        for name in BY_NAME:
            state = stages.get(name)
            if not isinstance(state, dict):
                continue
            stage = BY_NAME[name]
            lines.append(
                f"| {stage.title}（`{name}`） | {KIND_LABELS.get(stage.kind, stage.kind)} "
                f"| `{state.get('status')}` | {state.get('attempts', 0)} "
                f"| {state.get('reuseCount', 0)} | {_stage_note(name, state)} |"
            )
        lines.append("")
        lines.append(
            "> 执行次数只统计**真正推进过**该阶段（执行或观测）的次数；复用次数单独计——"
            "两者混在一起会让成本基线与审计记录同时失真。"
        )
        lines.append("")

    # 4. 审核记录
    approvals = payload.get("approvals") or []
    lines.append("## 4. 审核记录")
    lines.append("")
    if not approvals:
        lines.append("暂无审核记录。")
    else:
        lines.append("| 阶段 | 结论 | 审核人 | 时间 | 绑定产物指纹 | 说明 |")
        lines.append("|---|---|---|---|---|---|")
        for record in approvals:
            digest = record.get("outputHash")
            short = f"`{str(digest)[:19]}…`" if digest else "（未绑定）"
            note = record.get("comment") or record.get("reason") or ""
            lines.append(
                f"| `{record.get('stage')}` | `{record.get('status')}` | {record.get('reviewer') or '—'} "
                f"| {record.get('reviewedAt') or '—'} | {short} | {note} |"
            )
    lines.append("")

    # 5. 失败与阻断
    failures = payload.get("failures") or []
    lines.append("## 5. 失败与阻断")
    lines.append("")
    if not failures:
        lines.append("无。")
    else:
        for item in failures:
            lines.append(f"- `{item.get('stage')}` · `{item.get('code')}`：{item.get('message')}")
    lines.append("")

    # 6. 待重新审核
    stale = payload.get("needsReapproval") or {}
    lines.append("## 6. 待重新审核")
    lines.append("")
    if not stale:
        lines.append("无。所有已审核阶段的产物指纹均与批准时一致。")
    else:
        for stage, reason in stale.items():
            lines.append(f"- `{stage}`：`{reason}`")
    lines.append("")

    # 7. 下一步
    action = payload.get("nextAction") or {}
    lines.append("## 7. 下一步")
    lines.append("")
    if action.get("command"):
        lines.append("```powershell")
        lines.append(f"{action['command']}")
        lines.append("```")
        lines.append("")
        lines.append(f"原因：{action.get('reason')}")
    else:
        lines.append("无待办。")
    lines.append("")

    # 8. 产物索引
    artifacts = payload.get("artifacts") or {}
    lines.append("## 8. 产物索引")
    lines.append("")
    total = sum(len(items) for items in artifacts.values())
    lines.append(f"共 {total} 个产物文件。")
    lines.append("")
    for category in CATEGORY_ORDER:
        items = artifacts.get(category) or []
        if not items:
            continue
        lines.append(f"### {CATEGORY_TITLES.get(category, category)}（`{category}/`）")
        lines.append("")
        for item in items:
            lines.append(f"- `{item}`")
        lines.append("")

    # 运行记录：总报告引用工具/流程运行归档，运行明细仍以各自报告为准。
    runs = payload.get("runs") or {}
    tool_runs = [item for item in (runs.get("tools") or []) if isinstance(item, dict)]
    workflow_runs = [item for item in (runs.get("workflows") or []) if isinstance(item, dict)]
    if tool_runs or workflow_runs:
        lines.append("## 工具与流程运行记录")
        lines.append("")
        lines.append("> 本节只提供运行归档索引；详细执行步骤、错误和输出以链接的运行报告为准。")
        lines.append("")
        if tool_runs:
            lines.append("### 工具运行记录")
            lines.append("")
            lines.append("| 工具 | toolRunId | 调用方式 | 状态 | 运行报告 | 执行记录 |")
            lines.append("|---|---|---|---|---|---|")
            for item in tool_runs:
                lines.append(
                    f"| `{item.get('tool') or '—'}` | `{item.get('toolRunId') or '—'}` "
                    f"| `{item.get('invocationMode') or '—'}` | `{item.get('status') or '—'}` "
                    f"| `{item.get('report') or '—'}` | `{item.get('execution') or '—'}` |"
                )
            lines.append("")
        if workflow_runs:
            lines.append("### 流程运行记录")
            lines.append("")
            lines.append("| workflowRunId | 状态 | 流程报告 | 关联工具运行 |")
            lines.append("|---|---|---|---|")
            for item in workflow_runs:
                tool_ids = "、".join(f"`{value}`" for value in item.get("toolRunIds") or []) or "—"
                lines.append(
                    f"| `{item.get('workflowRunId') or '—'}` | `{item.get('status') or '—'}` "
                    f"| `{item.get('report') or '—'}` | {tool_ids} |"
                )
            lines.append("")

    # 9. 执行结果（失败在前、按"该找谁修"排序，并带出归因与证据）
    coverage = payload.get("coverage") or []
    if coverage:
        lines.append("## 9. 执行结果")
        lines.append("")
        if payload.get("simulated"):
            lines.append("> 以下为**离线模拟**结果，用于演示链路，不代表真实执行。")
            lines.append("")
        ordered = attribution_module.sort_failures(coverage)
        lines.append("| 用例 | case | 状态 | 归因 | runId |")
        lines.append("|---|---|---|---|---|")
        for row in ordered:
            name = str(row.get("attribution") or "")
            label = f"{attribution_module.ATTRIBUTION_LABELS.get(name, '')}（`{name}`）" if name else "—"
            lines.append(
                f"| `{row.get('testcaseId')}` | `{row.get('caseName')}` | `{row.get('status')}` "
                f"| {label} | `{row.get('runId')}` |"
            )
        lines.append("")

        failures = [row for row in ordered if row.get("status") == "failed"]
        if failures:
            lines.append("### 失败归因")
            lines.append("")
            summary = attribution_module.summarize(coverage)
            lines.append("| 归因 | 数量 | 该找谁修 |")
            lines.append("|---|---|---|")
            for name in attribution_module.ATTRIBUTION_DISPLAY_ORDER:
                count = (summary.get("byAttribution") or {}).get(name)
                if not count:
                    continue
                lines.append(f"| {attribution_module.ATTRIBUTION_LABELS[name]}（`{name}`） | {count} | {_FIX_OWNER.get(name, '—')} |")
            lines.append("")
            for row in failures:
                lines.append(f"- `{row.get('testcaseId')}` **{row.get('caseName')}**")
                step = row.get("failedStep") or {}
                if step:
                    index = step.get("index")
                    position = f"第 {index} 步 " if index is not None else ""
                    lines.append(f"  - 失败步骤：{position}「{step.get('title')}」`{step.get('code')}`")
                error = row.get("error") or {}
                if error.get("message"):
                    lines.append(f"  - 错误：`{error.get('code')}` {error['message']}")
                if error.get("attributionReason"):
                    lines.append(f"  - 归因依据：{error['attributionReason']}（来源 `{error.get('attributionSource')}`）")
                if error.get("attributionConflicts"):
                    lines.append(f"  - 证据冲突：{'、'.join(error['attributionConflicts'])}")
                if error.get("missingEvidence"):
                    lines.append(f"  - 缺失证据：{'；'.join(error['missingEvidence'])}")
                retry = row.get("retry") or {}
                if retry:
                    lines.append(
                        f"  - 重试：执行 {retry.get('attemptCount')} 次"
                        f"（失败 {retry.get('failedAttempts')} 次，"
                        f"{'已恢复' if retry.get('recovered') else '未恢复'}，策略归属 `{retry.get('owner')}`）"
                    )
                for item in row.get("evidence") or []:
                    if isinstance(item, dict) and item.get("path"):
                        lines.append(f"  - 证据：`{item['path']}`（{item.get('kind') or '未知类型'}）")
            lines.append("")
            if summary.get("unattributed"):
                lines.append(
                    f"> 有 {len(summary['unattributed'])} 条失败**未分类**。"
                    "未分类不代表「未知错误」，而是「现有结构化证据不足以判定该找谁修」——"
                    "先补齐上面列出的缺失证据再定论。"
                )
                lines.append("")

    # 10. 风险与覆盖
    risk_payload = payload.get("risk") or {}
    if risk_payload:
        lines.append("## 10. 风险与覆盖")
        lines.append("")
        lines.append(
            "> **有 TC ≠ 已验证。** 四类覆盖分开显示：数量覆盖说明「写了用例」，"
            "风险覆盖说明「高风险场景真有用例」，已执行覆盖说明「真的跑过」。"
        )
        lines.append("")
        metrics = risk_payload.get("metrics") or {}
        counts = risk_payload.get("counts") or {}
        high = risk_payload.get("highRisk") or {}
        testcases = counts.get("testcases", 0)
        lines.append("| 覆盖维度 | 值 | 明细 |")
        lines.append("|---|---|---|")
        lines.append(
            f"| 需求覆盖 | {_pct(metrics.get('requirementCoverage'))} "
            f"| {counts.get('requirementAssets', 0)} 个 REQ 资产中有 TC 的占比 |"
        )
        lines.append(
            f"| 高风险覆盖 | {_pct(metrics.get('highRiskCoverage'))} "
            f"| {high.get('covered', 0)}/{high.get('total', 0)} 个高风险信号被用例覆盖 |"
        )
        lines.append(
            f"| 已自动化覆盖 | {_pct(metrics.get('automatedCoverage'))} "
            f"| {counts.get('automated', 0)}/{testcases} 个 TC 已编译出 case |"
        )
        lines.append(
            f"| 已执行覆盖 | {_pct(metrics.get('executedCoverage'))} "
            f"| {counts.get('executed', 0)}/{testcases} 个 TC 出现在覆盖矩阵中 |"
        )
        lines.append(
            f"| 负向+边界占比 | {_pct(metrics.get('negativeBoundaryRatio'))} "
            f"| {counts.get('negativeBoundary', 0)}/{testcases}，下限 {risk_module.NEGATIVE_BOUNDARY_MIN_RATIO:.0%} |"
        )
        lines.append("")
        lines.append(f"> 判据：{risk_payload.get('criterion')}")
        lines.append("")

        unavailable = risk_payload.get("unavailable") or {}
        if unavailable:
            lines.append("以下指标**算不出来**（不填 0，免得被当成「测过了」）：")
            lines.append("")
            for name, reason in unavailable.items():
                lines.append(f"- `{name}`：{reason}")
            lines.append("")

        uncovered = high.get("uncovered") or []
        if uncovered:
            lines.append("### 高风险未覆盖")
            lines.append("")
            for item in uncovered:
                lines.append(
                    f"- {item.get('label')}（`{item.get('kind')}`）"
                    f"来源：{'、'.join(item.get('sources') or []) or '未记录'}"
                )
            lines.append("")

        exceptions = (risk_payload.get("exceptions") or {}).get("exempted") or []
        if exceptions:
            lines.append("### 人工豁免（有意不自动化）")
            lines.append("")
            lines.append("| 用例 | 原因 | 审批人 | 时间 |")
            lines.append("|---|---|---|---|")
            for record in exceptions:
                lines.append(
                    f"| `{record.get('testcaseId')}` | {record.get('reason')} "
                    f"| {record.get('approvedBy') or '**缺失**'} | {record.get('approvedAt') or '**缺失**'} |"
                )
            lines.append("")
            lines.append("> 豁免只说明「有意不自动化」，**不等于风险消失**。")
            lines.append("")

        advisories = risk_payload.get("advisories") or []
        if advisories:
            lines.append("### 提示项（不阻断）")
            lines.append("")
            for item in advisories:
                lines.append(f"- [{item.get('kind')}] {item.get('message')}")
                for detail in item.get("items") or []:
                    lines.append(f"  - {detail}")
            lines.append("")

    # 11. Demo 专属说明
    if payload.get("isDemo"):
        lines.append("## 11. 链路与 ID 约定")
        lines.append("")
        lines.append("```text")
        lines.append("source/prd.pages.yaml + source/order-query.html")
        lines.append("  → requirement/（REQ-900 需求 / UI-900 页面元素）")
        lines.append("  → testcases/（TC-9001 正向 / TC-9002 异常）")
        lines.append("  → automation/compile-report.yaml（编译报告）")
        lines.append("  → automation/case-*.yaml（case.v1，由 5-ui-automation/compiler 生成）")
        lines.append("  → coverage/（COV-900 覆盖矩阵，模拟执行结果）")
        lines.append("```")
        lines.append("")
        lines.append(
            "Demo 使用预留的 **9xx 数字区间**（`REQ-900`/`TC-9001`）：四个资产 schema 都把 ID 约束为 "
            "`^(REQ|UI|TC|COV)-[0-9]+$`，带字母段的 ID 无法通过校验；9xx 与真实业务序列"
            "（001–026 / TC-0xxxx）结构上不可能碰撞。"
        )
        lines.append("")

    lines.append("---")
    lines.append("")
    lines.append("在本目录（`DELIVERY.md` 所在目录）执行：")
    lines.append("")
    lines.append("```powershell")
    lines.append("python validate.py --req-dir .        # schema + 交付质量硬门禁")
    lines.append("python -m workflow status .           # 查看编排状态与下一步")
    lines.append("python -m workflow run . --offline    # 走一遍状态编排（会写入 manifest 运行状态）")
    lines.append("```")
    lines.append("")
    # 恰好一个结尾换行：多拼一个就会在文件末尾留下空行（`git diff --check` 会报）。
    return "\n".join(lines).rstrip("\n") + "\n"


# ── 落盘 ──────────────────────────────────────────────────────────────────────


def report_from_dir(req_dir: Path | str) -> dict[str, Any]:
    """读取需求目录，组装报告数据。"""
    req_dir = Path(req_dir)
    store = ManifestStore(req_dir)
    return build_report(
        manifest=store.load(),
        file_names=collect_file_names(req_dir),
        status_payload=orchestrator_module.status(req_dir),
        coverage=read_coverage(req_dir),
        risk_payload=risk_module.evaluate(req_dir),
        req_dir_label=str(req_dir),
    )


def write_report(req_dir: Path | str) -> Path:
    """生成并写入 `<REQ_DIR>/DELIVERY.md`。"""
    req_dir = Path(req_dir)
    return atomic_write_text(req_dir / REPORT_FILENAME, render_report(report_from_dir(req_dir)))


__all__ = [
    "CATEGORY_ORDER",
    "CATEGORY_TITLES",
    "CONCLUSION_FIELDS",
    "CONCLUSION_LABELS",
    "REPORT_FILENAME",
    "build_report",
    "classify_files",
    "collect_file_names",
    "conclusion_for",
    "normalize_coverage",
    "read_coverage",
    "render_report",
    "report_from_dir",
    "write_report",
]
