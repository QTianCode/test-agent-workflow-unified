"""工具②（测试用例）的只读质量门禁。

与 ``prd_gate`` 同一套哲学：门禁只判"内容是否合格"，不生成任何内容；
阻断项必须是确定性可计算的，语义判断类降级为告警。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable

import yaml


GATE_DEFAULTS: dict[str, Any] = {
    "testcaseNegativeRatio": 0.2,
}
LIMITING_TERMS = ("仅", "前置", "满足", "校验")
# 短 claim（如「履约中」「已完结」）是业务词汇，出现在预期里属正常；
# 只有成句的 claim 被搬进 expectedResult 才判定为原文拼接。
CLAIM_DUMP_MIN_CLAIM_LENGTH = 12
# 与 schema/testcase.schema.json 的编译契约一致：动作、断言、locator 都是封闭集合。
ACTION_KINDS = ("navigate", "click", "type", "select", "toggle", "wait")
ASSERTION_KINDS = ("visible", "enabled", "text", "exists", "value", "url")
LOCATOR_KINDS = ("role", "text", "label", "nl")
SUMMARY_CHAPTERS = {
    "场景矩阵": ("场景矩阵", "场景拆解"),
    "覆盖统计": ("覆盖统计", "覆盖"),
    "REQ→TC 追踪": ("REQ→TC", "追踪", "验收"),
    "用例详情": ("用例详情", "前置条件", "步骤"),
}


def load_gate_config(root: Path | None = None) -> dict[str, Any]:
    """读 ``config.yaml`` 的 ``qualityGate`` 段；缺失或损坏时返回默认值。"""
    config = dict(GATE_DEFAULTS)
    base = Path(root) if root is not None else Path(__file__).resolve().parents[2]
    path = base / "config.yaml"
    if not path.is_file():
        return config
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except (OSError, yaml.YAMLError):
        return config
    section = payload.get("qualityGate") if isinstance(payload, dict) else None
    if isinstance(section, dict):
        for key, value in section.items():
            if key in config and value is not None:
                config[key] = value
    return config


def _ratio(covered: int, total: int) -> float:
    return 1.0 if total == 0 else round(covered / total, 4)


def _acceptance_map(requirement_assets: Iterable[dict[str, Any]]) -> dict[str, list[str]]:
    result: dict[str, list[str]] = {}
    for asset in requirement_assets:
        acceptance = [
            str(item) for item in asset.get("acceptance") or [] if isinstance(item, str)
        ]
        if acceptance:
            result[str(asset.get("id") or "")] = acceptance
    return result


def _claim_texts(requirement_assets: Iterable[dict[str, Any]]) -> set[str]:
    texts: set[str] = set()
    for asset in requirement_assets:
        for claim in asset.get("claims") or []:
            if isinstance(claim, dict) and claim.get("text"):
                texts.add(str(claim["text"]))
    return texts


def _vocabulary_issue(case_list: list[dict[str, Any]]) -> dict[str, Any] | None:
    """步骤动作与断言必须是编译契约里的封闭集合，否则工具⑤ 无法编译。"""
    items: list[str] = []
    for case in case_list:
        case_id = str(case.get("id") or "")
        for index, step in enumerate(case.get("steps") or []):
            if not isinstance(step, dict):
                items.append(f"{case_id}/steps[{index}]: 步骤不是映射")
                continue
            action = str(step.get("action") or "")
            target = step.get("target") if isinstance(step.get("target"), dict) else {}
            if action not in ACTION_KINDS:
                items.append(f"{case_id}/steps[{index}]: action={action!r} 不在 {list(ACTION_KINDS)}")
                continue
            if action == "navigate":
                if not target.get("url"):
                    items.append(f"{case_id}/steps[{index}]: navigate 缺少 url")
            elif target.get("kind") not in LOCATOR_KINDS:
                items.append(
                    f"{case_id}/steps[{index}]: target.kind={target.get('kind')!r} 不在 {list(LOCATOR_KINDS)}"
                )
        for index, assertion in enumerate(case.get("expected") or []):
            if not isinstance(assertion, dict):
                items.append(f"{case_id}/expected[{index}]: 断言不是映射")
                continue
            kind = str(assertion.get("kind") or "")
            locator = assertion.get("locator") if isinstance(assertion.get("locator"), dict) else {}
            if kind not in ASSERTION_KINDS:
                items.append(f"{case_id}/expected[{index}]: kind={kind!r} 不在 {list(ASSERTION_KINDS)}")
            if locator.get("kind") not in LOCATOR_KINDS:
                items.append(
                    f"{case_id}/expected[{index}]: locator.kind={locator.get('kind')!r} 不在 {list(LOCATOR_KINDS)}"
                )
    if not items:
        return None
    return {
        "kind": "testcase_step_vocabulary",
        "severity": "blocking",
        "message": "步骤动作或断言不在编译契约的封闭集合内，工具⑤ 无法编译",
        "items": items,
    }


def evaluate_testcases(
    *,
    cases: Iterable[dict[str, Any]],
    requirement_assets: Iterable[dict[str, Any]],
    summary_text: str,
    gate_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """判定用例是否可交付；``issues`` 阻断，``advisories`` 仅提示。"""
    config = {**GATE_DEFAULTS, **(gate_config or {})}
    case_list = [item for item in cases if isinstance(item, dict)]
    req_assets = [item for item in requirement_assets if isinstance(item, dict)]
    if not case_list:
        return {
            "status": "ready",
            "blocked": False,
            "skipped": True,
            "metrics": {"testcaseCount": 0},
            "issues": [],
            "advisories": [],
        }

    acceptance_by_asset = _acceptance_map(req_assets)
    claim_texts = _claim_texts(req_assets)
    total = len(case_list)
    issues: list[dict[str, Any]] = []
    advisories: list[dict[str, Any]] = []

    incomplete: list[str] = []
    for case in case_list:
        case_id = str(case.get("id") or "")
        missing = [key for key in ("steps", "expected") if not (case.get(key) or [])]
        if not str(case.get("expectedResult") or "").strip():
            missing.append("expectedResult")
        if str(case.get("analysisStatus") or "") == "draft" or missing:
            detail = ",".join(missing) if missing else "analysisStatus=draft"
            incomplete.append(f"{case_id}: {detail}")
    if incomplete:
        issues.append({
            "kind": "testcase_draft_residue",
            "severity": "blocking",
            "message": "用例仍为骨架：状态未推进，或步骤/断言/预期为空",
            "items": incomplete,
        })

    unmapped: list[str] = []
    for case in case_list:
        case_id = str(case.get("id") or "")
        asset_id = str(case.get("requirementAssetId") or "")
        acceptance = acceptance_by_asset.get(asset_id) or []
        index = case.get("acceptanceIndex")
        if not (case.get("acceptanceRefs") or []):
            unmapped.append(f"{case_id}: 缺少 acceptanceRefs")
            continue
        if index is None:
            unmapped.append(f"{case_id}: 未映射到验收条目（acceptanceIndex 为空）")
            continue
        if not isinstance(index, int) or index < 0 or index >= len(acceptance):
            unmapped.append(f"{case_id}: acceptanceIndex={index} 越界（该资产验收 {len(acceptance)} 条）")
    if unmapped:
        issues.append({
            "kind": "testcase_unmapped",
            "severity": "blocking",
            "message": "用例无法反查到验收条目，覆盖关系不成立",
            "items": unmapped,
        })

    dumps: list[str] = []
    substantive_claims = [
        text for text in claim_texts if len(text) >= CLAIM_DUMP_MIN_CLAIM_LENGTH
    ]
    for case in case_list:
        expected = str(case.get("expectedResult") or "")
        if not expected:
            continue
        matched_texts = [text for text in substantive_claims if text in expected]
        matched = sum(len(text) for text in matched_texts)
        ratio = round(matched / len(expected), 4) if expected else 0.0
        if len(matched_texts) >= 2 and ratio >= 0.5:
            dumps.append(
                f"{case.get('id')}: expectedResult 由 {len(matched_texts)} 条 claim 原文拼成"
                f"（占 {int(ratio * 100)}%）"
            )
    if dumps:
        issues.append({
            "kind": "testcase_claim_dump",
            "severity": "blocking",
            "message": "expectedResult 是 claim 原文拼接，不是可判定预期",
            "items": dumps,
        })

    vocabulary = _vocabulary_issue(case_list)
    if vocabulary:
        issues.append(vocabulary)

    seen: dict[str, int] = {}
    for case in case_list:
        case_id = str(case.get("id") or "")
        seen[case_id] = seen.get(case_id, 0) + 1
    duplicates = [case_id for case_id, count in seen.items() if count > 1]
    if duplicates:
        issues.append({
            "kind": "testcase_duplicate_id",
            "severity": "blocking",
            "message": "用例 ID 重复，下游工具无法唯一定位",
            "items": duplicates,
        })

    negative = sum(
        1 for case in case_list if str(case.get("scenarioType") or "") in ("negative", "boundary")
    )
    ratio = _ratio(negative, total)
    if total and ratio < float(config["testcaseNegativeRatio"]):
        issues.append({
            "kind": "testcase_negative_ratio",
            "severity": "blocking",
            "message": "负向 + 边界用例占比过低（旧项目红线 ≥ 20%）",
            "items": [f"{negative}/{total} = {ratio}（阈值 {config['testcaseNegativeRatio']}）"],
        })

    # 未确认口径不得伪装成正式用例：要么标 pending_confirmation 并挂澄清项，要么改口径。
    bad_pending: list[str] = []
    assumption_unmarked: list[str] = []
    for case in case_list:
        case_id = str(case.get("id") or "")
        confidence = str(case.get("confidence") or "")
        if confidence and confidence not in ("confirmed", "pending_confirmation"):
            bad_pending.append(f"{case_id}: confidence={confidence!r} 不在 confirmed / pending_confirmation")
        elif confidence == "pending_confirmation" and not (case.get("pendingClarificationIds") or []):
            bad_pending.append(f"{case_id}: 标了 pending_confirmation 却没有 pendingClarificationIds")
        if "假设" in str(case.get("expectedResult") or "") and confidence != "pending_confirmation":
            assumption_unmarked.append(f"{case_id}: expectedResult 含「假设」但 confidence≠pending_confirmation")
    if bad_pending:
        issues.append({
            "kind": "testcase_pending_declaration",
            "severity": "blocking",
            "message": "待确认用例声明不完整",
            "items": bad_pending,
        })
    if assumption_unmarked:
        issues.append({
            "kind": "testcase_assumption_unmarked",
            "severity": "blocking",
            "message": "用例预期依赖假设，但没有标记为待确认用例",
            "items": assumption_unmarked,
        })

    limiting = [
        text
        for acceptance in acceptance_by_asset.values()
        for text in acceptance
        if any(term in text for term in LIMITING_TERMS)
    ]
    has_negative = any(
        str(case.get("scenarioType") or "") == "negative" for case in case_list
    )
    if limiting and not has_negative:
        issues.append({
            "kind": "testcase_limiting_inverse",
            "severity": "blocking",
            "message": "验收标准含限定词，但没有负向（逆否）用例",
            "items": [f"限定词验收 {len(limiting)} 条，负向用例 0 条"],
        })

    if not summary_text.strip():
        issues.append({
            "kind": "testcase_summary_missing",
            "severity": "blocking",
            "message": "缺少测试用例设计汇总（主交付件）",
            "items": ["testcase/测试用例设计汇总.md 缺失"],
        })
    else:
        missing_chapters = [
            name
            for name, aliases in SUMMARY_CHAPTERS.items()
            if not any(alias in summary_text for alias in aliases)
        ]
        if missing_chapters:
            advisories.append({
                "kind": "testcase_summary_chapters",
                "severity": "advisory",
                "message": "汇总缺少推荐章节",
                "items": missing_chapters,
            })

    missing_preconditions = [
        str(case.get("id"))
        for case in case_list
        if not (case.get("preconditions") or [])
    ]
    if missing_preconditions:
        advisories.append({
            "kind": "testcase_preconditions_missing",
            "severity": "advisory",
            "message": "用例缺少前置条件，可执行性不足（旧项目平均每条 1 条前置）",
            "items": missing_preconditions,
        })

    covered: set[tuple[str, int]] = set()
    confirmed_covered: set[tuple[str, int]] = set()
    for case in case_list:
        index = case.get("acceptanceIndex")
        if isinstance(index, int):
            key = (str(case.get("requirementAssetId") or ""), index)
            covered.add(key)
            if str(case.get("confidence") or "confirmed") != "pending_confirmation":
                confirmed_covered.add(key)
    total_acceptance = sum(len(items) for items in acceptance_by_asset.values())
    coverage = _ratio(len(covered), total_acceptance)
    confirmed_coverage = _ratio(len(confirmed_covered), total_acceptance)
    if total_acceptance and coverage < 1.0:
        advisories.append({
            "kind": "acceptance_coverage",
            "severity": "advisory",
            "message": "并非每条验收标准都有对应用例",
            "items": [f"{len(covered)}/{total_acceptance} = {coverage}"],
        })
    pending_cases = [
        str(case.get("id"))
        for case in case_list
        if str(case.get("confidence") or "confirmed") == "pending_confirmation"
    ]
    if pending_cases:
        advisories.append({
            "kind": "testcase_pending_confirmation",
            "severity": "advisory",
            "message": "存在依赖未确认口径的用例，不计入已确认覆盖",
            "items": [
                f"已确认覆盖 {len(confirmed_covered)}/{total_acceptance} = {confirmed_coverage}",
                *pending_cases,
            ],
        })

    metrics = {
        "testcaseCount": total,
        "negativeRatio": ratio,
        "acceptanceCoverage": coverage,
        "confirmedAcceptanceCoverage": confirmed_coverage,
        "pendingCaseCount": len(pending_cases),
        "acceptanceCount": total_acceptance,
    }
    return {
        "status": "blocked" if issues else "ready",
        "blocked": bool(issues),
        "skipped": False,
        "metrics": metrics,
        "issues": issues,
        "advisories": advisories,
    }


def _load_yaml(path: Path) -> dict[str, Any]:
    payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return payload if isinstance(payload, dict) else {}


def _requirement_assets(req_dir: Path) -> list[dict[str, Any]]:
    base = req_dir / "requirement"
    if not base.is_dir():
        return []
    return [
        payload
        for payload in (_load_yaml(path) for path in sorted(base.glob("*.yaml")))
        if str(payload.get("id") or "").startswith("asset-req-")
    ]


def _cases(req_dir: Path) -> list[dict[str, Any]]:
    base = req_dir / "testcase"
    if not base.is_dir():
        return []
    return [
        payload
        for payload in (_load_yaml(path) for path in sorted(base.glob("*.yaml")))
        if str(payload.get("id") or "").startswith("asset-tc-")
    ]


def _summary_text(req_dir: Path) -> str:
    base = req_dir / "testcase"
    if not base.is_dir():
        return ""
    chunks: list[str] = []
    for path in sorted(base.glob("*.md")):
        try:
            chunks.append(path.read_text(encoding="utf-8"))
        except OSError:
            continue
    return "\n".join(chunks)


def evaluate_requirement_dir(req_dir: Path | str) -> dict[str, Any]:
    """对需求目录跑用例门禁；目录内没有用例时跳过（工具① 单独使用场景）。"""
    root = Path(req_dir)
    return evaluate_testcases(
        cases=_cases(root),
        requirement_assets=_requirement_assets(root),
        summary_text=_summary_text(root),
        gate_config=load_gate_config(),
    )
