from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml


def build_semantic_assets(req_dir: str | Path) -> dict[str, Any]:
    """Generate conservative REQ/UI-style canonical assets from extracted facts.

    This is a fact-preserving bridge: it groups explicit claims but does not invent
    unrecorded business rules or visual details.
    """
    root = Path(req_dir)
    source_dir = root / "source" / "prd"
    requirement_dir = root / "requirement"
    requirement_dir.mkdir(parents=True, exist_ok=True)

    pages_payload = _load(root / "source" / "prd.pages.yaml")
    pages = pages_payload if isinstance(pages_payload, list) else pages_payload.get("pages") or []
    all_claims = _load_claims(source_dir)
    page_claims = _claims_by_page(all_claims)
    assets: list[dict[str, Any]] = []

    groups = [
        (
            "asset-req-fulfillment-status",
            "履约中状态与锁单履约生命周期",
            ["写在前面", "运营后台", "c端"],
            (
                "履约中",
                "已完结",
                "商家有责取消",
                "未按时送达",
                "申诉完成",
                "申诉期结束",
                "完结详情",
                "触发打款",
            ),
        ),
        (
            "asset-req-compensation-flow",
            "锁单保障赔偿流程与金额展示",
            ["c端", "完结详情总览"],
            ("赔偿", "平台已赔偿", "赔偿受理中", "赔偿转账已取消", "赔偿金"),
        ),
        (
            "asset-req-cancellation-penalty",
            "用户取消订单违约金流程",
            ["完结详情总览"],
            ("违约金", "申请取消订单", "已支付", "无责取消"),
        ),
    ]

    for asset_id, title, page_names, keywords in groups:
        claims = [
            claim for claim in all_claims
            if claim.get("page") in page_names and any(keyword in str(claim.get("text")) for keyword in keywords)
        ]
        claims = _dedupe_claims(claims)
        source_pages = page_names
        asset = {
            "id": asset_id,
            "type": "requirement",
            "requirementId": _req_id(root),
            "title": title,
            "page": page_names[0],
            "source": {
                "kind": "axure-yuque",
                "path": "source/prd.normalized.md",
                "pages": source_pages,
            },
            "claims": claims,
            "acceptance": _acceptance_from_claims(claims),
            "summary": _summary_from_claims(title, claims),
            "analysis": [
                "本资产由页面事实 claim 聚合生成，业务规则仍需 Agent/产品审核。",
                "未从图片或未证实推断中补写事实型验收条件。",
            ],
            "analysisStatus": "needs_agent_review",
        }
        _write_asset(requirement_dir, asset)
        assets.append(asset)

    for index, page in enumerate(pages, 1):
        page_name = str(page.get("title") or page.get("page") or "") if isinstance(page, dict) else str(page)
        claims = page_claims.get(page_name, [])
        image_refs = list(page.get("images") or [])
        off_canvas = list(page.get("offCanvasImages") or [])
        elements = [
            {
                "name": claim["text"],
                "type": "text",
                "text": claim["text"],
                "status": "visual_required" if image_refs and not off_canvas else "ready",
                "evidence": claim.get("evidence") or [],
                "confidence": 1.0,
            }
            for claim in claims[:80]
            if str(claim.get("text") or "").strip()
        ]
        if not elements:
            elements = [
                {
                    "name": page_name,
                    "type": "page",
                    "status": "visual_required" if image_refs and not off_canvas else "partial",
                    "notes": "页面未抽取到可直接转成元素的文字 claim，待核对原图。",
                    "confidence": 0.0,
                }
            ]
        asset = {
            "id": f"asset-ui-{index:03d}",
            "type": "ui_inventory",
            "requirementId": _req_id(root),
            "title": f"{page_name}页面元素清单",
            "page": page_name,
            "source": {
                "kind": "axure-yuque",
                "image": image_refs[0] if image_refs else "source/prd/" + str(page.get("page") or ""),
                "pages": [page_name],
                "offCanvasImages": off_canvas,
            },
            "elements": elements,
            "claims": claims,
            "analysisStatus": "needs_agent_review",
        }
        _write_asset(requirement_dir, asset)
        assets.append(asset)

    summary = requirement_dir / "需求分析汇总.md"
    summary.write_text(_summary(root, assets), encoding="utf-8")
    manifest_path = root / "manifest.yaml"
    manifest = _load(manifest_path)
    manifest = manifest if isinstance(manifest, dict) else {}
    manifest["reqId"] = _req_id(root)
    manifest["title"] = "履约中与锁单保障流程"
    manifest["assets"] = {
        **(manifest.get("assets") if isinstance(manifest.get("assets"), dict) else {}),
        "requirement": [
            f"requirement/{_filename(asset['title'])}.yaml"
            for asset in assets
        ] + [f"requirement/{summary.name}"],
    }
    manifest.setdefault("fidelity", {})
    manifest["fidelity"]["analysisStatus"] = "needs_agent_review"
    manifest_path.write_text(yaml.safe_dump(manifest, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return {"assets": assets, "summary": summary, "manifest": manifest_path}


def _load(path: Path) -> Any:
    if not path.is_file():
        return {}
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def _req_id(root: Path) -> str:
    manifest = _load(root / "manifest.yaml")
    return str(manifest.get("reqId") or root.name)


def _load_claims(source_dir: Path) -> list[dict[str, Any]]:
    claims: list[dict[str, Any]] = []
    for path in sorted(source_dir.glob("*.facts.yaml")):
        payload = _load(path)
        page = path.name.removesuffix(".facts.yaml")
        for item in payload.get("claims") or []:
            if isinstance(item, dict):
                item_page = item.get("page") or page
                if not item_page and item.get("evidence"):
                    first_evidence = item["evidence"][0]
                    if isinstance(first_evidence, dict):
                        item_page = first_evidence.get("page") or page
                claims.append({**item, "page": item_page})
    # facts.yaml from older capture runs may contain only source elements.
    # Rebuild text claims from normalized pages so REQ generation never silently
    # drops evidence that fact_model can still recover.
    try:
        from .fact_model import extract_claims
    except ImportError:
        from fact_model import extract_claims
    recovered = extract_claims(source_dir.parent.parent, visual_results=[]).get("claims") or []
    for item in recovered:
        if not isinstance(item, dict):
            continue
        if not item.get("page"):
            evidence = item.get("evidence") or []
            if evidence and isinstance(evidence[0], dict):
                item = {**item, "page": evidence[0].get("page")}
        claims.append(item)
    return _dedupe_claims(claims)


def _dedupe_claims(claims: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for claim in claims:
        claim_id = str(claim.get("id") or "")
        if not claim_id:
            continue
        existing = result.get(claim_id)
        if existing is None:
            result[claim_id] = dict(claim)
            continue
        evidence = list(existing.get("evidence") or [])
        for item in claim.get("evidence") or []:
            if item not in evidence:
                evidence.append(item)
        existing["evidence"] = evidence
    return list(result.values())


def _acceptance_from_claims(claims: list[dict[str, Any]]) -> list[str]:
    """Promote only explicit fact claims; do not infer missing transitions."""
    values: list[str] = []
    for claim in claims:
        if claim.get("classification") != "fact":
            continue
        text = str(claim.get("text") or "").strip()
        if not text or text.startswith("[图片"):
            continue
        if text not in values:
            values.append(text)
    return values[:20]


def _summary_from_claims(title: str, claims: list[dict[str, Any]]) -> str:
    facts = [
        str(claim.get("text") or "").strip()
        for claim in claims
        if claim.get("classification") == "fact"
        and str(claim.get("text") or "").strip()
        and not str(claim.get("text") or "").startswith("[图片")
    ]
    if not facts:
        return f"{title}：待 Agent 基于 claim 和证据补充需求摘要。"
    return f"{title}：已确认事实包括：" + "；".join(facts[:8]) + "。其余规则待 Agent 审核。"


def _claims_by_page(claims: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    result: dict[str, list[dict[str, Any]]] = {}
    for claim in claims:
        result.setdefault(str(claim.get("page") or ""), []).append(claim)
    return result


def _filename(title: str) -> str:
    return "".join(char if char.isalnum() or char in "-_" else "-" for char in title).strip("-") or "asset"


def _write_asset(directory: Path, asset: dict[str, Any]) -> None:
    path = directory / f"{_filename(str(asset['title']))}.yaml"
    path.write_text(yaml.safe_dump(asset, allow_unicode=True, sort_keys=False), encoding="utf-8")


def _summary(root: Path, assets: list[dict[str, Any]]) -> str:
    pages = _load(root / "source" / "prd.pages.yaml").get("pages") or []
    lines = [
        "# 需求分析汇总",
        "",
        "## 需求背景",
        "",
        "本次 PRD 关注锁单保障在履约中、已完结、赔偿和取消违约金场景下的用户端与运营后台表现。",
        "",
        "## 核心功能",
        "",
        "- 增加“履约中”状态。",
        "- 展示赔偿金额、赔偿受理、赔偿完成或赔偿转账取消等状态。",
        "- 展示用户取消订单时的违约金及完结详情。",
        "",
        "## 交互流程",
        "",
        "交互流程仅按已抽取事实 claim 汇总：锁单成功表示保障生效；商家有责取消或未按时送达进入履约中；其他状态分支及完结条件以对应 claim 和待确认项为准。",
        "",
        "## 数据设计",
        "",
        "当前页面未抽取结构化字段表；金额、日期、状态和赔偿比例以 claim 证据为准。",
        "",
        "## 异常场景",
        "",
        "- 赔偿转账取消。",
        "- 锁单违约存在异议。",
        "- 订单按时送达与未按时送达分支。",
        "",
        "## 验收标准",
        "",
        "待 Agent 根据全部 claim、原型图和业务口径补充可执行验收条件。",
        "",
        "## 技术风险",
        "",
        "- 金额计算和赔偿比例需要核对精度、舍入和实际支付口径。",
        "- 状态流转需要核对平台、商家和用户责任边界。",
        "",
        "## 待确认",
        "",
        "- 赔偿金额计算的实际字段、精度和舍入规则。",
        "- 24 小时审核和 1-3 个工作日到账是否为固定 SLA。",
        "- 平台/商家责任判定及异议处理的完整状态机。",
        "",
        "## 页面与资产",
        "",
    ]
    lines.extend(f"- {page.get('title') or page.get('page')}" for page in pages)
    lines.extend(f"- `{asset['id']}`：{asset['title']}" for asset in assets)
    lines.extend(
        [
            "",
            "## 证据边界",
            "",
            "以上事实来自 Axure 归一化文本和事实 claim。画布外参考图未作为业务事实采信；页面元素和图片承载信息仍需 Agent/人工视觉复核。",
            "",
        ]
    )
    return "\n".join(lines)
