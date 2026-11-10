"""接线级验证：代码产 DRAFT → Agent 填写 → 门禁放行。"""

from pathlib import Path

import yaml

from app.prd_analysis.evidence_pack import build_evidence_pack
from app.prd_analysis.prd_gate import evaluate_requirement_dir
from app.prd_analysis.semantic_assets import build_semantic_assets


def _final_report(asset_ids: list[str], claim_id: str) -> str:
    anchor = f"（证据：{claim_id}）"
    lines = [
        "# 需求分析汇总",
        "",
        "## 需求背景",
        "",
        f"商家有责取消或未按时送达后，用户需看到赔偿处理过程{anchor}。",
        "",
        "## 核心功能",
        "",
        f"- 锁单状态必须包含“履约中”与“已完结”{anchor}",
        "",
        "## 交互流程",
        "",
        f"- 商家有责取消后先进入履约中，申诉期结束后再进入已完结{anchor}",
        "",
        "## 数据设计",
        "",
        f"- 赔偿比例为 30%，示例金额 ¥0.30{anchor}",
        "",
        "## 异常场景处理",
        "",
        f"- 未按时送达时不得直接进入已完结，必须保持履约中{anchor}",
        "",
        "## 验收标准",
        "",
        f"- 商家有责取消时，锁单必须先进入“履约中”{anchor}",
        "",
        "## 技术风险与降级",
        "",
        f"- 申诉与打款存在异步窗口，需避免重复触发{anchor}",
        "",
        "## 待确认项",
        "",
        f"- 申诉期时长待确认{anchor}",
        "",
        "## 页面与资产",
        "",
        *[f"- `{asset_id}`" for asset_id in asset_ids],
        "",
        "## 证据边界",
        "",
        "- 事实来自归一化文本，画布外图片未采信",
        "",
    ]
    return "\n".join(lines)


def _fixture(req_dir: Path) -> None:
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        yaml.safe_dump(
            {
                "reqId": "REQ-FLOW",
                "source": {
                    "indexUrl": "https://example/index.html",
                    "fetchedAt": "2026-11-10T11:17:01+08:00",
                },
                "pages": [
                    {"page": "c端.html", "title": "c端", "images": [], "offCanvasImages": []}
                ],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    (source / "c端.normalized.md").write_text(
        "商家有责取消/未按时送达，先进入“履约中”状态\n", encoding="utf-8"
    )
    (req_dir / "manifest.yaml").write_text("reqId: REQ-FLOW\nassets: {}\n", encoding="utf-8")


def test_draft_is_blocked_then_agent_authoring_turns_gate_green(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-FLOW"
    _fixture(req_dir)

    build_semantic_assets(req_dir)
    pack = build_evidence_pack(req_dir)

    draft_result = evaluate_requirement_dir(req_dir)
    assert draft_result["status"] == "blocked"
    assert "draft_residue" in {issue["kind"] for issue in draft_result["issues"]}

    claim_ids = [str(claim["id"]) for claim in pack["claims"]]
    assert claim_ids
    anchor_claim = claim_ids[0]

    asset_paths = sorted((req_dir / "requirement").glob("*.yaml"))
    asset_ids: list[str] = []
    for path in asset_paths:
        asset = yaml.safe_load(path.read_text(encoding="utf-8"))
        asset_ids.append(str(asset["id"]))
        if asset.get("type") != "requirement":
            continue
        asset["acceptance"] = [
            "商家有责取消时，锁单必须先进入“履约中”，不能直接进入“已完结”",
            "未按时送达时，锁单必须保持“履约中”直至申诉期结束",
        ]
        asset["acceptanceRefs"] = [[anchor_claim], [anchor_claim]]
        asset["scenarios"] = [
            {"type": "functional", "description": "商家有责取消后进入履约中并展示赔偿受理"},
            {"type": "negative", "description": "用户有责取消时不得进入履约中"},
            {"type": "boundary", "description": "申诉期结束时必须转为已完结"},
            {"type": "degradation", "description": "赔偿转账取消时必须展示异议核实结果"},
        ]
        asset["openQuestions"] = [
            "申诉期时长待确认",
            "打款失败重试规则待确认",
            "责任判定字段来源待确认",
        ]
        asset["risk"]["rationale"] = ["状态流转影响用户权益"]
        asset["analysisStatus"] = "agent_authored"
        path.write_text(
            yaml.safe_dump(asset, allow_unicode=True, sort_keys=False), encoding="utf-8"
        )

    manifest_path = req_dir / "manifest.yaml"
    manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    manifest["fidelity"]["analysisStatus"] = "agent_authored"
    manifest_path.write_text(
        yaml.safe_dump(manifest, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _final_report(asset_ids, anchor_claim), encoding="utf-8"
    )

    final_result = evaluate_requirement_dir(req_dir)

    assert final_result["status"] == "ready", final_result["issues"]
    assert final_result["metrics"]["anchoringCoverage"] == 1.0
