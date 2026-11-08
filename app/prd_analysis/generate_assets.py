"""Generation orchestration and evidence gates for REQ/UI assets."""

from __future__ import annotations

import argparse
from collections.abc import Callable, Iterable
import importlib.util
from pathlib import Path
import sys
from typing import Any

import yaml

try:
    from .vision_extract import evaluate_image_gate
    from .prd_gate import evaluate_quality
except ImportError:
    from vision_extract import evaluate_image_gate
    from prd_gate import evaluate_quality


PIPELINE_STAGES = [
    "fetch", "axure_facts", "visual_extract", "semantic_validate",
    "generate", "schema_validate", "delivery_summary",
]
ASSET_STATUSES = {"ready", "partial", "visual_required", "conflict"}
LEGACY_FIELDS = ("schemaVersion", "id", "title", "summary", "acceptance", "source", "fields")


def evaluate_asset(
    *,
    asset_id: str,
    claims: Iterable[dict[str, Any]],
    visual_results: Iterable[dict[str, Any]],
    conflicts: Iterable[dict[str, Any]],
    page_text: str,
    image_refs: Iterable[str] = (),
) -> dict[str, Any]:
    """Classify one asset; conflicts remain deliverable, key-image failures block."""
    claim_list = list(claims)
    conflict_list = list(conflicts)
    reasons: list[str] = []
    visual_gates = []
    visual_list = [dict(item) for item in visual_results if isinstance(item, dict)]
    declared_images = {
        str(value).replace("\\", "/")
        for value in image_refs
        if str(value)
    }
    observed_images = {
        str(item.get("image") or "").replace("\\", "/")
        for item in visual_list
    }
    observed_names = {Path(value).name for value in observed_images if value}
    for image_ref in sorted(declared_images):
        if image_ref not in observed_images and Path(image_ref).name not in observed_names:
            visual_list.append(_unavailable_visual_result(image=image_ref))
    for result in visual_list:
        gate = evaluate_image_gate(
            page_text=page_text,
            image=str(result.get("image") or ""),
            response=result,
        )
        visual_gates.append(gate)
        if gate.get("blocking"):
            reasons.append(gate["reason"])
    if reasons:
        status = "visual_required"
        blocking = True
    elif conflict_list:
        status = "conflict"
        blocking = False
        reasons = [str(item.get("conflictId") or item.get("reason") or "未解决语义冲突") for item in conflict_list]
    elif not claim_list:
        status = "partial"
        blocking = False
        reasons = ["缺少可审计 claim，禁止事实型补全"]
    else:
        status = "ready"
        blocking = False
    return {
        "id": asset_id,
        "status": status,
        "blocking": blocking,
        "reasons": reasons,
        "visualGates": visual_gates,
    }


def guard_fact_generation(value: str, *, claims: Iterable[dict[str, Any]], evidence: Iterable[str]) -> dict[str, Any]:
    """Allow a fact only when a fact claim and a referenced evidence item exist."""
    claim_list = list(claims)
    evidence_ids = {str(item) for item in evidence}
    matched = [
        claim for claim in claim_list
        if claim.get("text") == value
        and claim.get("classification") == "fact"
        and claim.get("evidence")
        and (not evidence_ids or claim.get("id") in evidence_ids)
    ]
    if matched:
        return {"allowed": True, "target": "fact", "claimId": matched[0].get("id")}
    return {
        "allowed": False,
        "target": "analysis",
        "reason": f"未找到 {value!r} 对应的 fact claim/evidence，必须进入 analysis 或待确认",
    }


def legacy_output(payload: dict[str, Any]) -> dict[str, Any]:
    """Return only the pre-fidelity fields for staged downstream migration."""
    return {key: payload[key] for key in LEGACY_FIELDS if key in payload}


def _load_mapping(path: Path | str) -> dict[str, Any]:
    payload = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    if payload is None:
        return {}
    if not isinstance(payload, dict):
        raise ValueError(f"expected a YAML mapping: {path}")
    return payload


def _load_fixture(path: Path | str | None) -> dict[str, Any]:
    return _load_mapping(path) if path else {}


