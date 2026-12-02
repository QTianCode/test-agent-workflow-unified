import json
from pathlib import Path

import yaml

from app.prd_analysis.evidence_pack import build_evidence_pack


def _fixture(req_dir: Path) -> None:
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        yaml.safe_dump(
            {
                "reqId": "REQ-T",
                "source": {
                    "indexUrl": "https://example/index.html",
                    "fetchedAt": "2026-11-10T11:17:01+08:00",
                },
                "pages": [
                    {"page": "A页.html", "title": "A页", "images": [], "offCanvasImages": []},
                    {
                        "page": "B页.html",
                        "title": "B页",
                        "images": ["images/b/u1.png"],
                        "offCanvasImages": ["images/b/u1.png"],
                    },
                ],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    claims = [
        ("C-001", "商家有责取消先进入履约中", "A页"),
        ("C-002", "赔偿金=首期租金¥1.00*30%=¥0.30", "B页"),
    ]
    for page in ("A页", "B页"):
        page_claims = [
            {
                "id": claim_id,
                "text": text,
                "classification": "fact",
                "evidence": [
                    {
                        "type": "text",
                        "page": page,
                        "source": f"source/prd/{page}.normalized.md",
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
            "\n".join(text for _cid, text, claim_page in claims if claim_page == page),
            encoding="utf-8",
        )
    (req_dir / "manifest.yaml").write_text("reqId: REQ-T\nassets: {}\n", encoding="utf-8")


def test_evidence_pack_indexes_pages_claims_and_quotes(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-T"
    _fixture(req_dir)

    pack = build_evidence_pack(req_dir)

    assert pack["reqId"] == "REQ-T"
    assert pack["factsHash"].startswith("sha256:")
    assert [page["title"] for page in pack["pages"]] == ["A页", "B页"]
    assert pack["pages"][1]["offCanvasImages"] == ["images/b/u1.png"]
    assert pack["pages"][0]["claimCount"] >= 1
    assert {"C-001", "C-002"} <= {claim["id"] for claim in pack["claims"]}

    lifecycle = next(claim for claim in pack["claims"] if claim["text"] == "商家有责取消先进入履约中")
    assert lifecycle["quotes"][0]["quote"] == "商家有责取消先进入履约中"
    assert lifecycle["quotes"][0]["source"] == "source/prd/A页.normalized.md"

    stats = pack["fetchStats"]
    assert stats["pages"] == 2
    assert stats["claims"] == len(pack["claims"])
    assert stats["images"] == 1
    assert stats["indexUrl"] == "https://example/index.html"


def test_evidence_pack_writes_draft_artifacts_without_business_copy(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-T"
    _fixture(req_dir)

    build_evidence_pack(req_dir)

    draft_dir = req_dir / "requirement" / ".draft"
    evidence = json.loads((draft_dir / "evidence.json").read_text(encoding="utf-8"))
    draft = (draft_dir / "需求分析汇总.draft.md").read_text(encoding="utf-8")

    assert evidence["reqId"] == "REQ-T"
    assert "DRAFT" in draft
    for chapter in (
        "需求背景",
        "核心功能",
        "交互流程",
        "数据设计",
        "异常场景处理",
        "验收标准",
        "技术风险与降级",
        "待确认项",
    ):
        assert chapter in draft
    assert "C-001" in draft
    assert "锁单保障" not in draft
    assert not (req_dir / "requirement" / "需求分析汇总.md").exists()


def test_page_claim_count_matches_underscored_stem_against_spaced_title(tmp_path: Path) -> None:
    """Axure keeps ``_`` in the file stem but a space in the display title.

    Claim attribution uses the stem, so a raw string comparison reports 0
    claims for such pages even though every claim exists.
    """
    req_dir = tmp_path / "REQ-T"
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        yaml.safe_dump(
            {
                "reqId": "REQ-T",
                "pages": [
                    {
                        "page": "商品搭配设置_搭配计划.html",
                        "title": "商品搭配设置 搭配计划",
                        "images": [],
                        "offCanvasImages": [],
                    }
                ],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    (source / "商品搭配设置_搭配计划.normalized.md").write_text(
        "计划名称必填，最多30字", encoding="utf-8"
    )
    (req_dir / "manifest.yaml").write_text("reqId: REQ-T\nassets: {}\n", encoding="utf-8")

    pack = build_evidence_pack(req_dir)

    assert pack["pages"][0]["title"] == "商品搭配设置 搭配计划"
    assert pack["pages"][0]["claimCount"] == sum(
        1 for claim in pack["claims"] if claim["page"] == "商品搭配设置_搭配计划"
    )
    assert pack["pages"][0]["claimCount"] >= 1
