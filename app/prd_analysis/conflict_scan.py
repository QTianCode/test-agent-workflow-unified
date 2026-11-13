#!/usr/bin/env python3
"""确定性冲突扫描：跨页规则、页面素材复用、节点命名不一致。

与 ``semantic_validate.detect_conflicts`` 互补：那个只会比对数值表达式
（比例 / 时限 / 枚举数量），而本模块处理文本事实层面的三类冲突：

1. ``page_image_reuse`` —— 同一张截图被多个页面复用，导致页面归属错误；
2. ``node_name_mismatch`` —— 同一页面内，节点清单与节点顺序表对同一位置叫法不同；
3. ``offcanvas_as_fact`` —— 画布外参考图被当成事实层输入。

扫描只产出候选冲突，不做判罚、不选边；状态由 ``conflict_store`` 维护。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, Iterable

import yaml

_CN_NAME_RE = re.compile(r"^[\u4e00-\u9fff]{3,10}$")
_TABLE_ROW_RE = re.compile(r"^\|(.+)\|\s*$")
_SEQ_SPLIT_RE = re.compile(r"\s*[-－—]\s*")
_HEADER_CELLS = {
    "序号", "节点", "类型", "订单子状态", "后台订单状态", "状态名称",
    "模块类型", "待办项", "营销建议", "排序", "订单状态", "时效展示",
    "状态副文案", "追加判断条件", "默认副文案", "判断条件", "备注",
}
_TERMINAL_CELLS = {"/", "-", "—", "无"}


def _load_mapping(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        return {}
    return payload if isinstance(payload, dict) else {}


def _claims_for_page(claims: Iterable[dict[str, Any]], page: str) -> list[dict[str, Any]]:
    wanted = str(page or "").replace("_", " ").strip()
    result = []
    for claim in claims:
        claim_page = str(claim.get("page") or "").replace("_", " ").strip()
        if claim_page == wanted:
            result.append(claim)
    return result


def _table_first_cells(text: str) -> list[str]:
    """从 claim 文本里的表格行取第一列，过滤表头与序号。"""
    match = _TABLE_ROW_RE.match(text.strip())
    if not match:
        return []
    cells = [cell.strip() for cell in match.group(1).split("|")]
    if not cells:
        return []
    first = cells[0]
    if not first or first in _HEADER_CELLS or first.isdigit():
        return []
    if first in _TERMINAL_CELLS:
        return []
    return [first]


def _sequence_tokens(text: str) -> list[str]:
    """从「A-B-C」顺序串里切出节点名。"""
    value = text.strip()
    if value.count("-") + value.count("－") + value.count("—") < 3:
        return []
    tokens = [token.strip() for token in _SEQ_SPLIT_RE.split(value)]
    return [token for token in tokens if _CN_NAME_RE.match(token)]


def _is_subsequence(short: str, long: str) -> bool:
    iterator = iter(long)
    return all(char in iterator for char in short)


def _is_naming_variant(left: str, right: str) -> bool:
    """两个名字不同但互为子序列（如「开柜验货」与「刷脸开柜并验货」）→ 视为同一位置的命名分歧。"""
    if left == right or min(len(left), len(right)) < 3:
        return False
    return _is_subsequence(left, right) or _is_subsequence(right, left)


def detect_node_name_mismatch(claims: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """同页内：节点清单的名字与顺序表里的名字互为子序列但不等 → 命名不一致。"""
    claim_list = [claim for claim in claims if claim.get("id")]
    pages = {str(claim.get("page") or "") for claim in claim_list}
    conflicts: list[dict[str, Any]] = []
    for page in sorted(pages):
        page_claims = [claim for claim in claim_list if str(claim.get("page") or "") == page]
        listed: list[tuple[str, dict[str, Any]]] = []
        sequenced: list[tuple[str, dict[str, Any]]] = []
        for claim in page_claims:
            text = str(claim.get("text") or "")
            for cell in _table_first_cells(text):
                listed.append((cell, claim))
            for token in _sequence_tokens(text):
                sequenced.append((token, claim))
        for name, left_claim in listed:
            for token, right_claim in sequenced:
                if left_claim["id"] == right_claim["id"]:
                    continue
                if not _is_naming_variant(name, token):
                    continue
                conflicts.append(
                    {
                        "kind": "node_name_mismatch",
                        "claimIds": [left_claim["id"], right_claim["id"]],
                        "left": {
                            "text": name,
                            "sourceRef": _source_of(left_claim),
                            "page": page,
                        },
                        "right": {
                            "text": token,
                            "sourceRef": _source_of(right_claim),
                            "page": page,
                        },
                        "reason": f"同一页面的节点清单写作「{name}」，顺序表写作「{token}」，未选定胜出一方",
                    }
                )
    return conflicts


def _source_of(claim: dict[str, Any]) -> str:
    for evidence in claim.get("evidence") or []:
        if isinstance(evidence, dict) and evidence.get("source"):
            return str(evidence["source"])
    return ""


def detect_page_image_reuse(pages: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """同一张截图被两个及以上页面引用 → 页面归属可能错误。"""
    usage: dict[str, list[str]] = {}
    for page in pages:
        if not isinstance(page, dict):
            continue
        title = str(page.get("title") or page.get("page") or "")
        for image in page.get("images") or []:
            usage.setdefault(str(image), []).append(title)
    conflicts = []
    for image, titles in sorted(usage.items()):
        unique = sorted(set(titles))
        if len(unique) < 2:
            continue
        conflicts.append(
            {
                "kind": "page_image_reuse",
                "claimIds": [],
                "left": {"text": image, "sourceRef": "source/prd.pages.yaml", "page": unique[0]},
                "right": {"text": image, "sourceRef": "source/prd.pages.yaml", "page": unique[-1]},
                "reason": "页面 " + "、".join(unique) + " 复用同一张截图，视觉核对会误判版式相同",
                "pages": unique,
            }
        )
    return conflicts


def detect_offcanvas_as_fact(
    pages: Iterable[dict[str, Any]], claims: Iterable[dict[str, Any]]
) -> list[dict[str, Any]]:
    """画布外参考图若出现在非画布外声明的 claim 里，视为误当事实。"""
    claim_list = [claim for claim in claims if claim.get("id")]
    conflicts = []
    for page in pages:
        if not isinstance(page, dict):
            continue
        title = str(page.get("title") or page.get("page") or "")
        for image in page.get("offCanvasImages") or []:
            name = Path(str(image)).name
            for claim in _claims_for_page(claim_list, title):
                text = str(claim.get("text") or "")
                if name in text and "画布外" not in text:
                    conflicts.append(
                        {
                            "kind": "offcanvas_as_fact",
                            "claimIds": [claim["id"]],
                            "left": {"text": name, "sourceRef": _source_of(claim), "page": title},
                            "right": {"text": text[:60], "sourceRef": _source_of(claim), "page": title},
                            "reason": "画布外参考图被当作普通事实引用，需在证据边界中排除",
                        }
                    )
    return conflicts


def scan(req_dir: str | Path) -> list[dict[str, Any]]:
    """跑全部确定性检测，返回未编号的候选冲突列表。"""
    root = Path(req_dir)
    pages_payload = _load_mapping(root / "source" / "prd.pages.yaml")
    pages = pages_payload.get("pages") or []
    claims: list[dict[str, Any]] = []
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import semantic_assets  # type: ignore

        claims = semantic_assets.load_claims(root / "source" / "prd")
    except Exception:  # pragma: no cover - 缺事实层时退化为无 claim 扫描
        claims = []

    try:
        import semantic_validate  # type: ignore

        numeric = semantic_validate.detect_conflicts({"claims": claims})
    except Exception:  # pragma: no cover
        numeric = []

    text_level = (
        detect_node_name_mismatch(claims)
        + detect_page_image_reuse(pages)
        + detect_offcanvas_as_fact(pages, claims)
    )
    for item in numeric + text_level:
        item["detectedBy"] = "detector"
    return _dedupe(numeric + text_level)


def _dedupe(items: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """同一分歧（同类 + 两侧文本相同）合并为一条，claimIds 取并集。"""
    merged: dict[tuple, dict[str, Any]] = {}
    for item in items:
        signature = (
            str(item.get("kind") or ""),
            str((item.get("left") or {}).get("text") or ""),
            str((item.get("right") or {}).get("text") or ""),
        )
        existing = merged.get(signature)
        if existing is None:
            merged[signature] = dict(item)
            continue
        ids = list(existing.get("claimIds") or [])
        for cid in item.get("claimIds") or []:
            if cid not in ids:
                ids.append(cid)
        existing["claimIds"] = ids
    result = list(merged.values())
    result.sort(key=lambda item: (str(item.get("kind") or ""), str((item.get("left") or {}).get("text") or "")))
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="确定性冲突扫描（页面素材复用 / 节点命名 / 画布外滥用）")
    parser.add_argument("req_dir", help="需求目录")
    args = parser.parse_args()
    conflicts = scan(args.req_dir)
    print(json.dumps({"count": len(conflicts), "conflicts": conflicts}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
