"""locator 编译：语义 locator 放行、css/xpath 拒绝、nl 不伪造。"""
from __future__ import annotations

import pytest

from app.ui_automation.compiler.errors import CompileError
from app.ui_automation.compiler.locators import compile_locator


def _compile(locator, path="target"):
    return compile_locator(locator, testcase_id="TC-9001", step=2, path=path)


@pytest.mark.parametrize(
    "locator,expected",
    [
        ({"kind": "role", "role": "button", "name": "查询"}, {"kind": "role", "role": "button", "name": "查询"}),
        ({"kind": "role", "role": "textbox"}, {"kind": "role", "role": "textbox"}),
        ({"kind": "text", "text": "订单列表"}, {"kind": "text", "text": "订单列表"}),
        ({"kind": "text", "text": "订单", "exact": False}, {"kind": "text", "text": "订单", "exact": False}),
        ({"kind": "label", "label": "手机号"}, {"kind": "label", "label": "手机号"}),
    ],
)
def test_semantic_locators_compile_through(locator, expected):
    compiled, review = _compile(locator)

    assert review is None
    assert compiled == expected


def test_role_name_is_omitted_when_absent():
    """role 的 name 是可选的；不要写 name: None 这种假值。"""
    compiled, _ = _compile({"kind": "role", "role": "button"})

    assert "name" not in compiled


@pytest.mark.parametrize("kind,field", [("css", "selector"), ("xpath", "expr")])
def test_css_and_xpath_are_rejected_by_project_convention(kind, field):
    with pytest.raises(CompileError) as excinfo:
        _compile({"kind": kind, field: "#submit"})

    assert excinfo.value.code == "CASE_COMPILE_FAILED"
    assert kind in excinfo.value.message
    assert excinfo.value.testcaseId == "TC-9001"
    assert excinfo.value.step == 2
    assert excinfo.value.path == "target.kind"


def test_nl_is_not_fabricated_into_a_selector():
    """nl 在外部契约里被排除在静态 case 之外，编译器必须交还 Harness 而不是猜 selector。"""
    compiled, review = _compile({"kind": "nl", "description": "页面右上角的查询按钮"})

    assert compiled is None
    assert review is not None
    assert "nl" in review
    assert "Harness" in review


def test_missing_required_field_points_at_the_exact_path():
    with pytest.raises(CompileError) as excinfo:
        _compile({"kind": "label"})

    assert excinfo.value.path == "target.label"
    assert "label" in excinfo.value.message


def test_blank_required_value_is_rejected():
    with pytest.raises(CompileError) as excinfo:
        _compile({"kind": "text", "text": "   "})

    assert excinfo.value.path == "target.text"


def test_missing_kind_is_rejected():
    with pytest.raises(CompileError) as excinfo:
        _compile({"role": "button"})

    assert excinfo.value.path == "target.kind"
    assert "kind" in excinfo.value.message


def test_unsupported_kind_is_rejected_with_the_supported_list():
    with pytest.raises(CompileError) as excinfo:
        _compile({"kind": "testId", "id": "x"})

    assert "role" in excinfo.value.message and "text" in excinfo.value.message


def test_non_object_locator_is_rejected():
    with pytest.raises(CompileError) as excinfo:
        _compile("查询按钮")

    assert "对象" in excinfo.value.message


def test_error_message_is_self_locating():
    """排障时不该再去猜是哪条用例、哪一步。"""
    with pytest.raises(CompileError) as excinfo:
        _compile({"kind": "css", "selector": "#x"})

    text = excinfo.value.formatted()
    assert "CASE_COMPILE_FAILED" in text
    assert "TC-9001" in text
    assert "步骤 2" in text
    assert "@target.kind" in text
