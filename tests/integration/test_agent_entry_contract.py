from pathlib import Path

import pytest

from app.workflow.service import ToolRequest, UnifiedWorkflowService


ROOT = Path(__file__).parents[2]


def test_agent_guidance_identifies_all_entry_points_and_report_layers() -> None:
    guide = (ROOT / "agent" / "AI_GUIDE.md").read_text(encoding="utf-8")

    for marker in (
        "Agent",
        "CLI",
        "向导",
        "工具级报告",
        "流程级报告",
        "requirements/",
        "独立调用",
        "审核",
    ):
        assert marker in guide


def test_each_tool_has_an_internal_skill() -> None:
    for name in (
        "prd-analysis",
        "testcase-generation",
        "code-review",
        "completeness-review",
        "ui-automation",
    ):
        path = ROOT / "agent" / "skills" / name / "SKILL.md"
        assert path.is_file(), name
        assert path.read_text(encoding="utf-8").strip()


def test_service_exposes_five_independent_tool_methods() -> None:
    service = UnifiedWorkflowService(ROOT / "requirements")

    for method_name in (
        "run_prd_analysis",
        "run_testcase_generation",
        "run_code_review",
        "run_completeness_review",
        "run_ui_automation",
    ):
        assert callable(getattr(service, method_name))


def test_service_rejects_missing_ui_input_without_faking_success(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path)

    with pytest.raises(ValueError, match="requires inputs.testcase"):
        service.run_ui_automation(ToolRequest(requirement_id="REQ-026", inputs={}))
