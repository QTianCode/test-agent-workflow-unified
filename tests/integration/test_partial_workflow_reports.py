from pathlib import Path

from app.workflow.reporting import write_delivery_report
from app.workflow.run_store import ToolRunStore, WorkflowRunStore


def test_tools_2_4_5_can_form_a_later_partial_workflow(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-026"
    tool_run = ToolRunStore(req_dir).create(
        tool="testcase-generation",
        invocation_mode="standalone",
        status="awaiting_review",
        inputs={"source": "requirement/input.yaml"},
        outputs=["testcase/order-detail.yaml"],
    )

    workflow = WorkflowRunStore(req_dir).create(
        selected_tools=["testcase-generation", "completeness-review", "ui-automation"],
        stages={
            "prd_analysis": {"status": "not_run"},
            "testcase_generation": {
                "status": "reused",
                "sourceToolRunId": tool_run.tool_run_id,
            },
            "code_review": {"status": "not_run"},
            "completeness_review": {"status": "passed"},
            "ui_automation": {"status": "blocked"},
            "coverage": {"status": "not_run"},
        },
    )
    delivery = write_delivery_report(req_dir, stages=workflow.stages)

    assert workflow.workflow_run_id.startswith("WORKFLOWRUN-")
    assert "reused" in delivery.read_text(encoding="utf-8")
    assert "blocked" in delivery.read_text(encoding="utf-8")
    assert "code_review" in delivery.read_text(encoding="utf-8")
