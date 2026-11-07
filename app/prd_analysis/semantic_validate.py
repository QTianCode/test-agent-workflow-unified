"""Deterministic cross-page semantic conflict detection.

Expressions retain their original text and source references.  Normalization is
used only for comparison; it never replaces the original condition in output.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable as IterableABC, Mapping
import re
from typing import Any, Iterable


def _claims(data: dict[str, Any] | Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    if isinstance(data, dict):
        return [item for item in data.get("claims") or [] if isinstance(item, dict)]
    return [item for item in data if isinstance(item, dict)]


def _side(claim: dict[str, Any], *, fallback_source: str = "generated/unknown") -> dict[str, Any]:
    evidence = claim.get("evidence") or []
    first = evidence[0] if evidence and isinstance(evidence[0], dict) else {}
    result = {
        "text": str(claim.get("text") or ""),
        "sourceRef": str(first.get("source") or fallback_source),
        "page": str(first.get("page") or "未记录"),
    }
    if claim.get("id"):
        result["claimId"] = str(claim["id"])
    return result


ASSET_ID_RE = re.compile(r"^(?:REQ|UI|TC|IMP|REV|COV)-[0-9]+$")


def _asset_map(data: dict[str, Any] | Iterable[dict[str, Any]]) -> dict[str, list[str]]:
    if not isinstance(data, dict):
        return {}
    raw = data.get("assetMap")
    if raw is None:
        raw = data.get("asset_map")
    if not isinstance(raw, dict):
        return {}

    result: dict[str, list[str]] = {}
    for claim_id, values in raw.items():
        if not isinstance(claim_id, str):
            continue
        if isinstance(values, str):
            candidates = [values]
        elif isinstance(values, IterableABC) and not isinstance(values, Mapping):
            candidates = values
        else:
            continue
        result[claim_id] = sorted({
            str(value)
            for value in candidates
            if ASSET_ID_RE.fullmatch(str(value))
        })
    return result


def _expression(kind: str, key: str, value: str, raw: str) -> dict[str, str]:
    return {"kind": kind, "key": key, "value": value, "raw": raw}


# 枚举声明：`标签：值1/值2/值3`。只有带分隔符（≥2 项）的声明才算枚举，
# 避免把 `请选择`、`订单金额≥0` 这类普通文本误判成状态/字段清单。
_ENUM_SUFFIX = r"(?:状态|详情|类型|档位|枚举|原因|列表|字段)"
_ENUM_DECL_RE = re.compile(
    rf"([\u4e00-\u9fa5A-Za-z]{{2,10}}{_ENUM_SUFFIX})\s*[:：]\s*"
    rf"([^\s。；;:：，]+(?:[、/][^\s。；;:：，]+)+)"
)
_ENUM_SPLIT_RE = re.compile(r"[、/]")


def _clean_token(value: str) -> str:
    return re.sub(r"\s+", "", str(value or "")).strip()


def extract_enumerations(text: str) -> list[dict[str, str]]:
    """Extract labeled enumeration declarations while keeping the raw substring.

    Values are order-insensitive and compared as a set, so listing the same
    options in a different order is not reported as a conflict.
    """
    result: list[dict[str, str]] = []
    value = str(text or "")
    for match in _ENUM_DECL_RE.finditer(value):
        label = _clean_token(match.group(1))
        tokens = sorted({
            token for token in (_clean_token(item) for item in _ENUM_SPLIT_RE.split(match.group(2)))
            if token
        })
        if len(tokens) < 2:
            continue
        result.append(_expression("enum", label, "|".join(tokens), match.group(0)))
    return result


def extract_expressions(text: str) -> list[dict[str, str]]:
    """Extract comparable expressions while retaining each raw substring."""
    value = str(text or "")
    result: list[dict[str, str]] = []
    for match in re.finditer(r"租期\s*([≤≥＜<>])\s*(\d+)\s*天?", value):
        result.append(_expression("comparison", "租期", f"{match.group(1)}{match.group(2)}", match.group(0)))
    for match in re.finditer(r"当前时间\s*([≥≤＜<>])\s*起租日\s*\+\s*(\d+)", value):
        result.append(_expression("comparison", "当前时间-起租日", f"{match.group(1)}+{match.group(2)}", match.group(0)))
    for match in re.finditer(r"距起租日\s*([≥≤＜<>])\s*(\d+)\s*天", value):
        result.append(_expression("comparison", "距起租日", f"{match.group(1)}{match.group(2)}天", match.group(0)))
    for match in re.finditer(r"预计到货时间\s*(?:[:：=]?\s*)?(\d{4}-\d{2}-\d{2})", value):
        result.append(_expression("date", "预计到货时间", match.group(1), match.group(0)))
    scenarios = (
        "用户有责取消", "商家有责取消", "平台有责取消", "未按时送达",
        "平台/商家有责取消",
    )
    for scenario in scenarios:
        if scenario not in value:
            continue
        for match in re.finditer(r"(\d+(?:\.\d+)?)\s*%", value):
            result.append(_expression("ratio", scenario, match.group(1) + "%", match.group(0)))
        for match in re.finditer(r"¥\s*(\d+(?:\.\d+)?)", value):
            result.append(_expression("amount", scenario, match.group(1), match.group(0)))

    for match in re.finditer(r"(\d+)\s*个[^，。；;\n]*(分支|枚举)", value):
        label = "分支" if match.group(2) == "分支" else "后台筛选枚举"
        result.append(_expression("count", label, match.group(1), match.group(0)))

    result.extend(extract_enumerations(value))
    return result


def _make_conflict(
    kind: str,
    left: dict[str, Any],
    right: dict[str, Any],
    reason: str,
    *,
    asset_map: dict[str, list[str]] | None = None,
) -> dict[str, Any]:
    claim_ids = sorted({
        str(item["claimId"])
        for item in (left, right)
        if item.get("claimId")
    })
    impact_assets = sorted({
        asset_id
        for claim_id in claim_ids
        for asset_id in (asset_map or {}).get(claim_id, [])
    })
    return {
        "kind": kind,
        "left": left,
        "right": right,
        "status": "open",
        "claimIds": claim_ids,
        "impactAssets": impact_assets,
        "reason": reason,
    }


def detect_conflicts(data: dict[str, Any] | Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return deterministic, open conflicts without selecting a winning side."""
    claims = _claims(data)
    comparison_claims = list(claims)
    if isinstance(data, dict):
        comparison_claims.extend(_claims(data.get("generated_claims") or []))
    asset_map = _asset_map(data)
    candidates: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str, str]] = set()
    expression_groups: dict[tuple[str, str], list[tuple[dict[str, Any], dict[str, str]]]] = defaultdict(list)
    for claim in comparison_claims:
        for expression in extract_expressions(str(claim.get("text") or "")):
            keys = [expression["key"]]
            if expression["key"] == "平台/商家有责取消":
                keys.extend(["平台有责取消", "商家有责取消"])
            for key in keys:
                expression_groups[(expression["kind"], key)].append((claim, expression))

    for (kind, key), items in expression_groups.items():
        for index, (left_claim, left_expr) in enumerate(items):
            for right_claim, right_expr in items[index + 1:]:
                if left_expr["value"] == right_expr["value"]:
                    continue
                # ≥8天与＜8天是违约档位的互斥分支，不是同一条件的口径冲突。
                if kind == "comparison" and key == "距起租日":
                    continue
                left = _side(left_claim)
                right = _side(right_claim)
                signature = (kind, key, *sorted((left_expr["value"], right_expr["value"])))
                if signature in seen:
                    continue
                seen.add(signature)
                candidates.append(_make_conflict(
                    "expression_mismatch",
                    left,
                    right,
                    f"同一{key}表达式不一致：{left_expr['raw']} vs {right_expr['raw']}",
                    asset_map=asset_map,
                ))

    # A count mismatch is a conflict only when both labels are present.
    branch_counts = expression_groups.get(("count", "分支"), [])
    enum_counts = expression_groups.get(("count", "后台筛选枚举"), [])
    for left_claim, left_expr in branch_counts:
        for right_claim, right_expr in enum_counts:
            if left_expr["value"] == right_expr["value"]:
                continue
            candidates.append(_make_conflict(
                "branch_enum_count_mismatch", _side(left_claim), _side(right_claim),
                f"完结分支数量 {left_expr['value']} 与后台筛选枚举数量 {right_expr['value']} 不一致",
                asset_map=asset_map,
            ))

    if isinstance(data, dict):
        fact_claims = [item for item in claims if item.get("classification") == "fact"]
        for acceptance in data.get("acceptance") or []:
            acceptance_text = str(acceptance)
            if "发货前" not in acceptance_text:
                continue
            for claim in fact_claims:
                if "距起租日＜8天" not in str(claim.get("text") or ""):
                    continue
                candidates.append(_make_conflict(
                    "fact_acceptance_mismatch",
                    _side(claim),
                    {"text": acceptance_text, "sourceRef": "generated/acceptance", "page": "generated"},
                    "生成 acceptance 使用了未在事实层出现的条件别名",
                    asset_map=asset_map,
                ))

    candidates.sort(key=lambda item: (
        item["kind"], item["left"]["text"], item["right"]["text"],
        item["left"]["sourceRef"], item["right"]["sourceRef"],
    ))
    for index, item in enumerate(candidates, 1):
        item["conflictId"] = f"CONFLICT-{index:03d}"
    return candidates


def validate_semantics(data: dict[str, Any]) -> dict[str, Any]:
    conflicts = detect_conflicts(data)
    return {"valid": not conflicts, "conflicts": conflicts}


if __name__ == "__main__":
    import argparse
    import json
    from pathlib import Path
    import yaml

    parser = argparse.ArgumentParser(description="检测事实层/REQ 的跨页面语义冲突")
    parser.add_argument("input", help="facts.yaml 或包含 claims 的 YAML")
    args = parser.parse_args()
    payload = yaml.safe_load(Path(args.input).read_text(encoding="utf-8")) or {}
    print(json.dumps(validate_semantics(payload), ensure_ascii=False, indent=2))
