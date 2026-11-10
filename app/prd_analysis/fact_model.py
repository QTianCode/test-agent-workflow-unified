"""Auditable intermediate facts for PRD normalization.

The existing REQ/UI assets remain the compatibility output.  This module keeps
the evidence-bearing representation separate so a later generator can decide
which facts are safe to promote and which items must remain analysis-only.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import re
from pathlib import Path
from typing import Any, Iterable

import yaml


VALID_EVIDENCE_TYPES = {"text", "image", "inference"}
VALID_CLASSIFICATIONS = {"fact", "inference", "conflict"}


def _clean(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


_HEADING_RE = re.compile(r"^#+\s*")


def _strip_markdown_heading(line: str) -> str:
    """把标题层级还原成普通文本：``## 1、xxx`` → ``1、xxx``。

    业务描述常被写在标题层级里；markdown 记号不是内容，按它丢行会让事实层漏句。
    """
    return _HEADING_RE.sub("", line).strip()


def _source_ref(req_dir: Path, path: Path) -> str:
    try:
        relative = path.relative_to(req_dir)
    except ValueError:
        relative = path
    return str(relative).replace("\\", "/")


def _image_ref(req_dir: Path, value: str) -> str:
    value = value.replace("\\", "/")
    if value.startswith("source/prd/"):
        return value
    if value.startswith("prd/"):
        return "source/" + value
    if value.startswith("images/"):
        return "source/prd/" + value
    if value.startswith("source/"):
        return value
    return value


@dataclass(frozen=True)
class Evidence:
    type: str
    page: str
    source: str
    quote: str
    confidence: float = 1.0
    box: list[float] | None = None

    def __post_init__(self) -> None:
        if self.type not in VALID_EVIDENCE_TYPES:
            raise ValueError(f"unsupported evidence type: {self.type}")
        if not self.page or not self.source or not self.quote:
            raise ValueError("evidence page/source/quote are required")
        if not 0.0 <= self.confidence <= 1.0:
            raise ValueError("evidence confidence must be between 0 and 1")

    def to_dict(self) -> dict[str, Any]:
        result: dict[str, Any] = {
            "type": self.type,
            "page": self.page,
            "source": self.source,
            "quote": self.quote,
            "confidence": self.confidence,
        }
        if self.box is not None:
            result["box"] = list(self.box)
        return result


@dataclass
class Claim:
    id: str
    text: str
    classification: str = "fact"
    evidence: list[Evidence] = field(default_factory=list)
    conflicts_with: list[str] = field(default_factory=list)
    image: str | None = None
    analysis: str | None = None

    def __post_init__(self) -> None:
        if self.classification not in VALID_CLASSIFICATIONS:
            raise ValueError(f"unsupported claim classification: {self.classification}")
        if not self.id or not self.text:
            raise ValueError("claim id/text are required")

    def to_dict(self) -> dict[str, Any]:
        result: dict[str, Any] = {
            "id": self.id,
            "text": self.text,
            "classification": self.classification,
            "evidence": [item.to_dict() if isinstance(item, Evidence) else dict(item) for item in self.evidence],
            "conflicts_with": list(self.conflicts_with),
        }
        if self.image:
            result["image"] = self.image
        if self.analysis:
            result["analysis"] = self.analysis
        return result


@dataclass
class FactBundle:
    claims: list[Claim | dict[str, Any]] = field(default_factory=list)
    sources: list[dict[str, Any]] = field(default_factory=list)
    images: list[str] = field(default_factory=list)
    conflicts: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "claims": [item.to_dict() if isinstance(item, Claim) else dict(item) for item in self.claims],
            "sources": [dict(item) for item in self.sources],
            "images": list(self.images),
            "conflicts": [dict(item) for item in self.conflicts],
        }


def _claim_id(index: int) -> str:
    return f"C-{index:03d}"


def _line_is_noise(line: str) -> bool:
    stripped = line.strip()
    return (
        not stripped
        or stripped.startswith("[图片]")
        or re.fullmatch(r"[-| :]+", stripped) is not None
    )


def _atomic_quotes(line: str) -> list[str]:
    """Return exact condition/date snippets without rewriting their wording."""
    patterns = (
        r"当前时间\s*[≥≤＜<>]\s*起租日\s*\+\s*\d+",
        r"租期\s*[≥≤＜<>]\s*\d+\s*天?",
        r"距起租日\s*[≥≤＜<>]\s*\d+\s*天",
        r"发货后",
        r"预计到货时间\s*[:：]\s*\d{4}-\d{2}-\d{2}",
        r"\|\s*[^|]+\|\s*\d{4}-\d{2}-\d{2}\s*\|",
        r"\|\s*\|\s*\|\s*\|\s*已完结\s*\|\s*[^|]+\s*\|[^|]*\|\s*\d+(?:\.\d+)?%",
    )
    quotes: list[str] = []
    for pattern in patterns:
        for match in re.finditer(pattern, line):
            quote = _clean(match.group(0))
            table_date = re.fullmatch(r"\|\s*[^|]+\|\s*(\d{4}-\d{2}-\d{2})\s*\|", quote)
            if table_date:
                quote = f"预计到货时间 {table_date.group(1)}"
            table_ratio = re.fullmatch(
                r"\|\s*\|\s*\|\s*\|\s*已完结\s*\|\s*([^|]+?)\s*\|[^|]*\|\s*(\d+(?:\.\d+)?)%",
                quote,
            )
            if table_ratio:
                quote = f"{table_ratio.group(1).strip()} {table_ratio.group(2)}%"
            if quote and quote not in quotes:
                quotes.append(quote)
    for match in re.finditer(
        r"\|\s*已完结\s*\|\s*([^|]+?)\s*\|[^|]*\|\s*(\d+(?:\.\d+)?)%",
        line,
    ):
        quote = f"{match.group(1).strip()} {match.group(2)}%"
        if quote not in quotes:
            quotes.append(quote)
    return quotes


def extract_text_claims(prd_dir: Path | str, page_name: str | None = None) -> list[dict[str, Any]]:
    """Extract deterministic line-level text claims with stable source refs."""
    root = Path(prd_dir)
    if page_name:
        pages = sorted(root.glob(f"{page_name}.normalized.md"))
    else:
        pages = sorted(root.glob("*.normalized.md"))

    claims: list[dict[str, Any]] = []
    by_text: dict[str, dict[str, Any]] = {}
    for page_path in pages:
        page = page_path.stem.removesuffix(".normalized")
        source = _source_ref(root.parent.parent if root.name == "prd" else root, page_path)
        # For a temporary directory used by unit tests, the expected source
        # contract is still source/prd/<page>.normalized.md.
        if not source.startswith("source/prd/"):
            source = f"source/prd/{page_path.name}"
        for raw_line in page_path.read_text(encoding="utf-8").splitlines():
            line = _strip_markdown_heading(_clean(raw_line))
            if _line_is_noise(line):
                continue
            if line.startswith("|") and set(line.replace("|", "").replace("-", "").replace(" ", "")) == set():
                continue
            # 原子条件先落盘，复合原文随后保留；这样冲突引用优先指向
            # 精确条件，同时不丢失完整原句。
            quotes = [*_atomic_quotes(line), line]
            for quote in quotes:
                evidence = Evidence(type="text", page=page, source=source, quote=quote).to_dict()
                existing = by_text.get(quote)
                if existing is None:
                    existing = {
                        "id": _claim_id(len(claims) + 1),
                        "text": quote,
                        "classification": "fact",
                        "evidence": [],
                        "conflicts_with": [],
                    }
                    by_text[quote] = existing
                    claims.append(existing)
                if evidence not in existing["evidence"]:
                    existing["evidence"].append(evidence)
    return claims


def _extract_html_atomic_claims(req_dir: Path) -> list[dict[str, Any]]:
    """Extract only exact, high-signal conditions from raw Axure HTML."""
    claims: list[dict[str, Any]] = []
    by_text: dict[str, dict[str, Any]] = {}
    prd_dir = req_dir / "source" / "prd"
    seen: set[tuple[str, str]] = set()
    for html_path in sorted(prd_dir.glob("*.html")):
        text = html_path.read_text(encoding="utf-8", errors="ignore")
        page = html_path.stem
        source = _source_ref(req_dir, html_path)
        for quote in _atomic_quotes(text):
            evidence = Evidence(type="text", page=page, source=source, quote=quote).to_dict()
            existing = by_text.get(quote)
            if existing is None:
                existing = {
                    "id": _claim_id(len(claims) + 1),
                    "text": quote,
                    "classification": "fact",
                    "evidence": [],
                    "conflicts_with": [],
                }
                by_text[quote] = existing
                claims.append(existing)
            if evidence not in existing["evidence"]:
                existing["evidence"].append(evidence)
    return claims


def _merge_claims(*groups: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    by_text: dict[str, dict[str, Any]] = {}
    for group in groups:
        for claim in group:
            text = claim.get("text", "")
            existing = by_text.get(text)
            if existing is None:
                existing = {**claim, "evidence": list(claim.get("evidence") or [])}
                by_text[text] = existing
                merged.append(existing)
                continue
            for evidence in claim.get("evidence") or []:
                if evidence not in existing["evidence"]:
                    existing["evidence"].append(evidence)
    for index, claim in enumerate(merged, 1):
        claim["id"] = _claim_id(index)
    return merged


def build_source_elements(
    page: str,
    widgets: dict[str, dict[str, Any]],
    objects: Iterable[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Build stable Axure source locations, preserving raw text and hierarchy."""
    result: list[dict[str, Any]] = []
    for obj in objects:
        script_id = obj.get("scriptId") or ""
        if not script_id:
            continue
        widget = widgets.get(script_id, {})
        image = widget.get("img") or obj.get("image") or ""
        entry: dict[str, Any] = {
            "sourceRef": f"source/prd/{page}/{script_id}",
            "page": page,
            "scriptId": script_id,
            "type": obj.get("type") or "unknown",
            "x": obj.get("x"),
            "y": obj.get("y"),
            "w": obj.get("w"),
            "h": obj.get("h"),
            "text": widget.get("text", "") or "",
            "image": _image_ref(Path("."), image) if image else "",
            "layer": obj.get("layer") or obj.get("group") or "default",
            "state": obj.get("state") or "default",
        }
        for key in ("row", "column", "rowIndex", "columnIndex"):
            if key in obj:
                entry[key] = obj[key]
        result.append(entry)

        for row_index, cell in enumerate(obj.get("cells") or []):
            cell_script = cell.get("scriptId") or f"{script_id}.cell-{row_index + 1}"
            cell_widget = widgets.get(cell_script, {})
            result.append({
                "sourceRef": f"source/prd/{page}/{cell_script}",
                "page": page,
                "scriptId": cell_script,
                "type": "table-cell",
                "x": cell.get("x"),
                "y": cell.get("y"),
                "w": cell.get("w"),
                "h": cell.get("h"),
                "text": cell_widget.get("text", "") or "",
                "image": _image_ref(Path("."), cell_widget.get("img", "") or ""),
                "layer": obj.get("layer") or obj.get("group") or "default",
                "state": obj.get("state") or "default",
                "row": cell.get("row", row_index),
                "column": cell.get("column", cell.get("x", 0)),
            })
    return sorted(result, key=lambda item: (
        item.get("y") is None,
        item.get("y") if item.get("y") is not None else 10**9,
        item.get("x") is None,
        item.get("x") if item.get("x") is not None else 10**9,
        item["sourceRef"],
    ))


