from pathlib import Path

import yaml

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def test_testcase_service_generates_four_reviewable_drafts(tmp_path: Path) -> None:
    result = UnifiedWorkflowService(tmp_path / "requirements").run_testcase_generation(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={
                "title": "履约中状态",
                "requirementAsset": {
                    "requirementId": "REQ-026",
                    "title": "履约中状态",
                    "claims": [{"id": "C-001", "text": "订单进入履约中状态"}],
                },
            },
        )
    )

    testcase_dir = tmp_path / "requirements" / "REQ-026" / "testcase"
    files = list(testcase_dir.glob("*.yaml"))
    assert len(files) == 4
    assert result.status == "awaiting_review"
    assert all(
        yaml.safe_load(path.read_text(encoding="utf-8"))["status"] == "needs_agent_review"
        for path in files
    )


def test_completeness_service_generates_static_review_from_testcases(tmp_path: Path) -> None:
    result = UnifiedWorkflowService(tmp_path / "requirements").run_completeness_review(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={
                "repo": str(tmp_path / "repo"),
                "testcases": [
                    {
                        "id": "asset-tc-001",
                        "title": "履约中状态",
                        "searchTerms": ["fulfillment_status"],
                    }
                ],
            },
        )
    )

    review = yaml.safe_load(result.asset_path.read_text(encoding="utf-8"))
    assert review["verification"] == "静态推断"
    assert review["testcaseIds"] == ["asset-tc-001"]
