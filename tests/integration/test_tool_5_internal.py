from pathlib import Path

import yaml

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def _testcase() -> dict:
    return {
        "id": "TC-9001",
        "title": "订单查询",
        "expectedResult": "订单列表可见",
        "steps": [
            {
                "step": 1,
                "action": "navigate",
                "target": {"url": "http://localhost:8080/order-query.html"},
            },
            {
                "step": 2,
                "action": "click",
                "target": {"kind": "role", "role": "button", "name": "查询"},
            },
        ],
        "expected": [
            {"kind": "visible", "locator": {"kind": "text", "text": "订单列表"}}
        ],
    }


def test_ui_automation_compiles_case_without_external_project(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path)

    result = service.run_ui_automation(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={"testcase": _testcase(), "execute": False},
        )
    )

    assert result.status == "awaiting_review"
    assert result.asset_path.parts[-3:] == (
        "automation",
        "cases",
        result.asset_path.name,
    )
    case = yaml.safe_load(result.asset_path.read_text(encoding="utf-8"))
    assert case["schemaVersion"] == "case.v1"
    assert result.tool_run.report_path.is_file()


def test_ui_automation_does_not_claim_execution_before_internal_bridge(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path)

    result = service.run_ui_automation(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={"testcase": _testcase(), "execute": True},
        )
    )

    assert result.status in {"blocked", "failed"}
    assert result.status != "passed"
    assert result.message
