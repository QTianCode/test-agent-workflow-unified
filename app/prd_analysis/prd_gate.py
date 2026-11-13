"""Read-only semantic completeness gates for PRD analysis delivery."""
from __future__ import annotations

import argparse
import importlib
import json
import re
import sys
from pathlib import Path
from typing import Any, Iterable

import yaml


_MODULE_DIR = Path(__file__).resolve().parent
ASSET_ID_PREFIXES = ("REQ-", "UI-", "asset-")
_SECTION_SPLIT_RE = re.compile(r"[；;、,，]")
_BRANCH_RE = re.compile(r"(\d+)\s*个[^，。；;\n]*(分支|枚举)")

GATE_DEFAULTS: dict[str, Any] = {
    "anchoringThreshold": 0.8,
    "minOpenQuestions": 3,
    "claimIdPattern": r"C-\d{3,}",
}
AUTHORING_MODES = ("agent", "legacy")
# 新写作流程的状态机；其余值（含迁移期遗留的 needs_agent_review）一律视为存量。
AUTHORING_STATUSES = ("draft", "agent_authored", "validated")


def load_gate_config(root: Path | None = None) -> dict[str, Any]:
    """读 ``config.yaml`` 的 ``qualityGate`` 段；缺失或损坏时返回默认值。"""
    config = dict(GATE_DEFAULTS)
    base = Path(root) if root is not None else _MODULE_DIR.parents[1]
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

# SKILL.md「人读 MD 推荐章节」的校对契约：任一别名出现即视为该章节存在。
REQUIRED_SUMMARY_CHAPTERS = {
    "需求背景": ("需求背景", "背景", "目标"),
    "核心功能": ("核心功能", "功能", "入口条件", "资产地图"),
    "交互流程": ("交互流程", "流程"),
    "数据设计": ("数据设计", "数据字段", "字段"),
    "异常场景": ("异常场景", "异常", "边界", "降级"),
    "验收标准": ("验收标准", "验收"),
    "技术风险": ("技术风险", "风险"),
    "待确认": ("待确认",),
}


def _ratio(covered: int, total: int) -> float:
    return 1.0 if total == 0 else round(covered / total, 4)


def normalize_page_name(value: Any) -> str:
    """Fold page naming differences (``_``/``/``/``.html``/空格）用于映射比对。"""
    text = str(value or "").strip()
    if text.lower().endswith(".html"):
        text = text[:-5]
    text = text.replace("_", " ").replace("/", " ").replace("\\", " ")
    return re.sub(r"\s+", " ", text).strip()


DRAFT_MARKERS = ("DRAFT", "TODO", "待 Agent", "待Agent")