def build_fixture_from_req_dir(req_dir: Path | str) -> dict[str, Any]:
    """Derive pipeline inputs from a real requirement tree (no hand-written fixture).

    This keeps ``requirements/<REQ-xxx>/`` runnable end-to-end so the delivery
    gates no longer depend on a fixture file being authored alongside it.
    """
    try:
        from .prd_gate import collect_requirement_inputs
    except ImportError:
        from prd_gate import collect_requirement_inputs

    inputs = collect_requirement_inputs(req_dir)
    claims = [dict(item) for item in inputs["claims"] if isinstance(item, dict)]
    return {
        "pages": inputs["pages"],
        "mapped_pages": inputs["mapped_pages"],
        "assets": [dict(item) for item in inputs["assets"] if isinstance(item, dict)],
        "summary_text": inputs["summary_text"],
        "facts": {"claims": claims, "sources": [], "images": [], "conflicts": []},
        "visual_results": [],
    }


def _unavailable_visual_result(
    *, page: str = "unknown", image: str = "fixture/unknown"
) -> dict[str, Any]:
    return {
        "status": "unavailable",
        "page": page,
        "image": image,
        "elements": [],
        "evidence": [],
        "error": "visual_fixture_required",
    }


def _asset_specs(fixture: dict[str, Any]) -> list[dict[str, Any]]:
    raw = fixture.get("assets")
    if raw is None:
        raw = fixture.get("asset_inputs")
    if isinstance(raw, dict):
        result = []
        for asset_id, value in raw.items():
            if not isinstance(value, dict):
                continue
            item = dict(value)
            item.setdefault("id", str(asset_id))
            result.append(item)
        return result
    if isinstance(raw, list):
        return [dict(item) for item in raw if isinstance(item, dict) and item.get("id")]
    return []


def _claim_ids(spec: dict[str, Any]) -> set[str]:
    values = spec.get("claimIds")
    if values is None:
        values = spec.get("claim_ids")
    if values is None:
        values = spec.get("claims")
    if isinstance(values, str):
        return {values}
    if not isinstance(values, (list, tuple, set)):
        return set()
    return {
        str(value)
        for value in values
        if not isinstance(value, dict) and str(value)
    }


def _images(spec: dict[str, Any]) -> set[str]:
    values = spec.get("imageRefs")
    if values is None:
        values = spec.get("images")
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, (list, tuple, set)):
        return set()
    return {str(value).replace("\\", "/") for value in values if str(value)}


def _select_claims(claims: Iterable[dict[str, Any]], spec: dict[str, Any]) -> list[dict[str, Any]]:
    claim_ids = _claim_ids(spec)
    if claim_ids:
        return [
            dict(claim)
            for claim in claims
            if isinstance(claim, dict) and str(claim.get("id") or "") in claim_ids
        ]
    direct = spec.get("claims")
    if isinstance(direct, list):
        return [dict(item) for item in direct if isinstance(item, dict)]
    return []


def _select_visuals(
    visual_results: Iterable[dict[str, Any]],
    spec: dict[str, Any],
) -> list[dict[str, Any]]:
    refs = _images(spec)
    direct = spec.get("visualResults")
    if isinstance(direct, list):
        return [dict(item) for item in direct if isinstance(item, dict)]
    if not refs:
        return []
    selected = []
    for result in visual_results:
        if not isinstance(result, dict):
            continue
        image = str(result.get("image") or "").replace("\\", "/")
        if image in refs or Path(image).name in {Path(ref).name for ref in refs}:
            selected.append(dict(result))
    return selected


def _select_conflicts(
    conflicts: Iterable[dict[str, Any]],
    claims: Iterable[dict[str, Any]],
    spec: dict[str, Any],
) -> list[dict[str, Any]]:
    by_id = {
        str(item.get("conflictId")): item
        for item in conflicts
        if isinstance(item, dict) and item.get("conflictId")
    }
    requested = spec.get("conflictIds")
    if requested is None:
        requested = spec.get("conflict_ids")
    if isinstance(requested, str):
        requested = [requested]
    if isinstance(requested, (list, tuple, set)):
        return [dict(by_id[item]) for item in requested if str(item) in by_id]

    claim_ids = {
        str(item.get("id"))
        for item in claims
        if isinstance(item, dict) and item.get("id")
    }
    result = []
    for conflict in conflicts:
        if not isinstance(conflict, dict):
            continue
        conflict_claim_ids = {
            str(item)
            for item in conflict.get("claimIds") or []
        }
        if conflict_claim_ids & claim_ids:
            result.append(dict(conflict))
    return result


