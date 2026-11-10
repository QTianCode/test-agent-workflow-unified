from pathlib import Path
from datetime import datetime, timezone, timedelta
import re

import yaml

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def test_prd_service_normalizes_local_html_into_requirement_workspace(tmp_path: Path) -> None:
    source = tmp_path / "order.html"
    source.write_text(
        "<html><body><h1>订单查询</h1><p>订单列表可见</p></body></html>",
        encoding="utf-8",
    )

    result = UnifiedWorkflowService(tmp_path / "requirements").run_prd_analysis(
        ToolRequest(
            requirement_id="order_lock",
            inputs={"title": "订单查询", "sourcePath": str(source)},
        )
    )

    req_id = f"REQ-{(datetime.now(timezone.utc) + timedelta(hours=8)).strftime('%Y%m%d')}-order_lock"
    req_dir = tmp_path / "requirements" / req_id
    assert result.status == "awaiting_review"
    assert (req_dir / "source" / "prd" / "order.normalized.md").is_file()
    assert (req_dir / "requirement" / "summary.md").is_file()
    assert (req_dir / "manifest.yaml").is_file()
    asset = yaml.safe_load(result.asset_path.read_text(encoding="utf-8"))
    assert asset["type"] == "requirement"
    assert "订单列表可见" in asset["summary"]
    assert asset["analysisStatus"] == "needs_agent_review"


def test_prd_service_consumes_existing_axure_capture(tmp_path: Path) -> None:
    req_dir = tmp_path / "requirements" / "REQ-026"
    source_dir = req_dir / "source" / "prd"
    source_dir.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        "pages:\n  - page: order.html\n    title: 订单页\n    images: []\n",
        encoding="utf-8",
    )
    (source_dir / "order.facts.yaml").write_text(
        "claims:\n"
        "  - id: C-001\n"
        "    text: 订单进入履约中状态\n"
        "    classification: fact\n"
        "    evidence:\n"
        "      - type: text\n"
        "        page: 订单页\n"
        "        source: source/prd/order.normalized.md\n"
        "        quote: 订单进入履约中状态\n"
        "        confidence: 1.0\n"
        "    conflicts_with: []\n",
        encoding="utf-8",
    )
    (source_dir / "order.normalized.md").write_text("订单进入履约中状态", encoding="utf-8")
    (req_dir / "manifest.yaml").write_text(
        "reqId: REQ-026\nassets: {}\n", encoding="utf-8"
    )

    result = UnifiedWorkflowService(tmp_path / "requirements").run_prd_analysis(
        ToolRequest(requirement_id="REQ-026", inputs={"title": "履约状态"})
    )

    assert result.status == "awaiting_review"
    assert list((req_dir / "requirement").glob("*.yaml"))

    draft_dir = req_dir / "requirement" / ".draft"
    assert (draft_dir / "evidence.json").is_file()
    draft = (draft_dir / "需求分析汇总.draft.md").read_text(encoding="utf-8")
    assert "DRAFT" in draft
    assert "异常场景处理" in draft
    assert not (req_dir / "requirement" / "需求分析汇总.md").exists()

    manifest = yaml.safe_load((req_dir / "manifest.yaml").read_text(encoding="utf-8"))
    assert manifest["fidelity"]["analysisStatus"] == "draft"

    asset = yaml.safe_load(next((req_dir / "requirement").glob("*.yaml")).read_text(encoding="utf-8"))
    assert asset["analysisStatus"] == "draft"