def _load_axure_sources(req_dir: Path) -> tuple[list[dict[str, Any]], list[str]]:
    """Read existing per-page ``*.fields.yaml`` source metadata."""
    sources: list[dict[str, Any]] = []
    images: list[str] = []
    prd_dir = req_dir / "source" / "prd"
    for fields_path in sorted(prd_dir.glob("*.fields.yaml")):
        try:
            payload = yaml.safe_load(fields_path.read_text(encoding="utf-8")) or {}
        except yaml.YAMLError:
            continue
        source = payload.get("source") or {}
        source_copy = dict(source)
        source_copy["path"] = _source_ref(req_dir, Path(source.get("path", fields_path)))
        sources.append(source_copy)
        for image in source.get("images") or []:
            image_ref = _image_ref(req_dir, image)
            if image_ref not in images:
                images.append(image_ref)
    return sources, sorted(images)


def _link_conflicts(
    claims: Iterable[Claim | dict[str, Any]],
    conflicts: Iterable[dict[str, Any]],
) -> None:
    by_id = {
        str(claim.id if isinstance(claim, Claim) else claim.get("id")): claim
        for claim in claims
        if (claim.id if isinstance(claim, Claim) else claim.get("id"))
    }
    for conflict in conflicts:
        left = conflict.get("left") or {}
        right = conflict.get("right") or {}
        left_id = str(left.get("claimId") or "")
        right_id = str(right.get("claimId") or "")
        if not left_id or not right_id or left_id == right_id:
            continue
        for source_id, target_id in ((left_id, right_id), (right_id, left_id)):
            claim = by_id.get(source_id)
            if claim is None:
                continue
            if isinstance(claim, Claim):
                if not isinstance(claim.conflicts_with, list):
                    claim.conflicts_with = list(claim.conflicts_with) if isinstance(claim.conflicts_with, (tuple, set)) else []
                references = claim.conflicts_with
            else:
                references = claim.get("conflicts_with")
                if not isinstance(references, list):
                    references = list(references) if isinstance(references, (tuple, set)) else []
                    claim["conflicts_with"] = references
            if target_id not in references:
                references.append(target_id)


