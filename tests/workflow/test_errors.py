"""统一错误对象契约：错误码目录、固定退出码与结构化字段。"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT))

from app.workflow.compat.errors import (  # noqa: E402
    ERROR_CATALOG,
    EXIT_AWAITING_REVIEW,
    EXIT_BLOCKED,
    EXIT_FAILED,
    EXIT_OK,
    EXIT_USAGE,
    REQUIRED_ERROR_CODES,
    WorkflowError,
)


def test_exit_code_constants_are_fixed():
    """退出码是与 CI/脚本的固定契约，不得漂移。"""
    assert (EXIT_OK, EXIT_FAILED, EXIT_USAGE, EXIT_BLOCKED, EXIT_AWAITING_REVIEW) == (0, 1, 2, 3, 4)


def test_catalog_covers_every_required_code():
    missing = sorted(set(REQUIRED_ERROR_CODES) - set(ERROR_CATALOG))
    assert not missing, f"缺少错误码：{missing}"


def test_usage_errors_exit_with_code_2():
    for code in ("INVALID_ARGUMENT", "UNKNOWN_COMMAND", "REQ_DIR_NOT_FOUND"):
        assert ERROR_CATALOG[code].exit_code == EXIT_USAGE, code


def test_blocking_errors_exit_with_code_3():
    for code in (
        "CONFIG_NOT_FOUND",
        "CONFIG_INVALID",
        "REQUIREMENTS_ROOT_INVALID",
        "PYTHON_DEPENDENCY_MISSING",
        "NODE_NOT_FOUND",
        "CDP_NOT_AVAILABLE",
        "BROWSER_NOT_LOGGED_IN",
        "OUTPUT_NOT_WRITABLE",
        "VISION_NOT_CONFIGURED",
        "UI_AUTO_AGENT_NOT_CONFIGURED",
    ):
        assert ERROR_CATALOG[code].exit_code == EXIT_BLOCKED, code


def test_validation_errors_exit_with_code_1():
    for code in (
        "SOURCE_MISSING",
        "ASSET_SCHEMA_INVALID",
        "MANIFEST_INVALID",
        "PRD_NORMALIZE_FAILED",
        "VISION_RESPONSE_INVALID",
        "CASE_COMPILE_FAILED",
        "MCP_CALL_FAILED",
        "UI_RUN_FAILED",
    ):
        assert ERROR_CATALOG[code].exit_code == EXIT_FAILED, code


def test_every_catalog_entry_has_actionable_defaults():
    """没有建议动作的错误等于没告诉用户下一步，必须在目录层兜住。"""
    for code, spec in ERROR_CATALOG.items():
        assert spec.impact, f"{code} 缺少影响说明"
        assert spec.suggested_actions, f"{code} 缺少建议动作"


def test_error_to_dict_has_contract_fields():
    err = WorkflowError(code="CDP_NOT_AVAILABLE", message="远程调试不可用", stage="prd_analysis")
    payload = err.to_dict()

    assert payload["ok"] is False
    body = payload["error"]
    for key in (
        "code",
        "stage",
        "message",
        "impact",
        "recoverable",
        "suggestedActions",
        "resumeFrom",
        "details",
    ):
        assert key in body, f"缺少字段：{key}"

    assert body["code"] == "CDP_NOT_AVAILABLE"
    assert body["stage"] == "prd_analysis"
    assert body["message"] == "远程调试不可用"
    assert body["recoverable"] is True
    assert body["suggestedActions"], "目录级建议应作为默认值填充"


def test_exit_code_and_recoverable_follow_catalog_by_default():
    err = WorkflowError(code="OUTPUT_NOT_WRITABLE", message="目录不可写")
    assert err.exit_code == EXIT_BLOCKED
    assert err.recoverable is True
    assert err.impact


def test_explicit_values_override_catalog_defaults():
    err = WorkflowError(
        code="UI_RUN_FAILED",
        message="执行失败",
        recoverable=False,
        impact="自定义影响",
        suggested_actions=["自定义动作"],
    )
    assert err.recoverable is False
    assert err.impact == "自定义影响"
    assert err.suggested_actions == ["自定义动作"]


def test_unknown_code_is_rejected_early():
    """未登记的错误码必须立刻暴露，避免打出一堆无法归类的错误。"""
    with pytest.raises(ValueError):
        WorkflowError(code="NOT_A_REAL_CODE", message="x")


def test_resume_from_and_details_are_carried_through():
    err = WorkflowError(
        code="MANIFEST_INVALID",
        message="manifest 非法",
        resume_from="workflow status requirements/REQ-023",
        details={"path": "requirements/REQ-023/manifest.yaml"},
    )
    body = err.to_dict()["error"]
    assert body["resumeFrom"] == "workflow status requirements/REQ-023"
    assert body["details"] == {"path": "requirements/REQ-023/manifest.yaml"}


def test_error_is_raisable_and_str_is_readable():
    with pytest.raises(WorkflowError) as excinfo:
        raise WorkflowError(code="SOURCE_MISSING", message="缺少源文件")
    assert "SOURCE_MISSING" in str(excinfo.value)
    assert "缺少源文件" in str(excinfo.value)
