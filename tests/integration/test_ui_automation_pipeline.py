from pathlib import Path

import yaml

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def _nl_case() -> dict:
    return {
        "id": "asset-tc-nl-001",
        "title": "履约中状态展示",
        "priority": "P1",
        "type": "functional",
        "preconditions": ["已打开锁单详情页"],
        "expectedResult": "页面展示履约中状态",
        "steps": [
            {"step": 1, "action": "navigate", "target": {"url": "https://example.com/order"}},
            {"step": 2, "action": "click", "target": {"kind": "nl", "description": "履约中入口"}},
        ],
        "expected": [{"kind": "visible", "locator": {"kind": "text", "text": "履约中"}}],
    }


def test_nl_locator_yields_structured_blocked_result(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path / "requirements")

    result = service.run_ui_automation(
        ToolRequest(requirement_id="REQ-026", inputs={"testcase": _nl_case()})
    )

    assert result.status == "blocked"
    assert "Harness" in result.message or "定位" in result.message

    report_path = tmp_path / "requirements" / "REQ-026" / "automation" / "compile-report.yaml"
    assert report_path.is_file()
    report = yaml.safe_load(report_path.read_text(encoding="utf-8"))
    entry = report["testcases"][0]
    assert entry["status"] == "blocked"
    assert entry["testcaseId"] == "asset-tc-nl-001"
    assert entry["issues"][0]["code"] == "CASE_COMPILE_FAILED"


def test_compilable_case_reports_awaiting_review(tmp_path: Path) -> None:
    case = {
        "id": "asset-tc-ok-001",
        "title": "状态展示",
        "priority": "P1",
        "type": "functional",
        "expectedResult": "页面展示履约中",
        "steps": [
            {"step": 1, "action": "navigate", "target": {"url": "https://example.com/order"}},
            {"step": 2, "action": "click", "target": {"kind": "text", "text": "履约中"}},
        ],
        "expected": [{"kind": "visible", "locator": {"kind": "text", "text": "履约中"}}],
    }
    service = UnifiedWorkflowService(tmp_path / "requirements")

    result = service.run_ui_automation(
        ToolRequest(requirement_id="REQ-026", inputs={"testcase": case})
    )

    assert result.status == "awaiting_review"
    assert result.asset_path.is_file()
    report_path = tmp_path / "requirements" / "REQ-026" / "automation" / "compile-report.yaml"
    report = yaml.safe_load(report_path.read_text(encoding="utf-8"))
    assert report["testcases"][0]["testcaseId"] == "asset-tc-ok-001"
