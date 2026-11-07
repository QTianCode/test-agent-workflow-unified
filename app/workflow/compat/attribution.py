"""UI 自动化失败归因：把**结构化**执行结果映射到 6 类归因。

三条设计约束：

1. **镜像外部契约，不自行发明分类**。错误码到归因的映射逐条抄自
   `ui-auto-agent/packages/harness/src/flow-report.ts` 的 ``ATTRIBUTION_BY_CODE`` /
   ``classifyFailure``（2026-09-12 核对，含中文标签 ``ATTRIBUTION_LABEL``）。
   两侧口径必须一致，否则同一个失败在 harness 报告里是"定位失效"、在本仓库报告里是别的，
   用户根本不知道该信哪个。
2. **只消费结构化结果**。绝不读取自然语言报告去猜归因——那是不可复现的，也无法回归测试。
3. **证据冲突时降级为 ``unknown``**，并保留原始 evidence 与缺失项清单。
   宁可让人来看一眼，也不要给出一个看起来确定、实际猜错的结论。

关于重试：**重试策略属于 Harness**（``packages/harness/src/retry-policy.ts``：
``maxAttemptsPerStep: 3``，只重试 ``TIMEOUT``/``TEMPORARILY_NOT_VISIBLE``/``STALE_REF``/
``FRAME_NOT_FOUND``/``FRAME_CONTENT_UNAVAILABLE``，且 ``NOT_FOUND`` 被**有意排除**
——它是视觉兜底的触发信号）。本模块只**记录**已发生的重试，不实现第二套重试引擎。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .fingerprints import redact_payload

# ── 归因枚举与错误码映射（镜像外部契约）────────────────────────────────────────
# 来源：ui-auto-agent/packages/harness/src/flow-report.ts（2026-09-12 核对）
# 归因按"该找谁修"划分，而不是按错误码划分。
ATTRIBUTIONS: tuple[str, ...] = (
    "locator",
    "assertion",
    "site",
    "harness",
    "cancelled",
    "unknown",
)

ATTRIBUTION_LABELS: dict[str, str] = {
    "locator": "定位失效",
    "assertion": "断言不符",
    "site": "站点问题",
    "harness": "工具缺陷",
    "cancelled": "已取消",
    "unknown": "未分类",
}
ATTRIBUTION_LABELS_ORIGIN = "harness/flow-report.ts ATTRIBUTION_LABEL"

ATTRIBUTION_BY_CODE: dict[str, str] = {
    # locator：页面结构变了或定位写得太脆 → 改 case
    "NOT_FOUND": "locator",
    "AMBIGUOUS_LOCATOR": "locator",
    "LOCATOR_UNRESOLVED": "locator",
    "STALE_REF": "locator",
    "FRAME_NOT_FOUND": "locator",
    "FRAME_CONTENT_UNAVAILABLE": "locator",
    "NOT_ACTIONABLE": "locator",
    # assertion：动作都成功了但结果不符预期 → 可能是真 bug，也可能是断言过严
    "ASSERTION_FAILED": "assertion",
    # site：目标站点不可用或超时 → 等站点恢复
    "NAVIGATION_FAILED": "site",
    "TIMEOUT": "site",
    "UNAUTHORIZED": "site",
    # harness：驱动或框架自身崩溃 → 修工具
    "DRIVER_CRASH": "harness",
    "INTERNAL_ERROR": "harness",
    "UNSUPPORTED_CAPABILITY": "harness",
    "SESSION_NOT_FOUND": "harness",
    "SESSION_CLEANUP_FAILED": "harness",
    # cancelled：外部中断，不计入质量统计
    "CANCELLED": "cancelled",
}
ATTRIBUTION_MAP_ORIGIN = "harness/flow-report.ts ATTRIBUTION_BY_CODE"

# 已知缺口：这些码在 driver-contract/errors.ts 的 ErrorCode 里，但**不在**归因表里，
# 因此按外部规则会落到 unknown。此处显式记录，便于排查时一眼看出"不是我漏了映射"。
UNMAPPED_KNOWN_CODES: tuple[str, ...] = (
    "PAGE_NOT_FOUND",
    "AMBIGUOUS_PAGE",
    "CONFLICT",
    "INVALID_SCRIPT",
)

# 报告展示顺序：先看"可能是真 bug"的，再看"该改 case"，最后才是"工具/中断/未分类"。
# 目的只有一个——高价值信息不要被噪音压到下面。
ATTRIBUTION_DISPLAY_ORDER: tuple[str, ...] = (
    "assertion",
    "site",
    "locator",
    "harness",
    "cancelled",
    "unknown",
)


def classify_code(code: str | None) -> str:
    """把错误码归入归因类别；未登记的码返回 ``unknown``，不猜。"""
    if not code:
        return "unknown"
    return ATTRIBUTION_BY_CODE.get(code, "unknown")


# ── 结构化信号兜底 ────────────────────────────────────────────────────────────
# 仅在没有错误码（或码未登记）时使用。每一项都必须来自**真实存在**的结构化字段，
# 并且要在 ``reason`` 里说明是哪个信号触发的——否则归因就变成了猜。
#
# 关于 HTTP 状态码：核实过全部真实归档（19 个 diagnostics 文件），
# `failedRequests[]` 只有 `{method, failure}`，`recentResponses[]` 恒为空，
# **结构化证据里不存在任何 HTTP 状态码**。因此计划里的"HTTP 5xx → site"
# 无法实现成信号；缺这份证据时由 :func:`collect_missing_evidence` 如实报出来，
# 而不是写一段永不触发的兜底代码。站点类问题仍可通过已登记的错误码
# （NAVIGATION_FAILED / TIMEOUT / UNAUTHORIZED）归到 ``site``。
_SITE_NETWORK_MARKERS: tuple[str, ...] = (
    "ERR_CONNECTION_REFUSED",
    "ERR_CONNECTION_TIMED_OUT",
    "ERR_CONNECTION_RESET",
    "ERR_NAME_NOT_RESOLVED",
    "ERR_INTERNET_DISCONNECTED",
    "ERR_SSL_PROTOCOL_ERROR",
    "ERR_EMPTY_RESPONSE",
)
_HARNESS_NETWORK_MARKERS: tuple[str, ...] = (
    "ERR_BLOCKED_BY_CLIENT",
    "ERR_BLOCKED_BY_RESPONSE",
    "ERR_BLOCKED_BY_CLIENT.Inspector",
    "ERR_CACHE_MISS",
)


def classify_network_failure(failure: str | None) -> tuple[str | None, str | None]:
    """按 ``net::ERR_*`` 失败串推断归因。

    只认上面两组明确的标记：
    - 连不上/解析不了/TLS 失败 → 站点不可达（``site``）；
    - 被客户端或扩展拦下 → 环境/工具问题（``harness``），**不是站点的锅**。
    其余一概不认，交给 unknown——猜测比不判更危险。
    """
    if not failure:
        return None, None
    for marker in _HARNESS_NETWORK_MARKERS:
        if marker in failure:
            return "harness", f"网络失败 `{failure}`（客户端/扩展拦截，非站点问题）"
    for marker in _SITE_NETWORK_MARKERS:
        if marker in failure:
            return "site", f"网络失败 `{failure}`（站点不可达）"
    return None, None


def classify_signals(signals: dict[str, Any]) -> tuple[str | None, str | None]:
    """从结构化信号推断归因，返回 ``(归因, 触发信号说明)``。"""
    if signals.get("cancelled") is True:
        return "cancelled", "结构化结果显式标记 cancelled"

    failures = signals.get("networkFailures")
    if isinstance(failures, list):
        for failure in failures:
            attribution, reason = classify_network_failure(failure if isinstance(failure, str) else None)
            if attribution:
                return attribution, reason

    frame_state = signals.get("frameState")
    if frame_state in ("blank", "unavailable"):
        return "locator", f"frame 状态为 {frame_state}（内容取不到）"

    if signals.get("assertionFailed") is True:
        return "assertion", "断言步骤已拿到目标但结果不符预期"

    locator_state = signals.get("locatorState")
    if locator_state in ("not-found", "ambiguous", "stale"):
        return "locator", f"locator 状态为 {locator_state}"

    return None, None


# ── 归因结果 ──────────────────────────────────────────────────────────────────
MISSING_HINTS: dict[str, str] = {
    "code": "步骤错误码（steps[].error.code / failureSummary.code）",
    "handoff": "handoff 结构（lastSuccessfulStepId / locator.state）",
    "evidence": "证据引用（截图 / 快照 / diagnostics 路径）",
    # 明确写出"当前 harness 不提供"，避免看报告的人以为是我们漏读了
    "network": "网络摘要（HTTP 状态码；当前 harness 只提供 net::ERR_* 失败串）",
    "frame": "frame 诊断（是否取不到跨域内容）",
}


@dataclass
class Attribution:
    """一次失败的结构化归因结论。"""

    attribution: str
    source: str  # harness | code | signal | unknown | conflict
    reason: str | None = None
    conflicts: list[str] = field(default_factory=list)
    missingEvidence: list[str] = field(default_factory=list)

    @property
    def label(self) -> str:
        return ATTRIBUTION_LABELS.get(self.attribution, ATTRIBUTION_LABELS["unknown"])

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "attribution": self.attribution,
            "attributionLabel": self.label,
            "source": self.source,
        }
        if self.reason:
            payload["reason"] = self.reason
        if self.conflicts:
            payload["conflicts"] = list(self.conflicts)
        if self.missingEvidence:
            payload["missingEvidence"] = list(self.missingEvidence)
        return payload


def collect_missing_evidence(result: dict[str, Any]) -> list[str]:
    """``unknown`` 时必须能回答"缺哪份证据"，否则 unknown 是个死胡同。"""
    missing: list[str] = []
    if not (result.get("code") or (result.get("error") or {}).get("code")):
        missing.append(MISSING_HINTS["code"])
    if not result.get("handoff"):
        missing.append(MISSING_HINTS["handoff"])
    if not result.get("evidence"):
        missing.append(MISSING_HINTS["evidence"])
    if not result.get("networkFailures"):
        missing.append(MISSING_HINTS["network"])
    if result.get("frameState") is None:
        missing.append(MISSING_HINTS["frame"])
    return missing


def attribute(
    *,
    provided: str | None = None,
    code: str | None = None,
    signals: dict[str, Any] | None = None,
    result: dict[str, Any] | None = None,
) -> Attribution:
    """决定归因，并把"这个结论从哪来"一并记录下来。

    ``provided`` 是 harness 自己写在报告里的归因（``analysis.attribution`` /
    ``failureSummary.attribution``）。它与码推导出的结论**冲突时降级为 unknown**：
    冲突意味着两侧映射已经开始漂移，此时静默采信任何一侧都会把问题藏起来。
    """
    signals = signals or {}
    result = result or {}

    derived = classify_code(code) if code else None
    derived_registered = bool(code) and code in ATTRIBUTION_BY_CODE

    if provided and provided in ATTRIBUTIONS:
        if derived and derived_registered and derived != provided:
            return Attribution(
                attribution="unknown",
                source="conflict",
                reason=f"harness 归因为 {provided}，与错误码 {code} 推导出的 {derived} 不一致",
                conflicts=[f"harness={provided}", f"code:{code}={derived}"],
                missingEvidence=collect_missing_evidence(result),
            )
        return Attribution(attribution=provided, source="harness", reason="采用 harness 报告中的归因")

    if derived and derived_registered:
        return Attribution(attribution=derived, source="code", reason=f"按错误码 {code} 映射")

    signal_attr, signal_reason = classify_signals(signals)
    if signal_attr:
        return Attribution(attribution=signal_attr, source="signal", reason=signal_reason)

    if code and code in UNMAPPED_KNOWN_CODES:
        reason = f"错误码 {code} 是已知码但未登记归因（外部与本地一致），按未分类处理"
    elif not code:
        reason = "没有可用错误码，且结构化信号不足"
    else:
        reason = f"错误码 {code} 未登记归因，按未分类处理"

    return Attribution(
        attribution="unknown",
        source="unknown",
        reason=reason,
        missingEvidence=collect_missing_evidence(result),
    )


# ── 重试记录（只记录，不执行）──────────────────────────────────────────────────
def retry_record(step: dict[str, Any]) -> dict[str, Any] | None:
    """把 Harness 已经发生的重试如实记下来。

    ``attempts`` 是**失败尝试**列表；真实执行次数 = 失败尝试数 + 1。
    这一点必须写清楚，否则"重试 1 次"会被误读成"跑了 1 次"。
    """
    attempts = step.get("attempts")
    if not isinstance(attempts, list) or not attempts:
        return None
    return {
        "attemptCount": len(attempts) + 1,
        "failedAttempts": len(attempts),
        "attempts": [
            {
                "attempt": item.get("attempt"),
                "code": item.get("code"),
                "outcome": item.get("outcome"),
                "reason": redact_payload(item.get("reason")) if item.get("reason") else None,
            }
            for item in attempts
            if isinstance(item, dict)
        ],
        "recovered": step.get("status") == "passed",
        # 重试策略本身在 Harness：这里只记录结果，不复制一份阈值，
        # 否则外部改了策略我们还在按旧阈值解释别人的报告。
        "owner": "harness",
    }


# ── 从结构化执行结果构建 COV 结果项 ───────────────────────────────────────────
def _failed_step(failure: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(failure, dict):
        return None
    return {
        "index": failure.get("stepIndex"),
        "id": failure.get("stepId"),
        "title": failure.get("title"),
        "code": failure.get("code"),
    }


def _signals_of(report: dict[str, Any], step: dict[str, Any]) -> dict[str, Any]:
    """从**真实存在**的结构化字段里抽出可用于归因的信号。缺失即缺席，不填默认值。

    字段名以真实归档为准（2026-09-12 核对 19 份 diagnostics）：
    ``{console: {entries, pageErrors, redacted}, "network-summary": {failedRequests, recentResponses, redacted}}``
    其中 ``failedRequests[]`` 只有 ``{method, failure}``，``recentResponses[]`` 恒为空。
    """
    handoff = report.get("handoff") if isinstance(report.get("handoff"), dict) else {}
    locator = handoff.get("locator") if isinstance(handoff.get("locator"), dict) else {}
    diagnostics = step.get("diagnostics") if isinstance(step.get("diagnostics"), dict) else {}

    signals: dict[str, Any] = {}
    if locator.get("state"):
        signals["locatorState"] = locator["state"]

    network = diagnostics.get("network-summary")
    if isinstance(network, dict):
        failures = network.get("failedRequests")
        if isinstance(failures, list):
            signals["networkFailures"] = [
                item.get("failure") for item in failures if isinstance(item, dict) and item.get("failure")
            ]

    frame = step.get("frame") if isinstance(step.get("frame"), dict) else {}
    if frame.get("state"):
        signals["frameState"] = frame["state"]
    if report.get("cancelled") is True or step.get("cancelled") is True:
        signals["cancelled"] = True
    if step.get("kind") == "assertion" or (step.get("assertion") and step.get("status") == "failed"):
        signals["assertionFailed"] = True
    return signals


def build_result_entry(
    *,
    testcase_id: str,
    case_name: str,
    run_id: str,
    status: str,
    report: dict[str, Any] | None = None,
    analysis: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """从 Harness 的结构化产物构建一条 COV 结果，**全程脱敏**。

    ``report`` 为 ``flow-report.v2``，``analysis`` 为 ``run-analysis.v1``。
    两者都可能缺席（例如只拿到摘要），此时按可得字段尽力归因，并在
    ``missingEvidence`` 里明说缺了什么。
    """
    report = report or {}
    analysis = analysis or {}
    handoff = report.get("handoff") if isinstance(report.get("handoff"), dict) else {}
    failure = report.get("failureSummary") if isinstance(report.get("failureSummary"), dict) else {}

    steps = report.get("steps") if isinstance(report.get("steps"), list) else []
    failed_step = next(
        (step for step in steps if isinstance(step, dict) and step.get("status") == "failed"),
        None,
    ) or {}

    step_error = failed_step.get("error") if isinstance(failed_step.get("error"), dict) else {}
    flow_error = report.get("error") if isinstance(report.get("error"), dict) else {}
    # 顶层 `report.error` 不是可选项：flow 级故障（驱动崩溃、导航失败）**没有步骤失败**，
    # `failureSummary` 为 null 且 `steps` 为空，只有顶层 error 有码。
    # 权威写法见 run-analysis.ts：`classifyFailure(failure?.code ?? report?.error?.code)`。
    # 漏掉它会让这类失败一律落成 unknown——真实执行时才暴露（实测 DRIVER_CRASH）。
    code = (
        step_error.get("code")
        or failure.get("code")
        or (analysis.get("failedStep") or {}).get("code")
        or flow_error.get("code")
    )

    provided = failure.get("attribution") or analysis.get("attribution")
    signals = _signals_of(report, failed_step)

    # `result` 只用于回答"unknown 时缺哪份证据"，因此必须传与 signals 同名的真实字段
    decision = attribute(
        provided=provided,
        code=code,
        signals=signals,
        result={
            "code": code,
            "handoff": handoff,
            "evidence": failed_step.get("evidence"),
            "networkFailures": signals.get("networkFailures"),
            "frameState": signals.get("frameState"),
        },
    )

    entry: dict[str, Any] = {
        "testcaseId": testcase_id,
        "caseName": case_name,
        "runId": run_id,
        "status": status,
        "attribution": decision.attribution,
    }

    if status == "passed":
        # 通过时不需要归因字段，避免"通过也有归因"这种自相矛盾的记录
        entry.pop("attribution", None)
        return redact_payload(entry)

    if failure or failed_step:
        entry["failedStep"] = _failed_step(
            {
                "stepIndex": failure.get("stepIndex", failed_step.get("index")),
                "stepId": failure.get("stepId", failed_step.get("id")),
                "title": failure.get("title", failed_step.get("title")),
                "code": code,
            }
        )

    message = step_error.get("message") or failure.get("message") or flow_error.get("message")
    # 失败一定有 error 记录：曾经这里是 `if code or message`，于是**没有错误码的失败
    # 连 missingEvidence 都写不进去，unknown 就成了死胡同。归因结论本身也是证据，
    # 哪怕 code/message 都缺席也要落盘。
    entry["error"] = {
        "code": code,
        "message": message,
        "attributionSource": decision.source,
    }
    # 规范化的错误文案（若 harness 提供）便于聚合同类失败；harness 没给就不编。
    normalized = step_error.get("normalizedMessage") or failure.get("normalizedMessage")
    if normalized:
        entry["error"]["normalizedMessage"] = normalized
    if decision.reason:
        entry["error"]["attributionReason"] = decision.reason
    if decision.conflicts:
        entry["error"]["attributionConflicts"] = decision.conflicts
    if decision.missingEvidence:
        entry["error"]["missingEvidence"] = decision.missingEvidence

    retry = retry_record(failed_step)
    if retry:
        entry["retry"] = retry

    evidence = failed_step.get("evidence")
    if isinstance(evidence, list) and evidence:
        entry["evidence"] = evidence

    environment = analysis.get("environment")
    if isinstance(environment, dict) and environment:
        entry["environment"] = environment

    if handoff.get("locator") or handoff.get("frames") is not None:
        entry["frame"] = {
            "locatorState": (handoff.get("locator") or {}).get("state"),
            "matchCount": (handoff.get("locator") or {}).get("matchCount"),
            "lastSuccessfulStepId": handoff.get("lastSuccessfulStepId"),
            "failedStepId": handoff.get("failedStepId"),
        }

    return redact_payload(entry)


# ── 报告用的汇总 ──────────────────────────────────────────────────────────────
def sort_failures(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """失败在前，且按"该找谁修"的优先级排序。"""
    order = {name: index for index, name in enumerate(ATTRIBUTION_DISPLAY_ORDER)}

    def key(item: dict[str, Any]) -> tuple[int, int, str]:
        failed = 0 if item.get("status") == "failed" else 1
        rank = order.get(str(item.get("attribution") or "unknown"), len(order))
        return (failed, rank, str(item.get("testcaseId") or ""))

    return sorted(results, key=key)


def summarize(results: list[dict[str, Any]]) -> dict[str, Any]:
    """汇总失败归因分布，供报告与门禁消费。"""
    failed = [item for item in results if item.get("status") == "failed"]
    by_attribution: dict[str, int] = {}
    for item in failed:
        name = str(item.get("attribution") or "unknown")
        by_attribution[name] = by_attribution.get(name, 0) + 1
    unknown = [item for item in failed if item.get("attribution") == "unknown"]
    return {
        "total": len(results),
        "passed": sum(1 for item in results if item.get("status") == "passed"),
        "failed": len(failed),
        "skipped": sum(1 for item in results if item.get("status") == "skipped"),
        "byAttribution": {name: by_attribution[name] for name in ATTRIBUTION_DISPLAY_ORDER if name in by_attribution},
        "unattributed": [str(item.get("testcaseId")) for item in unknown],
        # 有未分类失败时报告必须说清缺什么证据，否则这条记录等于没写
        "missingEvidence": sorted(
            {hint for item in unknown for hint in (item.get("error") or {}).get("missingEvidence") or []}
        ),
    }


def cov_entry_from_archive(archive_dir: Path | str, *, testcase_id: str) -> dict[str, Any]:
    """把一份 Harness 运行归档转成一条 COV 结果。

    归档结构以 `ui-auto-agent/reports/README.md` 为准（`run-archive.v2`）：

    ```text
    <caseName>/<runId>/
    ├── manifest.json           ← 登记所有产物（含 evidence/analysis.json 与 attempt-NNN/report.json）
    ├── evidence/analysis.json  ← run-analysis.v1：归因、稳定性、环境指纹
    └── evidence/attempt-001/report.json  ← flow-report.v2：步骤、错误、证据、重试
    ```

    ``testcase_id`` 必须由调用方给出：归档是按 **case 名**组织的，而 COV 用 **TC 号**索引，
    两者之间**没有可推导的关系**——`TC → case` 的映射由本仓库编译器的编译报告提供。
    想当然地从 case 名"猜"一个 TC 号会写出指向错误用例的覆盖记录。
    """
    archive = Path(archive_dir)
    manifest = _load_json(archive / "manifest.json")
    analysis = _load_json(archive / "evidence" / "analysis.json")

    # 顺着 manifest 找 flow-report，而不是硬编码 attempt-001——多轮 attempt 时目录会变
    report: dict[str, Any] | None = None
    for artifact in manifest.get("artifacts") or []:
        if not isinstance(artifact, dict):
            continue
        if (artifact.get("metadata") or {}).get("kind") != "flow-report":
            continue
        candidate = archive / str(artifact.get("path"))
        if candidate.is_file():
            report = _load_json(candidate)
            break

    return build_result_entry(
        testcase_id=testcase_id,
        case_name=str(manifest.get("caseName") or archive.parent.name),
        run_id=str(manifest.get("runId") or archive.name),
        status=str(manifest.get("status") or "unknown"),
        report=report,
        analysis=analysis,
    )


def _load_json(path: Path) -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return payload if isinstance(payload, dict) else {}


__all__ = [
    "ATTRIBUTION_BY_CODE",
    "ATTRIBUTION_DISPLAY_ORDER",
    "ATTRIBUTION_LABELS",
    "ATTRIBUTIONS",
    "Attribution",
    "MIRROR_SOURCES",
    "UNMAPPED_KNOWN_CODES",
    "attribute",
    "build_result_entry",
    "classify_code",
    "classify_signals",
    "collect_missing_evidence",
    "cov_entry_from_archive",
    "retry_record",
    "sort_failures",
    "summarize",
]

# 供测试断言"镜像没有漂移"时使用
MIRROR_SOURCES = {
    "codeMap": ATTRIBUTION_MAP_ORIGIN,
    "labels": ATTRIBUTION_LABELS_ORIGIN,
}
