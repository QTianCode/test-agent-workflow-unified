from pathlib import Path

import yaml

from app.prd_analysis.semantic_assets import build_semantic_assets


def test_semantic_assets_preserve_dynamic_claims_and_flow_conditions(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-038"
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (source / "prd.pages.yaml").write_text(
        "pages:\n"
        "  - page: 写在前面.html\n    title: 写在前面\n    images: []\n"
        "  - page: 运营后台.html\n    title: 运营后台\n    images: []\n",
        encoding="utf-8",
    )
    (source / "写在前面.normalized.md").write_text(
        "商家有责取消/未按时送达，先进入“履约中”状态\n"
        "申诉完成或申诉期结束后，写入“已完结”状态和具体的完结详情\n",
        encoding="utf-8",
    )
    (source / "运营后台.normalized.md").write_text(
        "仅商家有责取消/未按时送达会进入履约中\n"
        "“履约中”为未完成态，因此锁单完结详情、违约方等字段均为/\n",
        encoding="utf-8",
    )
    (req_dir / "manifest.yaml").write_text(
        "reqId: REQ-038\nassets: {}\n",
        encoding="utf-8",
    )

    result = build_semantic_assets(req_dir)
    req_assets = [asset for asset in result["assets"] if asset["type"] == "requirement"]
    lifecycle = next(asset for asset in req_assets if "履约" in asset["title"])

    assert lifecycle["claims"]
    claim_texts = {claim["text"] for claim in lifecycle["claims"]}
    assert any("商家有责取消" in text for text in claim_texts)
    assert any("未按时送达" in text for text in claim_texts)
    assert lifecycle["acceptance"] == []
    assert lifecycle["scenarios"] == []
    assert lifecycle["analysisStatus"] == "draft"
