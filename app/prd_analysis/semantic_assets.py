from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml


TOPIC_SPECS = {
    # 内置主题分类样例（来源：锁单需求）。它只做「按页面 + 关键词」把已抽取的 claim
    # 分组，本身不产出任何业务结论；关键词一个都不命中时不会生成资产（见
    # build_semantic_assets 的空命中跳过），所以无关 PRD 不会被塞进这些标题。
    # 新需求有自己的主题时，由 Agent 在 requirement/ 下按业务重组资产，不在此处硬加。
    "asset-req-fulfillment-status": {
        "title": "履约中状态与锁单履约生命周期",
        "keywords": (
            "履约中",
            "已完结",
            "商家有责取消",
            "未按时送达",
            "申诉完成",
            "申诉期结束",
            "完结详情",
            "触发打款",
        ),
        "risk": {
            "businessImpact": "high",
            "failureProbability": "medium",
            "changeSensitivity": "high",
            "dataSensitivity": "medium",
            "rationale": [
                "状态流转和赔偿打款直接影响用户权益。",
                "责任判定与申诉完成之间存在异步状态窗口。",
            ],
        },
        "openQuestions": [
            "申诉期的具体时长、起止时间和超时处理规则待确认。",
            "赔偿打款失败、重复触发和补偿重试规则待确认。",
            "责任判定结果的来源字段和人工修改权限待确认。",
        ],
    },
    "asset-req-compensation-flow": {
        "title": "锁单保障赔偿流程与金额展示",
        "keywords": (
            "赔偿",
            "平台已赔偿",
            "赔偿受理中",
            "赔偿转账已取消",
            "赔偿金",
            "到账",
            "审核",
        ),
        "risk": {
            "businessImpact": "high",
            "failureProbability": "medium",
            "changeSensitivity": "high",
            "dataSensitivity": "high",
            "rationale": [
                "赔偿金额和到账状态属于资金敏感信息。",
                "审核、转账和取消之间存在异步状态窗口。",
            ],
        },
        "openQuestions": [
            "赔偿金额的实际字段、精度和舍入规则待确认。",
            "审核失败、转账失败和重复回调的处理规则待确认。",
            "赔偿转账取消后的申诉入口和人工处理方式待确认。",
        ],
    },
    "asset-req-cancellation-penalty": {
        "title": "用户取消订单违约金流程",
        "keywords": (
            "违约金",
            "申请取消订单",
            "已支付",
            "无责取消",
            "有责取消",
            "发货前",
            "发货后",
        ),
        "risk": {
            "businessImpact": "high",
            "failureProbability": "medium",
            "changeSensitivity": "high",
            "dataSensitivity": "high",
            "rationale": [
                "取消责任和违约金展示直接影响用户支付权益。",
                "发货前后责任分支可能影响不同金额口径。",
            ],
        },
        "openQuestions": [
            "用户有责取消的责任判定字段和人工修正权限待确认。",
            "违约金比例、金额精度和舍入规则待确认。",
            "退款、违约金和赔偿同时存在时的优先级待确认。",
        ],
    },
}


_RISK_KEYS = (
    "businessImpact",
    "failureProbability",
    "changeSensitivity",
    "dataSensitivity",
)
_GENERAL_RISK = {
    "businessImpact": "medium",
    "failureProbability": "medium",
    "changeSensitivity": "medium",
    "dataSensitivity": "low",
}


def _base_risk(topic: str) -> dict[str, Any]:
    """只给风险四维初值；rationale 必须由 Agent 依据 claim 撰写。"""
    spec = TOPIC_SPECS.get(topic, {}).get("risk") or _GENERAL_RISK
    risk = {key: spec[key] for key in _RISK_KEYS}
    risk["rationale"] = []
    risk["score"] = sum(
        {"low": 1, "medium": 2, "high": 3}[risk[key]] for key in _RISK_KEYS
    )
    return risk


