from pathlib import Path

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
            requirement_id="REQ-026",
            inputs={"title": "订单查询", "sourcePath": str(source)},
        )
    )

    req_dir = tmp_path / "requirements" / "REQ-026"
    assert result.status == "awaiting_review"
    assert (req_dir / "source" / "prd" / "order.normalized.md").is_file()
    assert (req_dir / "requirement" / "summary.md").is_file()
    assert (req_dir / "manifest.yaml").is_file()
    asset = yaml.safe_load(result.asset_path.read_text(encoding="utf-8"))
    assert asset["type"] == "requirement"
    assert "订单列表可见" in asset["summary"]
    assert asset["analysisStatus"] == "needs_agent_review"
