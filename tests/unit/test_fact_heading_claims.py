from pathlib import Path

from app.prd_analysis.fact_model import extract_claims


def _write_page(prd_dir: Path, name: str, text: str) -> None:
    prd_dir.mkdir(parents=True, exist_ok=True)
    (prd_dir / f"{name}.normalized.md").write_text(text, encoding="utf-8")


def test_heading_lines_become_claims_without_markdown_markers(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-H"
    prd_dir = req_dir / "source" / "prd"
    _write_page(
        prd_dir,
        "写在前面",
        "用户端\n## 1、需要新增“履约中”状态\n## 2、C端需要新增履约中的展示\n",
    )

    claims = extract_claims(req_dir)["claims"]
    texts = [claim["text"] for claim in claims]

    assert "1、需要新增“履约中”状态" in texts
    assert "2、C端需要新增履约中的展示" in texts
    assert all(not text.startswith("#") for text in texts)

    heading_claim = next(
        claim for claim in claims if claim["text"] == "1、需要新增“履约中”状态"
    )
    assert heading_claim["evidence"][0]["quote"] == "1、需要新增“履约中”状态"
    assert heading_claim["evidence"][0]["source"] == "source/prd/写在前面.normalized.md"


def test_blank_headings_and_separators_are_still_noise(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-H"
    prd_dir = req_dir / "source" / "prd"
    _write_page(
        prd_dir,
        "p",
        "##\n###   \n---\n[图片] images/u1.png\n真实业务句子\n",
    )

    texts = [claim["text"] for claim in extract_claims(req_dir)["claims"]]

    assert texts == ["真实业务句子"]
