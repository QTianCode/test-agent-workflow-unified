from pathlib import Path

import yaml

from app.workflow.reporting import write_delivery_report, write_workflow_report
from app.workflow.run_store import ToolRunStore, WorkflowRunStore


def test_standalone_tool_run_writes_tool_report_only(tmp_path: Path) -> None:
    tool_store = ToolRunStore(tmp_path / "REQ-026")

    result = tool_store.create(
        tool="testcase-generation",
        invocation_mode="standalone",
        status="awaiting_review",
        inputs={"source": "requirement/input.yaml"},
        outputs=["testcase/order-detail.yaml"],
    )

    assert result.report_path.is_file()
    assert result.run_path.is_file()
    assert not (tmp_path / "REQ-026" / "DELIVERY.md").exists()

    run = yaml.safe_load(result.run_path.read_text(encoding="utf-8"))
    assert run["toolRunId"] == result.tool_run_id
    assert run["invocationMode"] == "standalone"
    assert run["status"] == "awaiting_review"


def test_later_workflow_reuses_immutable_tool_run(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-026"
    tool_store = ToolRunStore(req_dir)
    tool_result = tool_store.create(
        tool="testcase-generation",
        invocation_mode="standalone",
        status="passed",
        inputs={"source": "requirement/input.yaml"},
        outputs=["testcase/order-detail.yaml"],
    )
    original_report = tool_result.report_path.read_text(encoding="utf-8")

    workflow = WorkflowRunStore(req_dir).create(
        selected_tools=["testcase-generation", "completeness-review", "ui-automation"],
        stages={
            "testcase_generation": {
                "status": "reused",
                "sourceToolRunId": tool_result.tool_run_id,
            },
            "completeness_review": {"status": "awaiting_review"},
            "ui_automation": {"status": "not_run"},
        },
    )

    assert workflow.report_path.is_file()
    assert tool_result.report_path.read_text(encoding="utf-8") == original_report
    data = yaml.safe_load(workflow.run_path.read_text(encoding="utf-8"))
    assert data["stages"]["testcase_generation"]["sourceToolRunId"] == tool_result.tool_run_id


def test_workflow_report_distinguishes_not_run_and_reused(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-026"
    workflow = WorkflowRunStore(req_dir).create(
        selected_tools=["testcase-generation", "completeness-review"],
        stages={
            "testcase_generation": {"status": "reused"},
            "completeness_review": {"status": "passed"},
            "ui_automation": {"status": "not_run"},
        },
    )

    report = workflow.report_path.read_text(encoding="utf-8")
    assert "reused" in report
    assert "not_run" in report
    assert "passed" in report


def test_delivery_report_does_not_claim_unexecuted_stages(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-026"
    path = write_delivery_report(
        req_dir,
        stages={
            "testcase_generation": {"status": "passed"},
            "completeness_review": {"status": "not_run"},
            "ui_automation": {"status": "blocked"},
        },
    )

    text = path.read_text(encoding="utf-8")
    assert "not_run" in text
    assert "blocked" in text
    assert "未执行" in text or "not_run" in text
