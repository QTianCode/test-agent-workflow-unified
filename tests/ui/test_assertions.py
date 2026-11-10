"""断言映射：6 种真实断言 + hidden/disabled 等价表达；缺期望值一律丢弃并告警。"""
from __future__ import annotations

import pytest

from app.ui_automation.compiler.assertions import compile_assertions
from app.ui_automation.compiler.errors import CompileError
from app.ui_automation.compiler.models import ASSERTION_KINDS


def _compile(items):
    return compile_assertions(items, testcase_id="TC-9001")


def test_visible_defaults_to_expected_true():
    assertions, issues = _compile([{"kind": "visible", "locator": {"kind": "text", "text": "订单列表"}}])

    assert assertions == [
        {"kind": "visible", "target": {"kind": "text", "text": "订单列表"}, "expected": True}
    ]
    assert issues == []


def test_hidden_is_expressed_as_visible_false():
    """契约没有 hidden 断言；用 visible + expected:false 等价表达。"""
    assertions, issues = _compile([{"kind": "hidden", "locator": {"kind": "text", "text": "错误提示"}}])

    assert assertions == [
        {"kind": "visible", "target": {"kind": "text", "text": "错误提示"}, "expected": False}
    ]
    assert issues == []


def test_disabled_is_expressed_as_enabled_false():
    assertions, _ = _compile([{"kind": "disabled", "locator": {"kind": "role", "role": "button", "name": "提交"}}])

    assert assertions[0]["kind"] == "enabled"
    assert assertions[0]["expected"] is False


def test_enabled_and_exists_are_supported():
    assertions, _ = _compile(
        [
            {"kind": "enabled", "locator": {"kind": "role", "role": "button", "name": "提交"}},
            {"kind": "exists", "locator": {"kind": "text", "text": "订单号"}},
        ]
    )

    assert [item["kind"] for item in assertions] == ["enabled", "exists"]
    assert all(item["expected"] is True for item in assertions)


def test_text_assertion_with_locator_and_value():
    assertions, issues = _compile(
        [{"kind": "text", "locator": {"kind": "text", "text": "状态"}, "expected": "已支付"}]
    )

    assert assertions == [
        {"kind": "text", "target": {"kind": "text", "text": "状态"}, "expected": "已支付"}
    ]
    assert issues == []


def test_text_assertion_without_locator_is_allowed():
    """Harness 会把「text + expected、无 locator」理解为"存在该文本的可见元素"。"""
    assertions, issues = _compile([{"kind": "text", "expected": "暂无订单"}])

    assert assertions == [{"kind": "text", "expected": "暂无订单"}]
    assert issues == []


def test_text_assertion_without_expected_is_dropped_with_a_warning():
    """TC schema 目前承载不了期望值；绝不能退化成 expected="undefined"。"""
    assertions, issues = _compile([{"kind": "text", "locator": {"kind": "text", "text": "状态"}}])

    assert assertions == []
    assert len(issues) == 1
    assert issues[0].severity == "warning"
    assert issues[0].code == "ASSERTION_NEEDS_EXPECTED"
    assert "expectedResult" in issues[0].message


def test_value_assertion_requires_a_value():
    assertions, issues = _compile([{"kind": "value", "locator": {"kind": "label", "label": "手机号"}}])

    assert assertions == []
    assert issues[0].code == "ASSERTION_NEEDS_EXPECTED"


def test_url_assertion_has_no_locator_and_needs_a_value():
    assertions, issues = _compile([{"kind": "url", "expected": "http://localhost:8080/home"}])

    assert assertions == [{"kind": "url", "expected": "http://localhost:8080/home"}]
    assert issues == []

    dropped, drop_issues = _compile([{"kind": "url", "locator": {"kind": "text", "text": "x"}}])
    assert dropped == []
    assert drop_issues[0].code == "ASSERTION_NEEDS_EXPECTED"


def test_count_assertion_is_unsupported_and_dropped_not_faked():
    """计划要求 count，但契约没有该能力；伪造一个近似断言比丢弃更危险。"""
    assertions, issues = _compile([{"kind": "count", "locator": {"kind": "role", "role": "row"}}])

    assert assertions == []
    assert issues[0].code == "ASSERTION_UNSUPPORTED"
    assert "count" in issues[0].message
    assert "visible" in issues[0].message


def test_unknown_assertion_kind_is_a_hard_failure():
    with pytest.raises(CompileError) as excinfo:
        _compile([{"kind": "screenshot-diff", "locator": {"kind": "text", "text": "x"}}])

    assert excinfo.value.code == "CASE_COMPILE_FAILED"
    assert "screenshot-diff" in excinfo.value.message


def test_nl_assertion_locator_is_dropped_with_a_warning():
    assertions, issues = _compile([{"kind": "visible", "locator": {"kind": "nl", "description": "右上角按钮"}}])

    assert assertions == []
    assert issues[0].code == "ASSERTION_DROPPED"
    assert "Harness" in issues[0].message


def test_missing_locator_on_boolean_assertion_is_a_hard_failure():
    with pytest.raises(CompileError) as excinfo:
        _compile([{"kind": "visible"}])

    assert "缺少 locator" in excinfo.value.message


def test_missing_kind_is_a_hard_failure():
    with pytest.raises(CompileError) as excinfo:
        _compile([{"locator": {"kind": "text", "text": "x"}}])

    assert "缺少 kind" in excinfo.value.message


def test_issue_carries_the_index_path():
    _assertions, issues = _compile(
        [
            {"kind": "visible", "locator": {"kind": "text", "text": "a"}},
            {"kind": "count", "locator": {"kind": "text", "text": "b"}},
        ]
    )

    assert issues[0].path == "expected[1]"
    assert issues[0].testcaseId == "TC-9001"


def test_all_supported_kinds_are_actually_accepted():
    """ASSERTION_KINDS 里的每一个都要能编译出来，避免"文档说支持、实现没实现"。"""
    locator = {"kind": "text", "text": "目标"}
    items = []
    for kind in ASSERTION_KINDS:
        if kind == "url":
            items.append({"kind": kind, "expected": "http://localhost:8080/x"})
        elif kind in ("text", "value"):
            items.append({"kind": kind, "locator": locator, "expected": "值"})
        else:
            items.append({"kind": kind, "locator": locator})

    assertions, issues = _compile(items)

    assert issues == []
    assert [item["kind"] for item in assertions] == list(ASSERTION_KINDS)