def _facts_stage(req_dir: Path, fixture: dict[str, Any]) -> dict[str, Any]:
    facts = fixture.get("facts")
    if isinstance(facts, dict):
        result = dict(facts)
        result.setdefault("claims", [])
        result.setdefault("sources", [])
        result.setdefault("images", [])
        result.setdefault("conflicts", [])
        return result

    try:
        from .fact_model import extract_claims
    except ImportError:
        from fact_model import extract_claims

    return extract_claims(req_dir, visual_results=[_unavailable_visual_result()])


def _fetch_stage(req_dir: Path, fixture: dict[str, Any]) -> dict[str, Any]:
    supplied = fixture.get("fetch")
    if isinstance(supplied, dict):
        return {
            **dict(supplied),
            "status": supplied.get("status") or "fixture",
            "externalCall": False,
        }
    if (req_dir / "source").exists():
        return {
            "status": "local_source",
            "externalCall": False,
            "reason": "external_fetch_not_requested",
            "source": str(req_dir / "source").replace("\\", "/"),
        }
    return {
        "status": "unavailable",
        "externalCall": False,
        "reason": "external_fetch_not_requested",
    }


def _visual_stage(fixture: dict[str, Any]) -> dict[str, Any]:
    raw = fixture.get("visual_results")
    if raw is None:
        raw = fixture.get("visualResults")
    if raw is None:
        raw = []
    if not isinstance(raw, list):
        return {
            "status": "unavailable",
            "results": [],
            "reason": "invalid_visual_fixture",
        }
    results = [dict(item) for item in raw if isinstance(item, dict)]
    return {
        "status": "fixture" if results else "unavailable",
        "results": results,
        "reason": "" if results else "visual_fixture_required",
    }


def _semantic_stage(
    req_dir: Path,
    fixture: dict[str, Any],
    facts: dict[str, Any],
    visual_results: list[dict[str, Any]],
) -> dict[str, Any]:
    if isinstance(fixture.get("facts"), dict):
        bundle = dict(facts)
    else:
        try:
            from .fact_model import extract_claims
        except ImportError:
            from fact_model import extract_claims

        bundle = extract_claims(
            req_dir,
            visual_results=visual_results or [_unavailable_visual_result()],
            asset_map=fixture.get("assetMap") if isinstance(fixture.get("assetMap"), dict) else None,
        )
    generated_claims = fixture.get("generated_claims")
    if isinstance(generated_claims, list):
        bundle["generated_claims"] = [
            dict(item) for item in generated_claims if isinstance(item, dict)
        ]
    if isinstance(fixture.get("assetMap"), dict):
        bundle["assetMap"] = dict(fixture["assetMap"])

    try:
        from .semantic_validate import validate_semantics
    except ImportError:
        from semantic_validate import validate_semantics

    result = validate_semantics(bundle)
    return {
        "valid": bool(result.get("valid")),
        "conflicts": list(result.get("conflicts") or []),
        "bundle": bundle,
    }


def _generate_stage(
    fixture: dict[str, Any],
    semantic: dict[str, Any],
    visual: dict[str, Any],
) -> dict[str, Any]:
    bundle = semantic.get("bundle") if isinstance(semantic, dict) else {}
    claims = bundle.get("claims") if isinstance(bundle, dict) else []
    conflicts = semantic.get("conflicts") if isinstance(semantic, dict) else []
    visual_results = visual.get("results") if isinstance(visual, dict) else []
    specs = _asset_specs(fixture)
    if not specs:
        return {
            "status": "unavailable",
            "assetStates": [],
            "reason": "asset_fixture_required",
        }

    states = []
    for spec in specs:
        asset_id = str(spec.get("id") or "")
        if not asset_id:
            continue
        selected_claims = _select_claims(claims or [], spec)
        selected_visuals = _select_visuals(visual_results or [], spec)
        selected_conflicts = _select_conflicts(conflicts or [], selected_claims, spec)
        states.append(evaluate_asset(
            asset_id=asset_id,
            claims=selected_claims,
            visual_results=selected_visuals,
            image_refs=_images(spec),
            conflicts=selected_conflicts,
            page_text=str(spec.get("pageText") or spec.get("page_text") or ""),
        ))
    return {
        "status": "ready" if states else "unavailable",
        "assetStates": states,
        "reason": "" if states else "asset_fixture_required",
    }


