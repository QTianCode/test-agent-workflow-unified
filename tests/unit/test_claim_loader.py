from pathlib import Path

import yaml

from app.prd_analysis import semantic_assets


def _fixture(req_dir: Path) -> Path:
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (source / "p.facts.yaml").write_text(
        yaml.safe_dump(
            {
                "claims": [
                    {
                        "id": "C-001",
                        "text": "商家有责取消先进入履约中",
                        "classification": "fact",
                        "evidence": [
                            {
                                "type": "text",
                                "page": "p",
                                "source": "source/prd/p.normalized.md",
                                "quote": "商家有责取消先进入履约中",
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
    (source / "p.normalized.md").write_text("商家有责取消先进入履约中", encoding="utf-8")
    return source


def test_load_claims_is_public_and_keeps_legacy_alias(tmp_path: Path) -> None:
    source = _fixture(tmp_path / "REQ-T")

    claims = semantic_assets.load_claims(source)

    assert [item["id"] for item in claims] == ["C-001"]
    assert semantic_assets._load_claims is semantic_assets.load_claims
