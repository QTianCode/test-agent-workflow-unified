from pathlib import Path

import yaml

from app.prd_analysis.semantic_assets import build_semantic_assets


def _write_fixture(req_dir: Path) -> None:
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        "pages:\n"
        "  - page: 写在前面.html\n    title: 写在前面\n    images: []\n"
        "  - page: c端.html\n    title: c端\n    images: []\n"
        "  - page: 运营后台.html\n    title: 运营后台\n    images: []\n",
        encoding="utf-8",
    )
    claims = [
        ("C-001", "商家有责取消先进入履约中状态", "写在前面"),
        ("C-002", "订单未按时送达先进入履约中状态", "写在前面"),
        ("C-003", "申诉完成或申诉期结束后进入已完结", "写在前面"),
        ("C-004", "对应完结详情触发赔偿打款", "写在前面"),
        ("C-005", "赔偿金 = 首期租金 ¥1.00*30%=¥0.30", "c端"),
        ("C-006", "预计24小时内审核完成，1-3个工作日内到账", "c端"),
        ("C-007", "赔偿转账已取消，存在异议", "c端"),
        ("C-008", "仅商家有责取消/未按时送达会进入履约中", "运营后台"),
    ]
    for page in ("写在前面", "c端", "运营后台"):
        page_claims = [
            {
                "id": claim_id,
                "text": text,
                "classification": "fact",
                "evidence": [
                    {
                        "type": "text",
                        "page": claim_page,
                        "source": f"source/prd/{claim_page}.normalized.md",
                        "quote": text,
                        "confidence": 1.0,
                    }
                ],
                "conflicts_with": [],
            }
            for claim_id, text, claim_page in claims
            if claim_page == page
        ]
        (source / f"{page}.facts.yaml").write_text(
            yaml.safe_dump({"claims": page_claims}, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        (source / f"{page}.normalized.md").write_text(
            "\n".join(item[1] for item in claims if item[2] == page),
            encoding="utf-8",
        )
    (req_dir / "manifest.yaml").write_text(
        "reqId: REQ-TEST\nassets: {}\n",
        encoding="utf-8",
    )


def test_semantic_assets_are_shells_awaiting_agent(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-TEST"
    _write_fixture(req_dir)

    result = build_semantic_assets(req_dir)
    lifecycle = next(
        asset for asset in result["assets"]
        if asset["id"] == "asset-req-fulfillment-status"
    )

    assert lifecycle["claims"], "claim 归属必须保留"
    assert lifecycle["acceptance"] == []
    assert lifecycle["acceptanceRefs"] == []
    assert lifecycle["scenarios"] == []
    assert lifecycle["openQuestions"] == []
    assert lifecycle["analysisStatus"] == "draft"
    assert set(lifecycle["pendingAgent"]) >= {
        "acceptance",
        "scenarios",
        "openQuestions",
        "risk.rationale",
    }
    assert lifecycle["risk"]["businessImpact"] == "high"
    assert lifecycle["risk"]["rationale"] == []
    assert result["assets"]
    assert not (req_dir / "requirement" / "需求分析汇总.md").exists()


def test_unrelated_prd_gets_no_builtin_topic_shells(tmp_path: Path) -> None:
    """与本仓库内置主题无关的 PRD 不得被塞进锁单主题的空壳资产。"""
    req_dir = tmp_path / "REQ-PAIRING"
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        "pages:\n"
        "  - page: 写在前面.html\n    title: 写在前面\n    images: []\n"
        "  - page: 下单链路.html\n    title: 下单链路\n    images: []\n",
        encoding="utf-8",
    )
    claims = [
        ("C-001", "APP、品牌、闲鱼、新生活号", "写在前面"),
        ("C-002", "商品押金的最高的为母订单，走下单链路", "写在前面"),
        ("C-003", "子订单不走下单链路，写死旧链路ID：111", "写在前面"),
        ("C-004", "样式异常，一起优化", "下单链路"),
    ]
    for page in ("写在前面", "下单链路"):
        page_claims = [
            {
                "id": claim_id,
                "text": text,
                "classification": "fact",
                "evidence": [
                    {
                        "type": "text",
                        "page": claim_page,
                        "source": f"source/prd/{claim_page}.normalized.md",
                        "quote": text,
                        "confidence": 1.0,
                    }
                ],
                "conflicts_with": [],
            }
            for claim_id, text, claim_page in claims
            if claim_page == page
        ]
        (source / f"{page}.facts.yaml").write_text(
            yaml.safe_dump({"claims": page_claims}, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        (source / f"{page}.normalized.md").write_text(
            "\n".join(item[1] for item in claims if item[2] == page),
            encoding="utf-8",
        )
    (req_dir / "manifest.yaml").write_text("reqId: REQ-PAIRING\nassets: {}\n", encoding="utf-8")

    result = build_semantic_assets(req_dir)
    requirement_assets = [
        asset for asset in result["assets"] if asset["type"] == "requirement"
    ]

    assert [asset["id"] for asset in requirement_assets] == ["asset-req-general"]
    assert requirement_assets[0]["claims"], "未归类兜底仍需保留全部 claim"
    titles = {asset["title"] for asset in result["assets"]}
    assert not any("锁单" in title or "违约金" in title for title in titles)


def test_unmatched_claims_fall_back_to_general_asset(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-TEST"
    _write_fixture(req_dir)
    (req_dir / "source" / "prd" / "写在前面.facts.yaml").write_text(
        yaml.safe_dump(
            {
                "claims": [
                    {
                        "id": "C-900",
                        "text": "本文档用于对齐三方排期与评审节奏",
                        "classification": "fact",
                        "evidence": [
                            {
                                "type": "text",
                                "page": "写在前面",
                                "source": "source/prd/写在前面.normalized.md",
                                "quote": "本文档用于对齐三方排期与评审节奏",
                                "confidence": 1.0,
                            }
                        ],
                        "conflicts_with": [],
                    }
                ]
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    result = build_semantic_assets(req_dir)
    general = next(
        (asset for asset in result["assets"] if asset["id"] == "asset-req-general"), None
    )

    assert general is not None
    assert [claim["id"] for claim in general["claims"]] == ["C-900"]
    assert general["analysisStatus"] == "draft"


def test_ui_inventory_classifies_controls_and_preserves_evidence(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-TEST"
    _write_fixture(req_dir)
    source = req_dir / "source" / "prd"
    (source / "c端.normalized.md").write_text(
        "【弹窗：锁单保障履约中】\n我知道了\n履约中\n赔偿受理中\n",
        encoding="utf-8",
    )
    (source / "c端.facts.yaml").write_text(
        yaml.safe_dump(
            {
                "claims": [
                    {
                        "id": f"C-UI-{index:03d}",
                        "text": text,
                        "classification": "fact",
                        "evidence": [{"type": "text", "page": "c端", "quote": text}],
                    }
                    for index, text in enumerate(
                        ("【弹窗：锁单保障履约中】", "我知道了", "履约中", "赔偿受理中"),
                        1,
                    )
                ]
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    result = build_semantic_assets(req_dir)
    ui = next(
        asset for asset in result["assets"]
        if asset["type"] == "ui_inventory" and asset["page"] == "c端"
    )
    types = [element["type"] for element in ui["elements"]]

    assert types == ["dialog", "button", "status", "timeline"]
    assert all(element["evidence"] for element in ui["elements"])
