from pathlib import Path

from app.ui_automation.compiler.compile import compile_testcase, validate_case


def _testcase() -> dict:
    return {
        "schemaVersion": "testassets.v1",
        "id": "TC-9001",
        "reqId": "REQ-900",
        "title": "Order query",
        "priority": "P1",
        "type": "functional",
        "expectedResult": "Order list is visible",
        "steps": [
            {
                "step": 1,
                "action": "navigate",
                "target": {"url": "http://localhost:8080/order-query.html"},
            },
            {
                "step": 2,
                "action": "click",
                "target": {"kind": "role", "role": "button", "name": "Search"},
            },
        ],
        "expected": [
            {"kind": "visible", "locator": {"kind": "text", "text": "Order list"}}
        ],
    }


def test_compiler_does_not_require_external_ui_project() -> None:
    result = compile_testcase(_testcase())

    assert result.case is not None
    assert validate_case(result.case) == []
    assert result.case["schemaVersion"] == "case.v1"


def test_compiler_keeps_deterministic_case_name_and_contract() -> None:
    first = compile_testcase(_testcase())
    second = compile_testcase(_testcase())

    assert first.caseName == second.caseName
    assert first.case == second.case