def _shell_asset(
    *,
    asset_id: str,
    title: str,
    req_id: str,
    page_names: list[str],
    claims: list[dict[str, Any]],
    source_path: str,
) -> dict[str, Any]:
    """只产出资产外壳：内容字段留空，等待 Agent 按 SKILL.md 填写。"""
    return {
        "id": asset_id,
        "type": "requirement",
        "requirementId": req_id,
        "title": title,
        "page": page_names[0] if page_names else "",
        "source": {"kind": "axure-yuque", "path": source_path, "pages": page_names},
        "claims": claims,
        "acceptance": [],
        "acceptanceRefs": [],
        "scenarios": [],
        "risk": _base_risk(asset_id),
        "openQuestions": [],
        "analysisStatus": "draft",
        "pendingAgent": [
            "acceptance",
            "scenarios",
            "risk.rationale",
            "openQuestions",
        ],
    }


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
    all_claims = load_claims(source_dir)
    page_claims = _claims_by_page(all_claims)
    assets: list[dict[str, Any]] = []

    groups = [
        ("asset-req-fulfillment-status", ["写在前面", "运营后台", "c端"]),
        ("asset-req-compensation-flow", ["c端", "完结详情总览"]),
        ("asset-req-cancellation-penalty", ["完结详情总览"]),
    ]

    req_id = _req_id(root)
    for asset_id, page_names in groups:
        spec = TOPIC_SPECS[asset_id]
        claims = [
            claim for claim in all_claims
            if claim.get("page") in page_names
            and any(keyword in str(claim.get("text")) for keyword in spec["keywords"])
        ]
        claims = _dedupe_claims(claims)
        if not claims:
            # 主题只是「内置样例分类」，关键词一个都没命中时必须直接跳过：
            # 否则任何与本主题无关的 PRD 都会拿到一份同名空壳资产，
            # 标题把别人的业务写进自己的需求，Agent 还得先删除才能继续。
            continue
        asset = _shell_asset(
            asset_id=asset_id,
            title=spec["title"],
            req_id=req_id,
            page_names=page_names,
            claims=claims,
            source_path="source/prd.normalized.md",
        )
        _write_asset(requirement_dir, asset)
        assets.append(asset)

    assigned = {
        str(claim.get("id"))
        for asset in assets
        for claim in asset.get("claims") or []
    }
    remaining = [claim for claim in all_claims if str(claim.get("id")) not in assigned]
    if remaining:
        general = _shell_asset(
            asset_id="asset-req-general",
            title="未归类页面事实",
            req_id=req_id,
            page_names=sorted({str(claim.get("page") or "") for claim in remaining}),
            claims=_dedupe_claims(remaining),
            source_path="source/prd.normalized.md",
        )
        _write_asset(requirement_dir, general)
        assets.append(general)

    for index, page in enumerate(pages, 1):
        page_name = str(page.get("title") or page.get("page") or "") if isinstance(page, dict) else str(page)
        claims = page_claims.get(page_name, [])
        image_refs = list(page.get("images") or [])
        off_canvas = list(page.get("offCanvasImages") or [])
        elements = [
            {
                "name": _element_name(str(claim["text"])),
                "type": _element_type(str(claim["text"])),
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

    manifest_path = root / "manifest.yaml"
    manifest = _load(manifest_path)
    manifest = manifest if isinstance(manifest, dict) else {}
    manifest["reqId"] = req_id
    manifest.setdefault("title", root.name)
    manifest["assets"] = {
        **(manifest.get("assets") if isinstance(manifest.get("assets"), dict) else {}),
        "requirement": [
            f"requirement/{_filename(asset['title'])}.yaml" for asset in assets
        ],
    }
    manifest["fidelity"] = {
        **(manifest.get("fidelity") if isinstance(manifest.get("fidelity"), dict) else {}),
        "analysisStatus": "draft",
    }
    manifest_path.write_text(
        yaml.safe_dump(manifest, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )
    return {"assets": assets, "manifest": manifest_path}


def _load(path: Path) -> Any:
    if not path.is_file():
        return {}
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def _req_id(root: Path) -> str:
    manifest = _load(root / "manifest.yaml")
    value = str(manifest.get("reqId") or root.name)
    if value.startswith(("REQ-", "RUN-")):
        prefix, suffix = value.split("-", 1)
        safe_suffix = "".join(
            char if char.isalnum() or char in "-_" else "-"
            for char in suffix
        )
        return f"{prefix}-{safe_suffix.strip('-')}"
    safe_value = "".join(
        char if char.isalnum() or char in "-_" else "-"
        for char in value
    )
    return f"REQ-{safe_value.strip('-')}"


def load_claims(source_dir: Path) -> list[dict[str, Any]]:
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


# 兼容既有调用方（含测试）：旧名字继续指向同一函数。
_load_claims = load_claims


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














def _element_type(text: str) -> str:
    if "弹窗" in text or text.startswith("【") and "】" in text:
        return "dialog"
    if text in {"我知道了", "确认", "取消", "关闭", "提交"} or text.endswith("按钮"):
        return "button"
    if any(token in text for token in ("履约中", "已完结", "已完成", "已解锁", "已锁单")):
        return "status"
    if any(token in text for token in ("受理中", "审核", "到账", "处理")):
        return "timeline"
    if any(token in text for token in ("¥", "%", "金额", "工作日", "小时")):
        return "metric"
    return "text"


def _element_name(text: str) -> str:
    element_type = _element_type(text)
    labels = {
        "dialog": "弹窗",
        "button": "按钮",
        "status": "状态",
        "timeline": "处理节点",
        "metric": "金额/时限指标",
    }
    return f"{labels[element_type]}：{text}" if element_type != "text" else text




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


