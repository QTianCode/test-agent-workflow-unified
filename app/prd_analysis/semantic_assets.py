from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml


TOPIC_SPECS = {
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

    for asset_id, page_names in groups:
        spec = TOPIC_SPECS[asset_id]
        claims = [
            claim for claim in all_claims
            if claim.get("page") in page_names
            and any(keyword in str(claim.get("text")) for keyword in spec["keywords"])
        ]
        claims = _dedupe_claims(claims)
        source_pages = page_names
        analysis = _analysis_from_claims(claims)
        asset = {
            "id": asset_id,
            "type": "requirement",
            "requirementId": _req_id(root),
            "title": spec["title"],
            "page": page_names[0],
            "source": {
                "kind": "axure-yuque",
                "path": "source/prd.normalized.md",
                "pages": source_pages,
            },
            "claims": claims,
            "acceptance": _acceptance_from_claims(claims),
            "summary": _summary_from_claims(spec["title"], claims),
            "scenarios": _scenarios_from_claims(claims, asset_id),
            "risk": _risk_for_topic(asset_id, claims),
            "analysis": analysis,
            "openQuestions": _open_questions_from_claims(claims, asset_id),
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


def _scenarios_from_claims(
    claims: list[dict[str, Any]], topic: str
) -> list[dict[str, Any]]:
    scenarios: list[dict[str, Any]] = []
    for claim in claims:
        text = str(claim.get("text") or "").strip()
        if not text or text.startswith("[图片"):
            continue
        scenario_type = _scenario_type(text, topic)
        scenarios.append(
            {
                "type": scenario_type,
                "description": text,
                "sourceClaimIds": [str(claim.get("id"))],
                "status": "needs_agent_review",
            }
        )
    existing = {item["type"] for item in scenarios}
    claim_ids = [str(claim.get("id")) for claim in claims if claim.get("id")]
    for scenario_type, description in (
        ("functional", "按已确认页面事实验证正常状态和展示"),
        ("negative", "按已确认责任、取消或未满足条件验证异常分支"),
        ("boundary", "按已确认金额、比例、日期、时限或前后条件验证边界"),
        ("degradation", "按已确认异议、取消、异步处理或未明确规则验证降级"),
    ):
        if scenario_type not in existing:
            scenarios.append(
                {
                    "type": scenario_type,
                    "description": description,
                    "sourceClaimIds": claim_ids,
                    "status": "needs_agent_review",
                }
            )
    return scenarios


def _scenario_type(text: str, topic: str) -> str:
    if any(token in text for token in ("异议", "取消", "失败", "缺失", "未按时", "无责", "有责")):
        return "negative"
    if any(token in text for token in ("%", "¥", "元", "小时", "工作日", "前", "后", "仅")):
        return "boundary"
    if any(token in text for token in ("受理中", "审核", "转账", "申诉期", "待确认", "异步")):
        return "degradation"
    return "functional"


def _analysis_from_claims(claims: list[dict[str, Any]]) -> list[str]:
    analysis = [
        "本资产由页面事实 claim 聚合生成，业务规则仍需 Agent/产品审核。",
        "未从图片或未证实推断中补写事实型验收条件。",
    ]
    texts = [str(claim.get("text") or "") for claim in claims]
    if any(token in text for text in texts for token in ("¥", "%", "赔偿金", "违约金")):
        analysis.append("金额和比例来自原型示例，属于展示口径；是否为固定业务规则待确认。")
    if any(token in text for text in texts for token in ("小时", "工作日", "日期", "2026.")):
        examples = [
            text for text in texts
            if any(token in text for token in ("小时", "工作日", "日期", "2026."))
        ][:3]
        analysis.append(
            f"原型示例（{'；'.join(examples)}）是否为固定 SLA 或业务日期待确认。"
        )
    if any(token in text for text in texts for token in ("受理中", "审核", "转账", "申诉")):
        analysis.append("页面体现异步处理节点，失败、重试和重复触发规则待确认。")
    return analysis


def _open_questions_from_claims(
    claims: list[dict[str, Any]], topic: str
) -> list[str]:
    texts = " ".join(str(claim.get("text") or "") for claim in claims)
    questions = list(TOPIC_SPECS[topic]["openQuestions"])
    if not any(token in texts for token in ("%", "¥", "金额", "赔偿金", "违约金")):
        questions.append("金额或比例未在当前事实中完整确认，需补充业务口径。")
    return questions


def _risk_for_topic(topic: str, claims: list[dict[str, Any]]) -> dict[str, Any]:
    spec = TOPIC_SPECS[topic]["risk"]
    risk = dict(spec)
    risk["score"] = sum(
        {"low": 1, "medium": 2, "high": 3}[risk[key]]
        for key in ("businessImpact", "failureProbability", "changeSensitivity", "dataSensitivity")
    )
    risk["rationale"] = list(risk["rationale"])
    if not claims:
        risk["failureProbability"] = "high"
        risk["score"] = sum(
            {"low": 1, "medium": 2, "high": 3}[risk[key]]
            for key in ("businessImpact", "failureProbability", "changeSensitivity", "dataSensitivity")
        )
        risk["rationale"].append("当前主题缺少明确 claim，交付前必须补充需求证据。")
    return risk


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
    requirement_assets = [asset for asset in assets if asset["type"] == "requirement"]
    scenarios = [
        scenario
        for asset in requirement_assets
        for scenario in asset.get("scenarios") or []
    ]
    state_terms = [
        claim["text"]
        for asset in requirement_assets
        for claim in asset.get("claims") or []
        if any(token in str(claim.get("text")) for token in ("履约中", "已完结", "申诉", "触发打款"))
    ]
    data_terms = [
        claim["text"]
        for asset in requirement_assets
        for claim in asset.get("claims") or []
        if any(token in str(claim.get("text")) for token in ("¥", "%", "小时", "工作日", "金额", "赔偿金", "违约金"))
    ]
    risks = [
        rationale
        for asset in requirement_assets
        for rationale in (asset.get("risk") or {}).get("rationale") or []
    ]
    open_questions = [
        question
        for asset in requirement_assets
        for question in asset.get("openQuestions") or []
    ]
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
        "以下流程由页面事实 claim 归纳，具体业务状态机仍需审核：",
        "",
        " -> ".join(dict.fromkeys(state_terms)) if state_terms else "暂无足够事实 claim，待 Agent 审核。",
        "",
        "## 场景矩阵",
        "",
    ]
    for scenario_type, label in (
        ("functional", "正常场景"),
        ("negative", "异常场景"),
        ("boundary", "边界场景"),
        ("degradation", "降级场景"),
    ):
        items = [item["description"] for item in scenarios if item["type"] == scenario_type]
        lines.append(f"### {label}")
        lines.extend(f"- {item}" for item in dict.fromkeys(items))
        if not items:
            lines.append("- 待 Agent 审核")
        lines.append("")
    lines.extend(
        [
            "## 数据设计",
            "",
            "以下金额、比例、日期和时限均是原型中出现的事实或示例，是否为固定业务规则待确认：",
            "",
        ]
    )
    lines.extend(f"- {item}" for item in dict.fromkeys(data_terms))
    if not data_terms:
        lines.append("- 当前页面未抽取结构化数据字段。")
    lines.extend(["", "## 验收标准", "", "各需求资产的 `acceptance` 已由明确事实 claim 聚合生成，仍需 Agent/产品审核后作为正式验收口径。", "", "## 技术风险", ""])
    lines.extend(f"- {item}" for item in dict.fromkeys(risks))
    lines.extend(["", "## 待确认", ""])
    lines.extend(f"- {item}" for item in dict.fromkeys(open_questions))
    lines.extend(["", "## 页面与资产", ""])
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
