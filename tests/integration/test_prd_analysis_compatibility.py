from pathlib import Path

from bs4 import BeautifulSoup

from app.prd_analysis.prd_gate import evaluate_quality
from app.prd_analysis.prd_normalize import html_to_markdown, mark_off_canvas_images
from app.prd_analysis.vision_extract import normalize_vision_response


def test_migrated_prd_normalizer_keeps_html_semantics() -> None:
    soup = BeautifulSoup("<h1>Order detail</h1><p>Shows order status</p>", "html.parser")
    markdown = html_to_markdown(soup)

    assert "Order detail" in markdown
    assert "Shows order status" in markdown


def test_migrated_prd_quality_gate_preserves_blocking_behavior() -> None:
    result = evaluate_quality(
        pages=["p1", "p2"],
        mapped_pages=["p1"],
        assets=[{"id": "REQ-1", "claims": ["C-1"]}],
        summary_text="# 报告\nREQ-1",
        claims=[{"id": "C-1", "evidence": [{"source": "p1.md"}]}],
    )

    assert result["status"] == "blocked"
    assert result["metrics"]["pageCoverage"] == 0.5


def test_migrated_visual_parser_keeps_structured_failure() -> None:
    result = normalize_vision_response(
        "{not-json",
        page="订单页",
        image="images/order.png",
    )

    assert result["status"] == "unavailable"
    assert result["error"] == "invalid_json"


def test_migrated_off_canvas_marker_does_not_mark_ui_icon() -> None:
    elements = [
        {"scriptId": "u1", "type": "imageBox", "y": -100, "image": "source/prd/images/ref.png"},
        {"scriptId": "u2", "type": "radioButton", "y": -100, "image": "source/prd/images/icon.svg"},
    ]
    image_rows = [{"y": -100, "img": "images/ref.png", "off": True}]

    assert mark_off_canvas_images(elements, image_rows) == 1
    assert elements[0]["offCanvas"] is True
    assert "offCanvas" not in elements[1]