def _load_validator():
    validator_path = Path(__file__).resolve().parents[2] / "validate.py"
    spec = importlib.util.spec_from_file_location("prd_validate_cli", validator_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load validator: {validator_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _manifest_asset_ids(manifest: dict[str, Any]) -> set[str]:
    assets = manifest.get("assets")
    if not isinstance(assets, dict):
        return set()
    result = set()
    for values in assets.values():
        if isinstance(values, list):
            result.update(
                str(value)
                for value in values
                if str(value).startswith(("REQ-", "UI-", "asset-"))
            )
    return result


def _asset_paths(req_dir: Path, manifest: dict[str, Any], fixture: dict[str, Any]) -> list[Path]:
    configured = fixture.get("assetPaths")
    if configured is None:
        configured = fixture.get("asset_paths")
    if isinstance(configured, str):
        configured = [configured]
    if isinstance(configured, (list, tuple, set)):
        paths = []
        for value in configured:
            path = Path(str(value))
            if not path.is_absolute():
                path = req_dir / path
            if path.exists():
                paths.append(path)
        return sorted(set(paths))

    declared = _manifest_asset_ids(manifest)
    paths = []
    for path in sorted(req_dir.rglob("*.yaml")):
        try:
            payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        except (OSError, yaml.YAMLError):
            continue
        asset_id = str(payload.get("id") or "") if isinstance(payload, dict) else ""
        if not asset_id.startswith(("REQ-", "UI-", "asset-")):
            continue
        if declared and asset_id not in declared:
            continue
        paths.append(path)
    return paths


def _schema_stage(
    req_dir: Path,
    manifest: dict[str, Any],
    fixture: dict[str, Any],
) -> dict[str, Any]:
    try:
        validator = _load_validator()
    except (ImportError, OSError) as exc:
        return {"valid": False, "assets": [], "errors": [str(exc)]}

    entries = []
    for path in _asset_paths(req_dir, manifest, fixture):
        try:
            valid, messages = validator.validate_asset(path)
        except (OSError, ValueError, yaml.YAMLError) as exc:
            valid, messages = False, [str(exc)]
        entries.append({
            "path": str(path).replace("\\", "/"),
            "valid": bool(valid),
            "messages": list(messages),
        })
    return {
        "valid": bool(entries) and all(item["valid"] for item in entries),
        "assets": entries,
        "errors": [] if entries else ["no_asset_files"],
    }


def _page_count(req_dir: Path, fixture: dict[str, Any]) -> int:
    supplied = fixture.get("pages")
    if isinstance(supplied, int):
        return max(0, supplied)
    if isinstance(supplied, (list, tuple, set, dict)):
        return len(supplied)
    pages_path = req_dir / "source" / "prd.pages.yaml"
    if not pages_path.exists():
        return 0
    try:
        payload = yaml.safe_load(pages_path.read_text(encoding="utf-8")) or {}
    except (OSError, yaml.YAMLError):
        return 0
    return len(payload.get("pages") or []) if isinstance(payload, dict) else 0


def _claim_count(claims: Iterable[dict[str, Any]], evidence_type: str) -> int:
    return sum(
        any(
            isinstance(evidence, dict) and evidence.get("type") == evidence_type
            for evidence in (claim.get("evidence") or [])
        )
        for claim in claims
        if isinstance(claim, dict)
    )


def _missing_source_ref_count(claims: Iterable[dict[str, Any]]) -> int:
    return sum(
        1
        for claim in claims
        if isinstance(claim, dict)
        for evidence in (claim.get("evidence") or [])
        if not isinstance(evidence, dict) or not evidence.get("source")
    )


def _fixture_count(fixture: dict[str, Any], *keys: str) -> int | None:
    for key in keys:
        value = fixture.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, int):
            return max(0, value)
        if isinstance(value, (list, tuple, set, dict)):
            return len(value)
    return None


def _delivery_stage(
    req_dir: Path,
    fixture: dict[str, Any],
    semantic: dict[str, Any],
    generated: dict[str, Any],
) -> dict[str, Any]:
    bundle = semantic.get("bundle") if isinstance(semantic, dict) else {}
    claims = bundle.get("claims") if isinstance(bundle, dict) else []
    states = generated.get("assetStates") if isinstance(generated, dict) else []
    metrics = delivery_metrics(
        pages=_page_count(req_dir, fixture),
        text_claims=_claim_count(claims or [], "text"),
        image_claims=_claim_count(claims or [], "image"),
        total_pages=_fixture_count(fixture, "total_pages", "totalPages"),
        total_text_claims=_fixture_count(fixture, "total_text_claims", "totalTextClaims"),
        total_image_claims=_fixture_count(fixture, "total_image_claims", "totalImageClaims"),
        inferences=sum(
            1 for claim in (claims or [])
            if isinstance(claim, dict) and claim.get("classification") == "inference"
        ),
        conflicts=len(semantic.get("conflicts") or []) if isinstance(semantic, dict) else 0,
        blocked_assets=sum(
            1 for state in (states or [])
            if isinstance(state, dict) and state.get("blocking")
        ),
        missing_source_refs=_missing_source_ref_count(claims or []),
    )
    assets = _asset_specs(fixture)
    mapped_pages = fixture.get("mapped_pages") or fixture.get("mappedPages") or []
    if not mapped_pages:
        mapped_pages = [str(item.get("page") or item.get("pageName")) for item in assets if item.get("page") or item.get("pageName")]
    quality_gate = evaluate_quality(
        pages=fixture.get("pages") if isinstance(fixture.get("pages"), (list, tuple, set)) else [],
        mapped_pages=mapped_pages,
        assets=[{"id": item.get("id"), "claims": _claim_ids(item)} for item in assets],
        summary_text=str(fixture.get("summary_text") or fixture.get("summaryText") or ""),
        claims=claims or [],
    )
    return {"status": "ready", "metrics": metrics, "qualityGate": quality_gate}


def _stage_summary(run: dict[str, Any]) -> dict[str, Any]:
    facts = run.get("axure_facts") or {}
    visual = run.get("visual_extract") or {}
    semantic = run.get("semantic_validate") or {}
    generated = run.get("generate") or {}
    schema = run.get("schema_validate") or {}
    delivery = run.get("delivery_summary") or {}
    return {
        "fetch": {
            key: value
            for key, value in (run.get("fetch") or {}).items()
            if key in {"status", "reason", "externalCall", "source"}
        },
        "axure_facts": {
            "status": "ready",
            "claimCount": len(facts.get("claims") or []) if isinstance(facts, dict) else 0,
        },
        "visual_extract": {
            "status": visual.get("status", "unavailable"),
            "resultCount": len(visual.get("results") or []) if isinstance(visual, dict) else 0,
            "reason": visual.get("reason", "") if isinstance(visual, dict) else "",
        },
        "semantic_validate": {
            "valid": bool(semantic.get("valid")) if isinstance(semantic, dict) else False,
            "conflictCount": len(semantic.get("conflicts") or []) if isinstance(semantic, dict) else 0,
        },
        "generate": {
            "status": generated.get("status", "unavailable") if isinstance(generated, dict) else "unavailable",
            "assetCount": len(generated.get("assetStates") or []) if isinstance(generated, dict) else 0,
            "blockedAssetCount": sum(
                1 for item in (generated.get("assetStates") or [])
                if isinstance(item, dict) and item.get("blocking")
            ) if isinstance(generated, dict) else 0,
            "reason": generated.get("reason", "") if isinstance(generated, dict) else "",
        },
        "schema_validate": {
            "valid": bool(schema.get("valid")) if isinstance(schema, dict) else False,
            "assetCount": len(schema.get("assets") or []) if isinstance(schema, dict) else 0,
            "errorCount": len(schema.get("errors") or []) if isinstance(schema, dict) else 0,
        },
        "delivery_summary": delivery,
    }


def _apply_manifest_update(
    payload: dict[str, Any],
    asset_states: Iterable[dict[str, Any]],
    *,
    conflicts: Iterable[dict[str, Any]] | None = None,
    metrics: dict[str, Any] | None = None,
    stages: dict[str, Any] | None = None,
    quality_gate: dict[str, Any] | None = None,
) -> dict[str, Any]:
    result = dict(payload)
    fidelity = dict(result.get("fidelity") or {})
    result["fidelity"] = fidelity
    states = [dict(item) for item in asset_states if isinstance(item, dict) and item.get("id")]
    if states:
        existing_assets = fidelity.get("assets")
        merged_assets = dict(existing_assets) if isinstance(existing_assets, dict) else {}
        merged_assets.update({
            str(item["id"]): {
                "status": item.get("status", "partial"),
                "reasons": list(item.get("reasons") or []),
                "blocking": bool(item.get("blocking", item.get("status") == "visual_required")),
            }
            for item in sorted(states, key=lambda value: str(value.get("id", "")))
        })
        fidelity["assets"] = merged_assets
    fidelity["pipeline"] = list(PIPELINE_STAGES)
    if conflicts is not None:
        fidelity["conflicts"] = [dict(item) for item in conflicts if isinstance(item, dict)]
    if metrics is not None:
        fidelity["metrics"] = dict(metrics)
    if stages is not None:
        fidelity["stages"] = dict(stages)
    if quality_gate is not None:
        fidelity["qualityGate"] = dict(quality_gate)
    return result

def update_manifest(
    manifest_path: Path | str,
    asset_states: Iterable[dict[str, Any]],
    *,
    conflicts: Iterable[dict[str, Any]] | None = None,
    metrics: dict[str, Any] | None = None,
    quality_gate: dict[str, Any] | None = None,
) -> Path:
    path = Path(manifest_path)
    payload = yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else {}
    payload = payload if isinstance(payload, dict) else {}
    fidelity = payload.setdefault("fidelity", {})
    fidelity["pipeline"] = list(PIPELINE_STAGES)
    existing_assets = fidelity.get("assets")
    merged_assets = dict(existing_assets) if isinstance(existing_assets, dict) else {}
    merged_assets.update({
        str(item["id"]): {
            "status": item.get("status", "partial"),
            "reasons": list(item.get("reasons") or []),
            "blocking": bool(item.get("blocking", item.get("status") == "visual_required")),
        }
        for item in sorted(asset_states, key=lambda value: str(value.get("id", "")))
    })
    fidelity["assets"] = merged_assets
    if conflicts is not None:
        fidelity["conflicts"] = [dict(item) for item in conflicts if isinstance(item, dict)]
    if metrics is not None:
        fidelity["metrics"] = dict(metrics)
    if quality_gate is not None:
        fidelity["qualityGate"] = dict(quality_gate)
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return path


def delivery_metrics(
    *,
    pages: int,
    text_claims: int,
    image_claims: int,
    inferences: int,
    conflicts: int,
    blocked_assets: int,
    missing_source_refs: int,
    total_pages: int | None = None,
    total_text_claims: int | None = None,
    total_image_claims: int | None = None,
) -> dict[str, Any]:
    def coverage(covered: int, total: int | None) -> float:
        denominator = covered if total is None else total
        if denominator <= 0:
            return 0.0
        return min(1.0, max(0.0, covered / denominator))

    return {
        "pageCoverage": coverage(pages, total_pages),
        "textClaimCoverage": coverage(text_claims, total_text_claims),
        "imageClaimCoverage": coverage(image_claims, total_image_claims),
        "unverifiedInferenceCount": inferences,
        "conflictCount": conflicts,
        "blockedAssetCount": blocked_assets,
        "missingSourceRefCount": missing_source_refs,
    }


def run_pipeline(stages: dict[str, Callable[[], Any]]) -> dict[str, Any]:
    """Run injected stage callbacks in the fixed order, useful for deterministic orchestration."""
    output: dict[str, Any] = {}
    for stage in PIPELINE_STAGES:
        callback = stages.get(stage)
        output[stage] = callback() if callback else None
    return output


def main() -> int:
    parser = argparse.ArgumentParser(description="按事实、视觉和语义门禁编排 REQ/UI 生成")
    parser.add_argument("--manifest", help="manifest.yaml 路径；--req-dir 时默认为 <req-dir>/manifest.yaml")
    parser.add_argument("--req-dir", help="真实需求目录：自动推导 pages/assets/claims，无需 fixture")
    parser.add_argument("--fixture", help="离线 fixture，覆盖 --req-dir 自动推导的字段")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--legacy-output", action="store_true")
    parser.add_argument("--advisory", action="store_true", help="只报告不阻断（默认阻断：门禁失败返回 1）")
    args = parser.parse_args()

    if not args.manifest and not args.req_dir:
        parser.error("需要 --manifest 或 --req-dir")

    req_dir = Path(args.req_dir) if args.req_dir else Path(args.manifest).parent
    manifest_path = Path(args.manifest) if args.manifest else req_dir / "manifest.yaml"
    payload = _load_mapping(manifest_path) if manifest_path.exists() else {}
    fixture: dict[str, Any] = {}
    if args.req_dir:
        fixture.update(build_fixture_from_req_dir(req_dir))
    fixture.update(_load_fixture(args.fixture))
    stage_values: dict[str, Any] = {}

    def save_stage(stage: str, callback: Callable[[], Any]) -> Callable[[], Any]:
        def execute() -> Any:
            result = callback()
            stage_values[stage] = result
            return result

        return execute

    def semantic_stage() -> dict[str, Any]:
        facts = stage_values.get("axure_facts")
        visual = stage_values.get("visual_extract")
        return _semantic_stage(
            req_dir,
            fixture,
            facts if isinstance(facts, dict) else {},
            visual.get("results", []) if isinstance(visual, dict) else [],
        )

    def generate_stage() -> dict[str, Any]:
        semantic = stage_values.get("semantic_validate")
        visual = stage_values.get("visual_extract")
        return _generate_stage(
            fixture,
            semantic if isinstance(semantic, dict) else {},
            visual if isinstance(visual, dict) else {},
        )

    callbacks: dict[str, Callable[[], Any]] = {
        "fetch": lambda: _fetch_stage(req_dir, fixture),
        "axure_facts": lambda: _facts_stage(req_dir, fixture),
        "visual_extract": lambda: _visual_stage(fixture),
        "semantic_validate": semantic_stage,
        "generate": generate_stage,
        "schema_validate": lambda: _schema_stage(req_dir, payload, fixture),
        "delivery_summary": lambda: _delivery_stage(
            req_dir,
            fixture,
            stage_values.get("semantic_validate")
            if isinstance(stage_values.get("semantic_validate"), dict)
            else {},
            stage_values.get("generate")
            if isinstance(stage_values.get("generate"), dict)
            else {},
        ),
    }
    run = run_pipeline({
        stage: save_stage(stage, callback)
        for stage, callback in callbacks.items()
    })

    semantic = run.get("semantic_validate") or {}
    generated = run.get("generate") or {}
    delivery = run.get("delivery_summary") or {}
    report = _apply_manifest_update(
        payload,
        generated.get("assetStates", []) if isinstance(generated, dict) else [],
        conflicts=semantic.get("conflicts", []) if isinstance(semantic, dict) else [],
        metrics=delivery.get("metrics") if isinstance(delivery, dict) else None,
        stages=_stage_summary(run),
        quality_gate=delivery.get("qualityGate") if isinstance(delivery, dict) else None,
    )

    if not args.dry_run:
        manifest_path.write_text(
            yaml.safe_dump(report, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )

    output = legacy_output(report) if args.legacy_output else report
    print(yaml.safe_dump(output, allow_unicode=True, sort_keys=False))

    asset_states = generated.get("assetStates", []) if isinstance(generated, dict) else []
    blocking = bool(
        (isinstance(delivery, dict) and isinstance(delivery.get("qualityGate"), dict)
         and delivery["qualityGate"].get("blocking"))
        or any(isinstance(state, dict) and state.get("blocking") for state in asset_states)
    )
    if blocking and not args.advisory:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