def _requirement_assets(asset_list: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [item for item in asset_list if item.get("type") == "requirement"] or asset_list


def _draft_residue_issue(
    requirement_assets: list[dict[str, Any]], summary_text: str
) -> dict[str, Any] | None:
    items = [
        str(asset.get("id"))
        for asset in requirement_assets
        if str(asset.get("analysisStatus") or "") == "draft"
    ]
    if not summary_text.strip():
        items.append("requirement/需求分析汇总.md 缺失")
    else:
        markers = [marker for marker in DRAFT_MARKERS if marker in summary_text]
        if markers:
            items.append("终稿仍含草稿标记：" + "、".join(markers))
    if not items:
        return None
    return {
        "kind": "draft_residue",
        "severity": "blocking",
        "message": "工具① 未完成：资产仍为 draft，或终稿缺失/含草稿标记",
        "items": items,
    }


def _acceptance_empty_issue(
    requirement_assets: list[dict[str, Any]]
) -> dict[str, Any] | None:
    items = [
        str(asset.get("id"))
        for asset in requirement_assets
        if not (asset.get("acceptance") or [])
    ]
    if not items:
        return None
    return {
        "kind": "acceptance_empty",
        "severity": "blocking",
        "message": "requirement 资产缺少验收标准（acceptance 为空）",
        "items": items,
    }


_FENCE = "```"
# 不承载业务结论的章节：只需要记账，不要求 claim 锚定。
NON_CONCLUSION_SECTIONS = ("页面与资产", "证据边界", "可用 claim ID")


def _conclusion_lines(summary_text: str) -> list[str]:
    """挑出终稿里承载结论的行：列表项与表格行，跳过标题/代码块/分隔行与记账章节。"""
    lines: list[str] = []
    in_fence = False
    section = ""
    for raw in summary_text.splitlines():
        line = raw.strip()
        if line.startswith(_FENCE):
            in_fence = not in_fence
            continue
        if in_fence or not line:
            continue
        if line.startswith("#"):
            if not line.startswith("## ") or line.startswith("### "):
                continue
            section = line[3:].strip()
            continue
        if any(name in section for name in NON_CONCLUSION_SECTIONS):
            continue
        if set(line) <= {"|", "-", ":", " "}:
            continue
        if line.startswith(("- ", "* ", "|")):
            lines.append(line)
    return lines


def _anchoring_checks(
    requirement_assets: list[dict[str, Any]],
    summary_text: str,
    claim_ids: set[str],
    config: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    pattern = re.compile(str(config["claimIdPattern"]))
    lines = _conclusion_lines(summary_text)
    referenced: set[str] = set()
    anchored = 0
    for line in lines:
        found = {match.group(0) for match in pattern.finditer(line)}
        if found:
            anchored += 1
            referenced |= found
    total = len(lines)
    coverage = round(anchored / total, 4) if total else 1.0

    issues: list[dict[str, Any]] = []
    unknown = sorted(referenced - claim_ids)
    if unknown:
        issues.append({
            "kind": "unknown_claim_ref",
            "severity": "blocking",
            "message": "结论引用了不存在的 claim ID（疑似编造证据）",
            "items": unknown,
        })

    arity = [
        str(asset.get("id"))
        for asset in requirement_assets
        if (asset.get("acceptanceRefs") or [])
        and len(asset["acceptanceRefs"]) != len(asset.get("acceptance") or [])
    ]
    if arity:
        issues.append({
            "kind": "anchor_arity",
            "severity": "blocking",
            "message": "acceptanceRefs 与 acceptance 长度不一致，锚定无法按索引对齐",
            "items": arity,
        })

    if total and coverage < float(config["anchoringThreshold"]):
        issues.append({
            "kind": "anchoring_coverage",
            "severity": "blocking",
            "message": "终稿结论行缺少 claim 锚定",
            "items": [f"{anchored}/{total} 行带锚定（阈值 {config['anchoringThreshold']}）"],
        })

    metrics = {
        "anchoringCoverage": coverage,
        "conclusionLines": total,
        "anchoredLines": anchored,
    }
    return issues, metrics


_ROLE_WORDS = (
    "应", "必须", "不得", "需", "展示", "进入",
    "生成", "触发", "校验", "返回", "禁止", "仅",
)
_DATE_PREFIX_RE = re.compile(r"^\d{4}\.\d{2}\.\d{2}")


def is_fragment_conclusion(text: str) -> bool:
    """判定一条结论是否为原文碎片（UI 标签/短词/示例日期/无判定词）。"""
    value = str(text or "").strip()
    if not value:
        return True
    if len(value) <= 6:
        return True
    if "【" in value or "》" in value:
        return True
    has_role = any(word in value for word in _ROLE_WORDS)
    if _DATE_PREFIX_RE.match(value) and not has_role:
        return True
    return not has_role


def _fragment_issue(
    requirement_assets: list[dict[str, Any]], claim_text_set: set[str]
) -> dict[str, Any] | None:
    items: list[str] = []
    for asset in requirement_assets:
        asset_id = str(asset.get("id"))
        for text in asset.get("acceptance") or []:
            if is_fragment_conclusion(text):
                items.append(f"{asset_id}/acceptance: {text}")
            elif text in claim_text_set:
                items.append(f"{asset_id}/acceptance: 原文搬运「{text}」")
        for scenario in asset.get("scenarios") or []:
            description = str(scenario.get("description") or "")
            if is_fragment_conclusion(description):
                items.append(f"{asset_id}/scenarios: {description}")
            elif description in claim_text_set:
                items.append(f"{asset_id}/scenarios: 原文搬运「{description}」")
    if not items:
        return None
    return {
        "kind": "fragment_in_conclusion",
        "severity": "blocking",
        "message": "结论层出现原文碎片或原文搬运，需改写为可判定断言",
        "items": items,
    }


_SCENARIO_TYPES = ("functional", "negative", "boundary", "degradation")

# 原型示例值：金额、日期、长单号、手机号。出现在 acceptance 里即视为「示例当规则」。
_EXAMPLE_PATTERNS = (
    (re.compile(r"¥\s?\d"), "原型金额示例"),
    (re.compile(r"20\d{2}\s?[.\-/年]\s?\d{1,2}\s?[.\-/月]\s?\d{1,2}"), "原型日期示例"),
    (re.compile(r"(?<!\d)\d{12,}(?!\d)"), "原型单号示例"),
    (re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)"), "手机号示例"),
)
_ASSUMPTION_MARKERS = ("假设", "待确认", "未确认", "推测", "暂定")
VALID_ACCEPTANCE_TYPES = ("fact", "confirmed")


def _acceptance_hygiene(requirement_assets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """验收标准卫生检查：类型门（只允许 fact/confirmed）、示例值、假设混入。"""
    type_arity: list[str] = []
    bad_types: list[str] = []
    assumed: list[str] = []
    examples: list[str] = []
    for asset in requirement_assets:
        asset_id = str(asset.get("id"))
        acceptance = [str(item) for item in asset.get("acceptance") or [] if isinstance(item, str)]
        types = asset.get("acceptanceTypes")
        if types and acceptance:
            if len(types) != len(acceptance):
                type_arity.append(f"{asset_id}: acceptanceTypes {len(types)} 条 vs acceptance {len(acceptance)} 条")
            for index, value in enumerate(types):
                if str(value) not in VALID_ACCEPTANCE_TYPES:
                    bad_types.append(f"{asset_id}/acceptance[{index}]: {value}")
        for index, text in enumerate(acceptance):
            hit = [label for pattern, label in _EXAMPLE_PATTERNS if pattern.search(text)]
            if hit:
                examples.append(f"{asset_id}/acceptance[{index}]: {hit[0]}「{text[:30]}」")
            marker = [word for word in _ASSUMPTION_MARKERS if word in text]
            if marker:
                assumed.append(f"{asset_id}/acceptance[{index}]: 含「{marker[0]}」")

    issues: list[dict[str, Any]] = []
    if type_arity:
        issues.append({
            "kind": "acceptance_types_arity",
            "severity": "blocking",
            "message": "acceptanceTypes 与 acceptance 长度不一致，类型门无法按索引对齐",
            "items": type_arity,
        })
    if bad_types:
        issues.append({
            "kind": "acceptance_type_not_confirmable",
            "severity": "blocking",
            "message": "验收标准只允许 fact 或 confirmed；inference/assumption/pending_confirmation 不得进入验收",
            "items": bad_types,
        })
    if assumed:
        issues.append({
            "kind": "assumption_in_acceptance",
            "severity": "blocking",
            "message": "验收标准里出现假设/待确认措辞，未确认口径不得写成验收",
            "items": assumed,
        })
    if examples:
        issues.append({
            "kind": "example_value_as_rule",
            "severity": "blocking",
            "message": "原型示例值被写成业务规则（金额、日期、单号、手机号）",
            "items": examples,
        })
    return issues


def _closure_issues(
    conflicts: list[dict[str, Any]], clarifications: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """未解决冲突阻断；澄清清单做结构与假设一致性检查。"""
    issues: list[dict[str, Any]] = []
    advisories: list[dict[str, Any]] = []

    open_conflicts = [item for item in conflicts if str(item.get("status") or "open") == "open"]
    if open_conflicts:
        issues.append({
            "kind": "unresolved_conflicts",
            "severity": "blocking",
            "message": "存在未解决冲突（open），冲突未关不得交付需求",
            "items": [
                f"{item.get('conflictId')}: {item.get('kind')} —— {item.get('reason') or ''}"
                for item in open_conflicts
            ],
        })

    if clarifications:
        bad_status = [
            f"{item.get('id')}: {item.get('status')}"
            for item in clarifications
            if str(item.get("status")) not in ("open", "confirmed", "ignored", "superseded")
        ]
        if bad_status:
            issues.append({
                "kind": "clarification_bad_status",
                "severity": "blocking",
                "message": "澄清项状态不合法",
                "items": bad_status,
            })
        without_evidence = [
            str(item.get("id"))
            for item in clarifications
            if str(item.get("status")) == "open" and not item.get("evidence")
        ]
        if without_evidence:
            advisories.append({
                "kind": "clarification_without_evidence",
                "severity": "advisory",
                "message": "未确认的澄清项没有挂原始证据，产品无法据此判断",
                "items": without_evidence,
            })
        suggested = [
            str(item.get("id"))
            for item in clarifications
            if str(item.get("status")) == "open" and not item.get("writebackTarget")
        ]
        if suggested:
            advisories.append({
                "kind": "clarification_without_writeback",
                "severity": "advisory",
                "message": "未确认的澄清项没有回写位置，确认后容易漏改",
                "items": suggested,
            })
    return issues, advisories



def _authoring_advisories(
    requirement_assets: list[dict[str, Any]], config: dict[str, Any]
) -> list[dict[str, Any]]:
    advisories: list[dict[str, Any]] = []

    thin = [
        str(asset.get("id"))
        for asset in requirement_assets
        if len(asset.get("openQuestions") or []) < int(config["minOpenQuestions"])
    ]
    if thin:
        advisories.append({
            "kind": "open_questions_thin",
            "severity": "advisory",
            "message": f"待确认项少于 {config['minOpenQuestions']} 条，可能漏审未写清的规则",
            "items": thin,
        })

    unbalanced: list[str] = []
    for asset in requirement_assets:
        asset_id = str(asset.get("id"))
        scenarios = [
            item for item in asset.get("scenarios") or [] if isinstance(item, dict)
        ]
        declared = {str(item.get("type") or "") for item in scenarios}
        missing = [name for name in _SCENARIO_TYPES if name not in declared]
        if missing:
            unbalanced.append(f"{asset_id}: 缺少场景类型 {', '.join(missing)}")
        acceptance = {str(item) for item in asset.get("acceptance") or []}
        duplicated = [
            str(item.get("description"))
            for item in scenarios
            if str(item.get("description") or "") in acceptance
        ]
        if duplicated:
            unbalanced.append(f"{asset_id}: 场景与验收标准完全重复 {len(duplicated)} 条")
    if unbalanced:
        advisories.append({
            "kind": "scenario_balance",
            "severity": "advisory",
            "message": "场景矩阵覆盖不足或缺少归纳（仅搬运验收标准）",
            "items": unbalanced,
        })

    return advisories


def evaluate_quality(
    *,
    pages: Iterable[str],
    mapped_pages: Iterable[str],
    assets: Iterable[dict[str, Any]],
    summary_text: str,
    claims: Iterable[dict[str, Any]],
    gate_config: dict[str, Any] | None = None,
    authoring_mode: str = "legacy",
    conflicts: Iterable[dict[str, Any]] = (),
    clarifications: Iterable[dict[str, Any]] = (),
) -> dict[str, Any]:
    """Evaluate page mapping, evidence references and summary completeness.

    ``issues`` 只装阻断项，保持既有契约；非阻断的观察项放在 ``advisories``。
    """
    config = {**GATE_DEFAULTS, **(gate_config or {})}
    mode = authoring_mode if authoring_mode in AUTHORING_MODES else "legacy"
    page_set = {str(item) for item in pages if str(item)}
    mapped_set = {str(item) for item in mapped_pages if str(item)}
    asset_list = [item for item in assets if isinstance(item, dict)]
    claim_list = [item for item in claims if isinstance(item, dict)]
    claim_by_id = {str(item.get("id")): item for item in claim_list if item.get("id")}
    issues: list[dict[str, Any]] = []
    advisories: list[dict[str, Any]] = []

    # 抓取/归一化失败不得被静默降级：有资产要交付，却既无页面清单也无事实 claim。
    if asset_list and not page_set and not claim_list:
        issues.append({
            "kind": "source_missing",
            "severity": "blocking",
            "message": "存在待交付资产，但没有页面清单也没有可审计事实 claim（镜像/归一化缺失）",
            "items": sorted(str(item.get("id")) for item in asset_list if item.get("id")),
        })

    missing_pages = sorted(page_set - mapped_set)
    if missing_pages:
        issues.append({
            "kind": "page_coverage",
            "severity": "blocking",
            "message": "存在未映射到 REQ/UI 的 PRD 页面",
            "items": missing_pages,
        })

    missing_evidence = []
    missing_summary = []
    missing_asset_source = []
    broken_item_evidence = []
    advisory_unsourced = []
    for asset in asset_list:
        asset_id = str(asset.get("id") or "")
        if asset_id and asset_id not in summary_text:
            missing_summary.append(asset_id)
        for claim_id in asset.get("claims") or []:
            claim = claim_by_id.get(str(claim_id))
            evidence = claim.get("evidence") if claim else None
            if not evidence or not any(
                isinstance(item, dict) and item.get("source") for item in evidence
            ):
                missing_evidence.append({"assetId": asset_id, "claimId": str(claim_id)})

        # acceptance / fields / UI 元素的 sourceRef 溯源（数据缺失时跳过，保持向后兼容）
        fact_items = asset.get("factItems")
        if not isinstance(fact_items, list):
            continue
        source_refs = [str(ref) for ref in (asset.get("sourceRefs") or []) if ref]
        if fact_items and not source_refs:
            missing_asset_source.append(asset_id)
        for item in fact_items:
            evidence = item.get("evidence") or []
            if evidence and not any(
                isinstance(entry, dict) and entry.get("source") for entry in evidence
            ):
                broken_item_evidence.append(
                    f"{asset_id}/{item.get('kind')}[{item.get('index')}]"
                )
        if (
            asset.get("hasFactDeclarations")
            and not (asset.get("claims") or [])
            and not any(item.get("evidence") for item in fact_items)
        ):
            advisory_unsourced.append(asset_id)

    if missing_evidence:
        issues.append({
            "kind": "evidence_coverage",
            "severity": "blocking",
            "message": "事实型资产存在缺少 sourceRef 的 claim",
            "items": missing_evidence,
        })
    if missing_asset_source:
        issues.append({
            "kind": "asset_source_missing",
            "severity": "blocking",
            "message": "资产声明了 acceptance/fields/elements，但缺少资产级 source 溯源",
            "items": sorted(set(missing_asset_source)),
        })
    if broken_item_evidence:
        issues.append({
            "kind": "item_evidence_broken",
            "severity": "blocking",
            "message": "元素级 evidence 缺少 source",
            "items": sorted(set(broken_item_evidence)),
        })
    if missing_summary:
        issues.append({
            "kind": "summary_completeness",
            "severity": "blocking",
            "message": "汇总 Markdown 未覆盖全部资产 ID",
            "items": sorted(missing_summary),
        })

    authoring_issues: list[dict[str, Any]] = []
    authoring_metrics: dict[str, Any] = {}
    req_assets = _requirement_assets(asset_list)
    if req_assets:
        for finder in (
            lambda: _draft_residue_issue(req_assets, summary_text),
            lambda: _acceptance_empty_issue(req_assets),
        ):
            found = finder()
            if found:
                authoring_issues.append(found)
        claim_id_set = {str(item.get("id")) for item in claim_list if item.get("id")}
        anchoring_issues, authoring_metrics = _anchoring_checks(
            req_assets, summary_text, claim_id_set, config
        )
        authoring_issues.extend(anchoring_issues)
        claim_text_set = {str(item.get("text")) for item in claim_list if item.get("text")}
        fragment = _fragment_issue(req_assets, claim_text_set)
        if fragment:
            authoring_issues.append(fragment)

        advisories.extend(_authoring_advisories(req_assets, config))
        authoring_issues.extend(_acceptance_hygiene(req_assets))
        if mode == "agent":
            issues.extend(authoring_issues)
        else:
            # 存量目录：同样审查，但不阻断交付（规格 §5.4）。
            advisories.extend(
                {**issue, "severity": "advisory"} for issue in authoring_issues
            )

    closure_issues, closure_advisories = _closure_issues(
        [item for item in conflicts if isinstance(item, dict)],
        [item for item in clarifications if isinstance(item, dict)],
    )
    if mode == "agent":
        issues.extend(closure_issues)
    else:
        advisories.extend({**item, "severity": "advisory"} for item in closure_issues)
    advisories.extend(closure_advisories)

    if advisory_unsourced:
        advisories.append({
            "kind": "evidence_advisory",
            "severity": "advisory",
            "message": "acceptance/fields 无 claim 层也无元素级 evidence，溯源仅靠资产级 source",
            "items": sorted(set(advisory_unsourced)),
        })
    if summary_text:
        missing_chapters = [
            name for name, aliases in REQUIRED_SUMMARY_CHAPTERS.items()
            if not any(alias in summary_text for alias in aliases)
        ]
        if missing_chapters:
            advisories.append({
                "kind": "summary_chapters",
                "severity": "advisory",
                "message": "汇总 MD 缺少推荐章节（advisory，连续两轮无误报后转阻断）",
                "items": missing_chapters,
            })

    covered_pages = len(page_set & mapped_set)
    metrics = {
        "pageCoverage": _ratio(covered_pages, len(page_set)),
        "assetCount": len(asset_list),
        "claimCount": len(claim_list),
        "missingSourceRefCount": len(missing_evidence) + len(broken_item_evidence),
        "missingSummaryAssetCount": len(missing_summary),
        "unresolvedConflictCount": sum(
            1 for item in conflicts if str(item.get("status") or "open") == "open"
        ),
        "openClarificationCount": sum(
            1 for item in clarifications if str(item.get("status")) == "open"
        ),
        **authoring_metrics,
    }
    return {
        "status": "blocked" if issues else "ready",
        "blocking": bool(issues),
        "metrics": metrics,
        "issues": issues,
        "advisories": advisories,
    }


def _load_yaml_mapping(path: Path) -> dict[str, Any] | None:
    try:
        payload = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        return None
    return payload if isinstance(payload, dict) else None


def _pages_from_pages_yaml(req_dir: Path) -> list[str]:
    payload = _load_yaml_mapping(req_dir / "source" / "prd.pages.yaml")
    if payload is None:
        return []
    result: list[str] = []
    for item in payload.get("pages") or []:
        name = item.get("title") or item.get("page") if isinstance(item, dict) else item
        normalized = normalize_page_name(name)
        if normalized and normalized not in result:
            result.append(normalized)
    return result


def _iter_requirement_assets(req_dir: Path) -> list[tuple[Path, dict[str, Any]]]:
    requirement_dir = req_dir / "requirement"
    result: list[tuple[Path, dict[str, Any]]] = []
    if not requirement_dir.exists():
        return result
    for path in sorted(requirement_dir.rglob("*.yaml")):
        payload = _load_yaml_mapping(path)
        if payload is None:
            continue
        if str(payload.get("id") or "").startswith(ASSET_ID_PREFIXES):
            result.append((path, payload))
    return result


def _asset_pages(payload: dict[str, Any]) -> list[str]:
    result: list[str] = []
    page = payload.get("page")
    if isinstance(page, str) and page.strip():
        result.append(normalize_page_name(page))
    source = payload.get("source")
    if isinstance(source, dict):
        section = source.get("section")
        if isinstance(section, str):
            result.extend(normalize_page_name(part) for part in _SECTION_SPLIT_RE.split(section))
        pages = source.get("pages")
        if isinstance(pages, list):
            result.extend(normalize_page_name(item) for item in pages)
    return [item for item in result if item]


def _asset_claims(payload: dict[str, Any]) -> list[dict[str, Any]]:
    claims = payload.get("claims")
    if not isinstance(claims, list):
        return []
    return [item for item in claims if isinstance(item, dict) and item.get("id")]


def _evidence_list(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, dict)]


def _asset_source_refs(payload: dict[str, Any]) -> list[str]:
    """Collect asset-level source anchors used for traceability checks."""
    source = payload.get("source")
    refs: list[str] = []
    if isinstance(source, dict):
        for key in ("path", "section", "image", "indexUrl", "reqId"):
            value = source.get(key)
            if isinstance(value, str) and value.strip():
                refs.append(value.strip())
    elif isinstance(source, str) and source.strip():
        refs.append(source.strip())
    return refs


def _asset_fact_items(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """List fact-bearing declarations (acceptance/fields/elements) with their evidence."""
    items: list[dict[str, Any]] = []
    for index, _value in enumerate(payload.get("acceptance") or []):
        items.append({"kind": "acceptance", "index": index, "evidence": []})
    for index, value in enumerate(payload.get("fields") or []):
        items.append({
            "kind": "fields",
            "index": index,
            "evidence": _evidence_list(value.get("evidence")) if isinstance(value, dict) else [],
        })
    for index, value in enumerate(payload.get("elements") or []):
        items.append({
            "kind": "elements",
            "index": index,
            "evidence": _evidence_list(value.get("evidence")) if isinstance(value, dict) else [],
        })
    return items


def _branch_count(claims: Iterable[dict[str, Any]]) -> int:
    """Count distinct branch/enumeration declarations mentioned in claim text."""
    values = set()
    for claim in claims:
        for match in _BRANCH_RE.finditer(str(claim.get("text") or "")):
            values.add(match.group(0).strip())
    return len(values)


def _fact_claims(req_dir: Path) -> list[dict[str, Any]]:
    try:
        if str(_MODULE_DIR) not in sys.path:
            sys.path.insert(0, str(_MODULE_DIR))
        fact_model = importlib.import_module("fact_model")
    except (ImportError, OSError):
        return []
    try:
        bundle = fact_model.extract_claims(req_dir, visual_results=[])
    except (OSError, ValueError):
        return []
    return [item for item in (bundle.get("claims") or []) if isinstance(item, dict)]


def _summary_text(req_dir: Path) -> str:
    requirement_dir = req_dir / "requirement"
    if not requirement_dir.exists():
        return ""
    chunks = []
    for path in sorted(requirement_dir.glob("*.md")):
        try:
            chunks.append(path.read_text(encoding="utf-8"))
        except OSError:
            continue
    return "\n".join(chunks)


def _manifest_conflicts(req_dir: Path) -> list[dict[str, Any]]:
    payload = _load_yaml_mapping(req_dir / "manifest.yaml") or {}
    fidelity = payload.get("fidelity") if isinstance(payload.get("fidelity"), dict) else {}
    conflicts = fidelity.get("conflicts") or []
    return [dict(item) for item in conflicts if isinstance(item, dict)]


def _clarification_items(req_dir: Path) -> list[dict[str, Any]]:
    path = req_dir / "requirement" / "clarifications.yaml"
    payload = _load_yaml_mapping(path) or {}
    items = payload.get("items") if isinstance(payload, dict) else None
    return [dict(item) for item in (items or []) if isinstance(item, dict)]


def collect_requirement_inputs(req_dir: Path | str) -> dict[str, Any]:
    """Build gate inputs straight from a real requirement directory (no fixture)."""
    root = Path(req_dir)
    pages = _pages_from_pages_yaml(root)
    assets: list[dict[str, Any]] = []
    mapped_pages: list[str] = []
    claims: list[dict[str, Any]] = []
    seen_claim_ids: set[str] = set()

    for _path, payload in _iter_requirement_assets(root):
        asset_id = str(payload.get("id"))
        asset_claims = _asset_claims(payload)
        assets.append({
            "id": asset_id,
            "type": str(payload.get("type") or ""),
            "claims": [str(item.get("id")) for item in asset_claims],
            "sourceRefs": _asset_source_refs(payload),
            "factItems": _asset_fact_items(payload),
            "hasFactDeclarations": bool(payload.get("acceptance") or payload.get("fields")),
            "fieldsCount": len(payload.get("fields") or []),
            "elementsCount": len(payload.get("elements") or []),
            "analysisStatus": str(payload.get("analysisStatus") or ""),
            "acceptanceTypes": [
                str(item) for item in payload.get("acceptanceTypes") or []
            ],
            "acceptance": [
                str(item) for item in payload.get("acceptance") or [] if isinstance(item, str)
            ],
            "acceptanceRefs": [
                [str(ref) for ref in refs]
                for refs in payload.get("acceptanceRefs") or []
                if isinstance(refs, list)
            ],
            "scenarios": [
                item for item in payload.get("scenarios") or [] if isinstance(item, dict)
            ],
            "openQuestions": [str(item) for item in payload.get("openQuestions") or []],
            "riskRationale": [
                str(item)
                for item in ((payload.get("risk") or {}).get("rationale") or [])
            ],
        })
        mapped_pages.extend(_asset_pages(payload))
        for claim in asset_claims:
            claim_id = str(claim.get("id"))
            if claim_id and claim_id not in seen_claim_ids:
                seen_claim_ids.add(claim_id)
                claims.append(claim)

    for claim in _fact_claims(root):
        claim_id = str(claim.get("id") or "")
        if claim_id and claim_id not in seen_claim_ids:
            seen_claim_ids.add(claim_id)
            claims.append(claim)

    authoring_mode = (
        "agent"
        if any(
            str(item.get("analysisStatus") or "") in AUTHORING_STATUSES
            for item in assets
        )
        else "legacy"
    )

    return {
        "reqDir": str(root).replace("\\", "/"),
        "pages": pages,
        "mapped_pages": list(dict.fromkeys(mapped_pages)),
        "assets": assets,
        "claims": claims,
        "summary_text": _summary_text(root),
        "authoring_mode": authoring_mode,
        "conflicts": _manifest_conflicts(root),
        "clarifications": _clarification_items(root),
        "stats": {
            "fields": sum(int(item.get("fieldsCount") or 0) for item in assets),
            "elements": sum(int(item.get("elementsCount") or 0) for item in assets),
            "branches": _branch_count(claims),
        },
    }


def evaluate_requirement_dir(req_dir: Path | str) -> dict[str, Any]:
    """Run the quality gate against a real requirement directory."""
    inputs = collect_requirement_inputs(req_dir)
    return evaluate_quality(
        pages=inputs["pages"],
        mapped_pages=inputs["mapped_pages"],
        assets=inputs["assets"],
        summary_text=inputs["summary_text"],
        claims=inputs["claims"],
        gate_config=load_gate_config(),
        authoring_mode=inputs["authoring_mode"],
        conflicts=inputs.get("conflicts") or [],
        clarifications=inputs.get("clarifications") or [],
    )


def compare_deliveries(baseline: dict[str, Any], candidate: dict[str, Any]) -> dict[str, Any]:
    """Report granularity gaps between a baseline delivery and a candidate."""
    base_pages = list(dict.fromkeys(baseline.get("pages") or []))
    cand_pages = list(dict.fromkeys(candidate.get("pages") or []))
    base_assets = baseline.get("assets") or []
    cand_assets = candidate.get("assets") or []
    base_claims = baseline.get("claims") or []
    cand_claims = candidate.get("claims") or []

    gaps: list[dict[str, Any]] = []
    missing_pages = sorted(set(base_pages) - set(cand_pages))
    if missing_pages:
        gaps.append({"kind": "pages", "items": missing_pages})
    if len(cand_assets) < len(base_assets):
        gaps.append({
            "kind": "assets",
            "baseline": len(base_assets),
            "candidate": len(cand_assets),
        })
    if len(cand_claims) < len(base_claims):
        gaps.append({
            "kind": "claims",
            "baseline": len(base_claims),
            "candidate": len(cand_claims),
        })

    base_stats = baseline.get("stats") or {}
    cand_stats = candidate.get("stats") or {}
    for key in ("fields", "elements", "branches"):
        base_value = int(base_stats.get(key) or 0)
        cand_value = int(cand_stats.get(key) or 0)
        if base_value and cand_value < base_value:
            gaps.append({"kind": key, "baseline": base_value, "candidate": cand_value})

    return {
        "baseline": {
            "pages": len(base_pages),
            "assets": len(base_assets),
            "claims": len(base_claims),
            "fields": int(base_stats.get("fields") or 0),
            "elements": int(base_stats.get("elements") or 0),
            "branches": int(base_stats.get("branches") or 0),
        },
        "candidate": {
            "pages": len(cand_pages),
            "assets": len(cand_assets),
            "claims": len(cand_claims),
            "fields": int(cand_stats.get("fields") or 0),
            "elements": int(cand_stats.get("elements") or 0),
            "branches": int(cand_stats.get("branches") or 0),
        },
        "gaps": gaps,
        "status": "ready" if not gaps else "blocked",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="运行 PRD 交付质量硬门禁")
    parser.add_argument("input", help="包含 pages/mapped_pages/assets/claims 的 YAML，或需求目录")
    args = parser.parse_args()
    target = Path(args.input)

    if target.is_dir():
        result = evaluate_requirement_dir(target)
    else:
        payload = yaml.safe_load(target.read_text(encoding="utf-8")) or {}
        if not isinstance(payload, dict):
            raise SystemExit("input must be a YAML mapping or a requirement directory")
        result = evaluate_quality(
            pages=payload.get("pages") or [],
            mapped_pages=payload.get("mapped_pages") or payload.get("mappedPages") or [],
            assets=payload.get("assets") or [],
            summary_text=str(payload.get("summary_text") or payload.get("summaryText") or ""),
            claims=payload.get("claims") or [],
        )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "ready" else 1


if __name__ == "__main__":
    raise SystemExit(main())
