"""五道门禁串联回归：真实需求目录必须整体通过，且每个门禁都实际跑过。"""

from pathlib import Path

import pytest

from validate import validate_requirement_dir_result


ROOT = Path(__file__).resolve().parents[2]
REQ_DIR = ROOT / "requirements" / "REQ-20261110-order_lock_dsv4_1flash"

pytestmark = pytest.mark.skipif(not REQ_DIR.is_dir(), reason="串联回归依赖示例需求目录")


def test_full_chain_gates_pass_on_real_requirement() -> None:
    result = validate_requirement_dir_result(REQ_DIR)

    assert result["ok"] is True, result["lines"]

    gate_status = {
        "prd": result["gate"]["status"],
        "testcase": result["testcaseGate"]["status"],
        "review": result["reviewGate"]["status"],
        "impact": result["impactGate"]["status"],
        "automation": result["automationGate"]["status"],
    }
    for name, status in gate_status.items():
        assert status == "ready", f"{name} gate = {status}"

    assert result["gate"]["metrics"]["anchoringCoverage"] == 1.0
    assert result["testcaseGate"]["metrics"]["acceptanceCoverage"] == 1.0
    assert result["impactGate"]["metrics"]["riskCount"] >= 1
    assert result["automationGate"]["metrics"]["caseCount"] >= 0


def test_full_chain_reports_automation_handoff_gap() -> None:
    """工具⑤ 的 nl 用例必须被如实记为“需实时定位”，不能计入已自动化。"""
    result = validate_requirement_dir_result(REQ_DIR)

    advisories = {item["kind"] for item in result["automationGate"]["advisories"]}
    assert "automation_needs_live_locator" in advisories
