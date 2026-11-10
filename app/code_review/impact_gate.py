"""工具③（代码评审 / 变更影响）的只读质量门禁。

阻断项只判「评审是否做完、是否退化成模板」；判定本身是否准确属语义判断，
不设阻断，只在证据与结论脱节时告警。
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Iterable

import yaml


GATE_DEFAULTS: dict[str, Any] = {"minImpactSummaryLength": 30}
# 分析器早期版本直接把这些模板话术写进 risks；出现即视为未做真实判断。
RISK_BOILERPLATE = {
    "订单或支付链路发生变化",
    "配置或开关行为发生变化",
    "静态分析未识别到已登记高风险信号",
}
LOGIC_PLACEHOLDER_RE = re.compile(r"包含\s*\d+\s*个可识别函数")


def load_gate_config(root: Path | None = None) -> dict[str, Any]:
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


def evaluate_impacts(
    *,
    impacts: Iterable[dict[str, Any]],
    summary_text: str,
    gate_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    config = {**GATE_DEFAULTS, **(gate_config or {})}
    impact_list = [item for item in impacts if isinstance(item, dict)]
    if not impact_list:
        return {
            "status": "ready",
            "blocked": False,
            "skipped": True,
            "metrics": {"impactCount": 0},
            "issues": [],
            "advisories": [],
        }

    issues: list[dict[str, Any]] = []
    advisories: list[dict[str, Any]] = []

    draft: list[str] = []
    for impact in impact_list:
        impact_id = str(impact.get("id") or "")
        if str(impact.get("analysisStatus") or "") == "draft":
            draft.append(f"{impact_id}: analysisStatus=draft")
            continue
        if not (impact.get("changes") or []):
            draft.append(f"{impact_id}: changes 为空")
        if not str(impact.get("summary") or "").strip():
            draft.append(f"{impact_id}: summary 为空")
    if not summary_text.strip():
        draft.append("review/代码评审汇总.md 缺失")
    if draft:
        issues.append({
            "kind": "impact_draft_residue",
            "severity": "blocking",
            "message": "代码评审仍为骨架：状态未推进，或 changes/summary 缺失",
            "items": draft,
        })

    placeholders: list[str] = []
    boilerplate_only: list[str] = []
    affected_missing: list[str] = []
    suggestions_missing: list[str] = []
    uncovered: list[str] = []

    for impact in impact_list:
        impact_id = str(impact.get("id") or "")
        for change in impact.get("changes") or []:
            if not isinstance(change, dict):
                continue
            logic = str(change.get("logic") or "").strip()
            if not logic or LOGIC_PLACEHOLDER_RE.search(logic):
                placeholders.append(f"{impact_id}/{change.get('area')}: {logic[:40]}")
        risks = [item for item in impact.get("risks") or [] if isinstance(item, dict)]
        if risks and all(str(item.get("risk") or "") in RISK_BOILERPLATE for item in risks):
            boilerplate_only.append(impact_id)
        if not (impact.get("affected") or []):
            affected_missing.append(impact_id)
        if not (impact.get("testSuggestions") or []):
            suggestions_missing.append(impact_id)
        evidence_files = {
            str(item.get("file"))
            for item in impact.get("diffEvidence") or []
            if isinstance(item, dict)
        }
        covered_files = {
            str(path)
            for change in impact.get("changes") or []
            if isinstance(change, dict)
            for path in change.get("files") or []
        }
        missing = sorted(evidence_files - covered_files)
        if missing:
            uncovered.append(f"{impact_id}: 未纳入变更范围 {', '.join(missing[:3])}")

    if placeholders:
        issues.append({
            "kind": "impact_logic_placeholder",
            "severity": "blocking",
            "message": "changes[].logic 是占位描述，没有说明改了什么",
            "items": placeholders,
        })
    if boilerplate_only:
        issues.append({
            "kind": "impact_risk_boilerplate",
            "severity": "blocking",
            "message": "风险全部是模板话术，没有结合本次差异作判断",
            "items": boilerplate_only,
        })
    if affected_missing:
        issues.append({
            "kind": "impact_affected_missing",
            "severity": "blocking",
            "message": "缺少受影响业务入口",
            "items": affected_missing,
        })
    if suggestions_missing:
        issues.append({
            "kind": "impact_suggestion_missing",
            "severity": "blocking",
            "message": "缺少测试建议",
            "items": suggestions_missing,
        })
    if uncovered:
        advisories.append({
            "kind": "impact_file_uncovered",
            "severity": "advisory",
            "message": "部分变更文件未纳入 changes[].files",
            "items": uncovered,
        })

    summary_all = "\n".join(str(item.get("summary") or "") for item in impact_list).strip()
    if summary_all and len(summary_all) < int(config["minImpactSummaryLength"]):
        advisories.append({
            "kind": "impact_summary_thin",
            "severity": "advisory",
            "message": "整体影响结论过短",
            "items": [summary_all[:60]],
        })

    metrics = {
        "impactCount": len(impact_list),
        "changeCount": sum(len(item.get("changes") or []) for item in impact_list),
        "riskCount": sum(len(item.get("risks") or []) for item in impact_list),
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


def _impacts(req_dir: Path) -> list[dict[str, Any]]:
    base = req_dir / "review"
    if not base.is_dir():
        return []
    return [
        payload
        for payload in (_load_yaml(path) for path in sorted(base.glob("*.yaml")))
        if str(payload.get("type") or "") == "code_review"
    ]


def _summary_text(req_dir: Path) -> str:
    base = req_dir / "review"
    if not base.is_dir():
        return ""
    chunks: list[str] = []
    for path in sorted(base.glob("*代码评审*.md")):
        try:
            chunks.append(path.read_text(encoding="utf-8"))
        except OSError:
            continue
    return "\n".join(chunks)


def evaluate_requirement_dir(req_dir: Path | str) -> dict[str, Any]:
    root = Path(req_dir)
    return evaluate_impacts(
        impacts=_impacts(root),
        summary_text=_summary_text(root),
        gate_config=load_gate_config(),
    )
