"""工具④（代码完成度评审）的只读质量门禁。

确定性部分只判"评审是否做完、结论是否自洽"，语义判断（verdict 是否准确）
不设阻断，只在证据与结论矛盾时给出告警。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable

import yaml


VERDICTS = ("pass", "risk", "gap", "not-covered")
GATE_DEFAULTS: dict[str, Any] = {"minReviewSummaryLength": 30}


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


def evaluate_reviews(
    *,
    reviews: Iterable[dict[str, Any]],
    summary_text: str,
    gate_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    config = {**GATE_DEFAULTS, **(gate_config or {})}
    review_list = [item for item in reviews if isinstance(item, dict)]
    if not review_list:
        return {
            "status": "ready",
            "blocked": False,
            "skipped": True,
            "metrics": {"reviewCount": 0},
            "issues": [],
            "advisories": [],
        }

    issues: list[dict[str, Any]] = []
    advisories: list[dict[str, Any]] = []

    draft: list[str] = []
    for review in review_list:
        review_id = str(review.get("id") or "")
        if str(review.get("analysisStatus") or "") == "draft":
            draft.append(f"{review_id}: analysisStatus=draft")
            continue
        if not (review.get("findings") or []):
            draft.append(f"{review_id}: findings 为空")
        if not str(review.get("summary") or "").strip():
            draft.append(f"{review_id}: summary 为空")
    if not summary_text.strip():
        draft.append("review/完成度评审汇总.md 缺失")
    if draft:
        issues.append({
            "kind": "review_draft_residue",
            "severity": "blocking",
            "message": "评审仍为骨架：状态未推进，或 findings/summary 缺失",
            "items": draft,
        })

    invalid: list[str] = []
    pass_without_path: list[str] = []
    missing_issue: list[str] = []
    contradictions: list[str] = []
    suggestions_missing: list[str] = []
    no_coverage: list[str] = []

    for review in review_list:
        review_id = str(review.get("id") or "")
        expected_ids = [str(item) for item in review.get("testcaseIds") or []]
        evidence = {
            str(item.get("testcaseId")): item
            for item in review.get("searchEvidence") or []
            if isinstance(item, dict)
        }
        reviewed = set()
        for finding in review.get("findings") or []:
            if not isinstance(finding, dict):
                continue
            case_id = str(finding.get("testcaseId") or "")
            reviewed.add(case_id)
            verdict = str(finding.get("verdict") or "")
            if verdict not in VERDICTS:
                invalid.append(f"{review_id}/{case_id}: verdict={verdict!r}")
                continue
            if verdict == "pass" and not (finding.get("codePath") or []):
                pass_without_path.append(f"{review_id}/{case_id}")
            if verdict in ("risk", "gap") and not (finding.get("issues") or []):
                missing_issue.append(f"{review_id}/{case_id}: {verdict} 缺 issues")
            if verdict == "not-covered" and (evidence.get(case_id) or {}).get("hits"):
                contradictions.append(
                    f"{review_id}/{case_id}: 检索到候选位置却判 not-covered"
                )
        missing = [item for item in expected_ids if item not in reviewed]
        if missing:
            no_coverage.append(f"{review_id}: 未评审 {len(missing)} 条（{', '.join(missing[:5])}）")
        risky = [
            finding
            for finding in review.get("findings") or []
            if isinstance(finding, dict) and finding.get("verdict") in ("risk", "gap")
        ]
        if risky and not (review.get("supplementalTestSuggestions") or []):
            suggestions_missing.append(f"{review_id}: 存在 risk/gap 但无补充建议")

    if invalid:
        issues.append({
            "kind": "review_verdict_invalid",
            "severity": "blocking",
            "message": "verdict 不在 pass/risk/gap/not-covered 之内",
            "items": invalid,
        })
    if pass_without_path:
        issues.append({
            "kind": "review_pass_without_codepath",
            "severity": "blocking",
            "message": "判 pass 却没有代码路径证据",
            "items": pass_without_path,
        })
    if missing_issue:
        issues.append({
            "kind": "review_issue_missing",
            "severity": "blocking",
            "message": "risk/gap 结论缺少问题说明",
            "items": missing_issue,
        })
    if no_coverage:
        issues.append({
            "kind": "review_testcase_coverage",
            "severity": "blocking",
            "message": "并非每条待评审用例都有结论",
            "items": no_coverage,
        })
    if contradictions:
        advisories.append({
            "kind": "review_evidence_contradiction",
            "severity": "advisory",
            "message": "检索证据与结论方向相反，需人工复核",
            "items": contradictions,
        })
    if suggestions_missing:
        advisories.append({
            "kind": "review_suggestions_missing",
            "severity": "advisory",
            "message": "存在风险或缺口但未给补充测试建议",
            "items": suggestions_missing,
        })

    summary_text_all = "\n".join(
        str(review.get("summary") or "") for review in review_list
    )
    if summary_text_all.strip() and len(summary_text_all.strip()) < int(
        config["minReviewSummaryLength"]
    ):
        advisories.append({
            "kind": "review_summary_thin",
            "severity": "advisory",
            "message": "整体评审结论过短",
            "items": [summary_text_all.strip()[:60]],
        })

    metrics = {
        "reviewCount": len(review_list),
        "findingCount": sum(len(item.get("findings") or []) for item in review_list),
        "passCount": sum(
            1
            for item in review_list
            for finding in item.get("findings") or []
            if isinstance(finding, dict) and finding.get("verdict") == "pass"
        ),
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


def _reviews(req_dir: Path) -> list[dict[str, Any]]:
    base = req_dir / "review"
    if not base.is_dir():
        return []
    return [
        payload
        for payload in (_load_yaml(path) for path in sorted(base.glob("*.yaml")))
        if str(payload.get("type") or "") == "completeness_review"
    ]


def _summary_text(req_dir: Path) -> str:
    base = req_dir / "review"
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
    root = Path(req_dir)
    return evaluate_reviews(
        reviews=_reviews(root),
        summary_text=_summary_text(root),
        gate_config=load_gate_config(),
    )
