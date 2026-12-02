"""Build the evidence pack and DRAFT skeleton handed to the authoring agent.

Deterministic: only indexes claims, pages and fetch metadata that already exist
under ``source/``. It never writes a business conclusion.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import yaml

try:
    from .semantic_assets import load_claims
except ImportError:  # 允许按路径加载
    from semantic_assets import load_claims


DRAFT_DIRNAME = ".draft"
EVIDENCE_FILENAME = "evidence.json"
DRAFT_SUMMARY_FILENAME = "需求分析汇总.draft.md"
_DRAFT_MARKER = "<!-- DRAFT：代码生成的骨架，不是交付物。 -->"

DRAFT_CHAPTERS: tuple[tuple[str, str], ...] = (
    ("需求背景", "说明业务目标、用户痛点与预期收益；收益尽量可量化。信息不足写“待确认”。"),
    ("核心功能", "按 功能|优先级|描述 归纳；保留关键文案与数值示例作为断言锚点。"),
    ("交互流程", "用文字或 Mermaid 描述状态流转；必须包含异常分支。"),
    ("数据设计", "列出字段、类型与校验规则；原型示例值不得写成固定规则。"),
    ("异常场景处理", "按 场景|触发条件|处理逻辑|用户提示 归纳。"),
    ("验收标准", "每条写成可判定的断言，行末标注（证据：C-xxx）。"),
    ("技术风险与降级", "列出资金、异步、重复触发等风险点及降级方案。"),
    ("待确认项", "逐条列出 PRD 未写清的口径，不藏不漏。"),
)


def build_evidence_pack(req_dir: str | Path) -> dict[str, Any]:
    """Write ``.draft/evidence.json`` and the DRAFT skeleton, then return the pack."""
    root = Path(req_dir)
    draft_dir = root / "requirement" / DRAFT_DIRNAME
    draft_dir.mkdir(parents=True, exist_ok=True)

    pages = _load_pages(root / "source" / "prd.pages.yaml")
    claims = load_claims(root / "source" / "prd")
    entries = [
        entry
        for entry in (_claim_entry(claim) for claim in claims)
        if entry["id"] and entry["text"]
    ]
    pack: dict[str, Any] = {
        "reqId": _req_id(root),
        "generatedAt": _now(),
        "factsHash": "sha256:" + _facts_hash(root / "source"),
        "fetchStats": _fetch_stats(root, pages, entries),
        "pages": [_page_entry(page, entries) for page in pages],
        "claims": entries,
        "conflicts": [
            entry for entry in entries if entry["classification"] == "conflict"
        ],
    }

    (draft_dir / EVIDENCE_FILENAME).write_text(
        json.dumps(pack, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (draft_dir / DRAFT_SUMMARY_FILENAME).write_text(_draft_summary(pack), encoding="utf-8")
    return pack


def _now() -> str:
    return datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")


def _load_mapping(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return payload if isinstance(payload, dict) else {}


def _load_pages(path: Path) -> list[dict[str, Any]]:
    pages = _load_mapping(path).get("pages")
    if not isinstance(pages, list):
        return []
    return [page for page in pages if isinstance(page, dict)]


def _req_id(root: Path) -> str:
    return str(_load_mapping(root / "manifest.yaml").get("reqId") or root.name)


def _claim_entry(claim: dict[str, Any]) -> dict[str, Any]:
    evidence = [item for item in claim.get("evidence") or [] if isinstance(item, dict)]
    return {
        "id": str(claim.get("id") or ""),
        "text": str(claim.get("text") or "").strip(),
        "page": str(
            claim.get("page") or (evidence[0].get("page") if evidence else "") or ""
        ),
        "classification": str(claim.get("classification") or "fact"),
        "quotes": [
            {
                "page": str(item.get("page") or ""),
                "source": str(item.get("source") or ""),
                "quote": str(item.get("quote") or ""),
            }
            for item in evidence
            if item.get("quote")
        ],
    }


def _page_key(value: str) -> str:
    """Normalize a page title or claim page so both spellings resolve to one key.

    ``prd.pages.yaml`` keeps the Axure display title (``商品搭配设置 搭配计划``)
    while claims are attributed with the normalized file stem
    (``商品搭配设置_搭配计划``). Matching on the raw string drops every claim of
    such pages, so compare on a key that ignores ``.html``, underscores and
    whitespace width.
    """
    text = str(value or "").strip()
    if text.lower().endswith(".html"):
        text = text[: -len(".html")]
    return " ".join(text.replace("_", " ").replace("\u3000", " ").split())


def _page_entry(page: dict[str, Any], entries: list[dict[str, Any]]) -> dict[str, Any]:
    title = str(page.get("title") or page.get("page") or "")
    keys = {
        key
        for key in (_page_key(title), _page_key(str(page.get("page") or "")))
        if key
    }
    return {
        "title": title,
        "claimCount": sum(1 for entry in entries if _page_key(entry["page"]) in keys),
        "imageRefs": [str(item) for item in page.get("images") or []],
        "offCanvasImages": [str(item) for item in page.get("offCanvasImages") or []],
    }


def _fetch_stats(
    root: Path, pages: list[dict[str, Any]], entries: list[dict[str, Any]]
) -> dict[str, Any]:
    meta = _load_mapping(root / "source" / "prd.pages.yaml")
    source = meta.get("source")
    source = source if isinstance(source, dict) else {}
    return {
        "pages": len(pages),
        "claims": len(entries),
        "images": sum(len(page.get("images") or []) for page in pages),
        "offCanvasImages": sum(len(page.get("offCanvasImages") or []) for page in pages),
        "indexUrl": str(source.get("indexUrl") or ""),
        "fetchedAt": str(meta.get("fetchedAt") or ""),
    }


def _facts_hash(source_root: Path) -> str:
    digest = hashlib.sha256()
    if not source_root.exists():
        return digest.hexdigest()
    for path in sorted(source_root.rglob("*")):
        if not path.is_file():
            continue
        if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico", ".webp"}:
            continue
        digest.update(str(path.relative_to(source_root)).replace("\\", "/").encode("utf-8"))
        digest.update(path.read_bytes())
    return digest.hexdigest()


def _draft_summary(pack: dict[str, Any]) -> str:
    stats = pack["fetchStats"]
    lines = [
        _DRAFT_MARKER,
        "# 需求分析汇总（DRAFT 骨架）",
        "",
        (
            f"> 需求 `{pack['reqId']}`｜页面 {stats['pages']}｜claim {stats['claims']}"
            f"｜图片 {stats['images']}｜画布外 {stats['offCanvasImages']}"
        ),
        (
            f"> 抓取：`{stats['indexUrl']}`（{stats['fetchedAt']}）"
            f"｜factsHash `{pack['factsHash']}`"
        ),
        "> 终稿请写到 `requirement/需求分析汇总.md`；本文件不提交、不交付。",
        (
            "> 版式模板：`agent/skills/prd-analysis/templates/"
            "需求分析汇总.template.md`（按模板填，别自己另起一套章节）。"
        ),
        "",
        "## 页面索引",
        "",
    ]
    for page in pack["pages"]:
        lines.append(f"- {page['title']}：{page['claimCount']} 条 claim")
    lines.append("")
    for chapter, hint in DRAFT_CHAPTERS:
        lines.extend(
            [
                f"## {chapter}",
                "",
                f"<!-- 归纳要求：{hint} -->",
                "",
                "（待撰写）",
                "",
            ]
        )
    lines.extend(
        [
            "## 可用 claim ID",
            "",
            "、".join(claim["id"] for claim in pack["claims"]) or "（无可用 claim）",
            "",
        ]
    )
    return "\n".join(lines)