def extract_claims(
    req_dir: Path | str,
    visual_results: Iterable[dict[str, Any]] | None = None,
    asset_map: dict[str, Iterable[str]] | None = None,
) -> dict[str, Any]:
    """Collect text claims and optional visual facts for a requirement directory.

    Visual extraction is intentionally lazy: the deterministic fact model can
    be used without model credentials, while ``vision_extract`` can enrich the
    same bundle when a structured visual result is available.
    """
    root = Path(req_dir)
    prd_dir = root / "source" / "prd"
    claims = _merge_claims(extract_text_claims(prd_dir), _extract_html_atomic_claims(root))
    sources, images = _load_axure_sources(root)

    visual = list(visual_results or [])
    if not visual:
        try:
            try:
                from .vision_extract import extract_req022_visual_facts
            except ImportError:
                from vision_extract import extract_req022_visual_facts

            visual = extract_req022_visual_facts(root)
        except (ImportError, OSError, ValueError):
            visual = []

    for item in visual:
        if item.get("status") != "ok":
            continue
        image = _image_ref(root, item.get("image", ""))
        page = item.get("page") or "未记录"
        evidence = [
            Evidence(
                type="image",
                page=page,
                source=image,
                quote=element.get("text") or element.get("name") or evidence_item.get("quote", ""),
                confidence=float(element.get("confidence", evidence_item.get("confidence", 1.0))),
                box=evidence_item.get("box"),
            ).to_dict()
            for element in item.get("elements") or []
            for evidence_item in (item.get("evidence") or [{}])
            if (element.get("text") or element.get("name") or evidence_item.get("quote"))
        ]
        if not evidence:
            evidence = [
                Evidence(type="image", page=page, source=image, quote=image).to_dict()
            ]
        text = item.get("claimText") or page
        claim = {
            "id": _claim_id(len(claims) + 1),
            "text": text,
            "classification": "fact",
            "evidence": evidence,
            "conflicts_with": [],
            "image": image,
        }
        claims.append(claim)
        if image and image not in images:
            images.append(image)

    bundle = FactBundle(claims=claims, sources=sources, images=sorted(images))
    try:
        try:
            from .semantic_validate import detect_conflicts
        except ImportError:
            from semantic_validate import detect_conflicts

        conflict_input = bundle.to_dict()
        if asset_map is not None:
            conflict_input["assetMap"] = asset_map
        bundle.conflicts = detect_conflicts(conflict_input)
        _link_conflicts(bundle.claims, bundle.conflicts)
    except (ImportError, OSError, ValueError):
        bundle.conflicts = []
    return bundle.to_dict()


def write_facts_yaml(bundle: dict[str, Any] | FactBundle, output_path: Path | str) -> Path:
    path = Path(output_path)
    payload = bundle.to_dict() if isinstance(bundle, FactBundle) else bundle
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return path
