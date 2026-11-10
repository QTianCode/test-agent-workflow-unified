"""动作映射：计划要求的 8 个动作都要有确定性落点，且不可编码时硬失败。"""
from __future__ import annotations

import pytest

from app.ui_automation.compiler.actions import (
    collect_required_inputs,
    compile_step,
    extract_entry_url,
    validate_base_url,
    validate_navigation_url,
)
from app.ui_automation.compiler.errors import CompileError
from app.ui_automation.compiler.models import ACTION_KINDS, PLANNED_ACTION_MAP


def _step(action, target=None, value=None, **extra):
    step = {"step": 1, "action": action, "target": target}
    if value is not None:
        step["value"] = value
    step.update(extra)
    return compile_step(step, testcase_id="TC-9001", index=0)["action"]


def test_planned_actions_all_have_a_target_kind():
    """计划里点名要支持的 8 个动作，必须都映射到真实存在的 case 动作。"""
    for planned, mapped in PLANNED_ACTION_MAP.items():
        assert planned, mapped
        assert mapped in ACTION_KINDS, f"{planned} → {mapped} 不是合法的 case 动作"


def test_click_maps_to_click():
    assert _step("click", {"kind": "role", "role": "button", "name": "查询"}) == {
        "kind": "click",
        "target": {"kind": "role", "role": "button", "name": "查询"},
    }


@pytest.mark.parametrize("action_name", ["type", "fill", "input"])
def test_input_actions_all_normalize_to_type(action_name):
    """计划用 fill，TC schema 用 type：同义别名必须收敛到同一个 case 动作。"""
    compiled = _step(
        action_name,
        {"kind": "label", "label": "手机号"},
        {"kind": "input", "name": "phone"},
    )

    assert compiled == {
        "kind": "type",
        "target": {"kind": "label", "label": "手机号"},
        "value": {"kind": "input", "name": "phone"},
    }


def test_type_with_literal_value_is_supported():
    assert _step("type", {"kind": "label", "label": "备注"}, "加急")["value"] == "加急"


def test_secret_input_is_propagated():
    compiled = _step(
        "type", {"kind": "label", "label": "密码"}, {"kind": "input", "name": "pwd", "secret": True}
    )

    assert compiled["value"] == {"kind": "input", "name": "pwd", "secret": True}


def test_select_takes_the_option_value():
    compiled = _step(
        "select", {"kind": "label", "label": "状态"}, {"kind": "option", "value": "已支付"}
    )

    assert compiled == {
        "kind": "select",
        "target": {"kind": "label", "label": "状态"},
        "values": ["已支付"],
    }


def test_toggle_defaults_to_checked():
    compiled = _step("toggle", {"kind": "label", "label": "锁单"})

    assert compiled == {
        "kind": "toggle",
        "target": {"kind": "label", "label": "锁单"},
        "checked": True,
    }


def test_clear_maps_to_type_with_empty_value():
    """case.v1 没有 clear 动作；清空就是"写入空串"。"""
    compiled = _step("clear", {"kind": "label", "label": "手机号"})

    assert compiled == {
        "kind": "type",
        "target": {"kind": "label", "label": "手机号"},
        "value": "",
    }


def test_wait_uses_locator_visible_condition():
    compiled = _step("wait", {"kind": "text", "text": "订单列表"})

    assert compiled == {
        "kind": "wait",
        "condition": {"type": "locator-visible", "locator": {"kind": "text", "text": "订单列表"}},
    }


def test_wait_preserves_locator_shape_instead_of_downgrading():
    """text locator 必须保持 locator-visible，否则会丢掉 exact 之类的定位语义。"""
    compiled = _step("wait", {"kind": "text", "text": "订单", "exact": False})

    assert compiled["condition"] == {
        "type": "locator-visible",
        "locator": {"kind": "text", "text": "订单", "exact": False},
    }


def test_wait_accepts_explicit_text_condition_form():
    assert _step("wait", {"type": "text", "text": "加载完成"}) == {
        "kind": "wait",
        "condition": {"type": "text", "text": "加载完成"},
    }


def test_wait_can_target_a_url():
    assert _step("wait", {"url": "http://localhost:8080/home"}) == {
        "kind": "wait",
        "condition": {"type": "url", "url": "http://localhost:8080/home"},
    }


def test_upload_needs_a_file_path():
    compiled = _step(
        "upload",
        {"kind": "label", "label": "附件"},
        {"kind": "option", "value": "D:/tmp/a.pdf"},
    )

    assert compiled["filePath"] == "D:/tmp/a.pdf"


@pytest.mark.parametrize(
    "action_name,direction", [("reload", "reload"), ("back", "back"), ("forward", "forward")]
)
def test_history_actions_map_to_navigation_history(action_name, direction):
    """计划把 reload/back 当独立动作，契约里它们是 navigation_history 的方向。"""
    assert _step(action_name) == {"kind": "navigation_history", "direction": direction}


def test_navigate_requires_an_absolute_url():
    compiled = _step("navigate", {"url": "http://localhost:8080/order-query.html"})

    assert compiled == {"kind": "navigate", "url": "http://localhost:8080/order-query.html"}


def test_navigate_resolves_relative_url_with_base_url():
    compiled = compile_step(
        {"step": 1, "action": "navigate", "target": {"url": "order-query.html"}},
        testcase_id="TC-9001",
        index=0,
        base_url="http://localhost:8080/",
    )

    assert compiled["action"]["url"] == "http://localhost:8080/order-query.html"


def test_relative_url_without_base_url_fails_with_actionable_message():
    with pytest.raises(CompileError) as excinfo:
        _step("navigate", {"url": "order-query.html"})

    assert "--base-url" in excinfo.value.message


def test_guessed_business_host_is_blocked_at_compile_time():
    """dry-run 会 blocked 编造域名；在编译期就挡住，错误才留在有上下文的地方。"""
    with pytest.raises(CompileError) as excinfo:
        _step("navigate", {"url": "http://business.example/login"})

    assert "编造" in excinfo.value.message


@pytest.mark.parametrize("target", ["待确认-订单详情页", "TBD-login", "TODO 首页"])
def test_pending_page_name_is_rejected_even_with_base_url(target):
    """真实资产的 navigate 常写成页面名；加了 --base-url 也绝不能把它拼成一个假 URL。

    这是最危险的一类"静默编造"：拼出来的 URL 语法合法，能过校验，跑起来必然失败。
    """
    with pytest.raises(CompileError) as excinfo:
        compile_step(
            {"step": 1, "action": "navigate", "target": {"url": target}},
            testcase_id="TC-02301",
            index=0,
            base_url="http://localhost:8080/",
        )

    assert "占位" in excinfo.value.message or "待确认" in excinfo.value.message
    assert excinfo.value.testcaseId == "TC-02301"


def test_cjk_page_name_without_pending_marker_is_still_refused():
    """页面名不是路径，不能被 urljoin 变成 http://host/订单详情页。"""
    with pytest.raises(CompileError) as excinfo:
        compile_step(
            {"step": 1, "action": "navigate", "target": {"url": "订单详情页"}},
            testcase_id="TC-9001",
            index=0,
            base_url="http://localhost:8080/",
        )

    assert "相对路径" in excinfo.value.message


def test_plain_relative_path_still_joins_with_base_url():
    step = compile_step(
        {"step": 1, "action": "navigate", "target": {"url": "pages/order-query.html"}},
        testcase_id="TC-9001",
        index=0,
        base_url="http://localhost:8080/app/",
    )

    assert step["action"]["url"] == "http://localhost:8080/app/pages/order-query.html"


@pytest.mark.parametrize(
    "url,fragment",
    [
        ("http://foo bar/path", "空白或控制字符"),
        ("http://host\tpath", "空白或控制字符"),
        ("http://host\n/path", "空白或控制字符"),
        ("localhost:8080", "http:// 前缀"),
        ("http://host:99999/", "端口"),
        ("http://host:abc/", "端口"),
        ("http:///nohost", "绝对 http(s)"),
        ("http://bad_host/path", "主机名非法"),
        ("ftp://host/x", "绝对 http(s)"),
    ],
)
def test_url_validation_rejects_what_the_real_schema_rejects(url, fragment):
    """``urlsplit`` 只看 scheme/netloc 是不够的：``http://foo bar/path`` 在真实
    ``z.string().url()`` 下是 ``Invalid url``，Python 侧必须同样拒绝。"""
    with pytest.raises(CompileError) as excinfo:
        validate_navigation_url(url, testcase_id="TC-9001", step=1, path="target.url")

    assert fragment in excinfo.value.message
    assert excinfo.value.path == "target.url"


@pytest.mark.parametrize("url", ["http://localhost:8080/a.html", "https://rrzuji.com/order?p=1", "http://127.0.0.1:3011/f.html"])
def test_valid_urls_still_pass(url):
    assert validate_navigation_url(url, testcase_id="TC-9001", step=1, path="p") == url


def test_base_url_cannot_bypass_any_url_check():
    """--base-url 是用户输入，不该享有任何豁免（曾经它绕过了全部校验）。

    个别值（如 ``placeholder.example``）会同时命中"占位标记"与"编造域名"两条检查，
    任一诊断都成立，因此只要求命中其一——但错误必须带上原值，便于定位。
    """
    for bad, fragments in (
        ("https://business.example/", ("编造",)),
        ("https://placeholder.example/", ("编造", "占位")),
        ("https://your-host/", ("编造",)),
        ("待确认-入口页", ("占位",)),
        ("http://foo bar/", ("空白或控制字符",)),
        ("localhost:8080", ("http:// 前缀",)),
    ):
        with pytest.raises(CompileError) as excinfo:
            validate_base_url(bad, testcase_id="TC-9001")

        assert any(fragment in excinfo.value.message for fragment in fragments), bad
        assert bad in excinfo.value.message, f"错误信息应包含原值：{bad}"


def test_base_url_is_normalized_to_directory_semantics():
    """``http://host/app`` 必须补成 ``http://host/app/``，否则 urljoin 会吃掉最后一段。"""
    assert validate_base_url("http://localhost:8080/app", testcase_id="T") == "http://localhost:8080/app/"
    assert validate_base_url("http://localhost:8080/", testcase_id="T") == "http://localhost:8080/"
    assert validate_base_url("http://localhost:8080", testcase_id="T") == "http://localhost:8080"


def test_key_sequence_validates_each_entry():
    """外部契约是 string | {key, event}；结构不校验的代价很隐蔽——
    真实 **dry-run 也会放行**，只有执行期 actionFrom() 才抛错。"""
    valid = compile_step(
        {
            "step": 1,
            "action": "key_sequence",
            "value": {"keys": ["Tab", {"key": "Enter", "event": "press"}]},
        },
        testcase_id="TC-9001",
        index=0,
    )
    assert valid["action"]["keys"] == ["Tab", {"key": "Enter", "event": "press"}]


@pytest.mark.parametrize(
    "keys,fragment",
    [
        ([{"key": "Enter", "event": "invalid"}], "event"),
        ([{"event": "press"}], "key"),
        ([{"key": "  ", "event": "press"}], "key"),
        ([""], "不能为空"),
        ([123], "字符串或"),
        ([], "非空按键序列"),
    ],
)
def test_key_sequence_rejects_malformed_entries(keys, fragment):
    with pytest.raises(CompileError) as excinfo:
        compile_step(
            {"step": 1, "action": "key_sequence", "value": {"keys": keys}},
            testcase_id="TC-9001",
            index=0,
        )

    assert fragment in excinfo.value.message
    assert excinfo.value.testcaseId == "TC-9001"


def test_key_sequence_error_points_at_the_offending_index():
    with pytest.raises(CompileError) as excinfo:
        compile_step(
            {
                "step": 1,
                "action": "key_sequence",
                "value": {"keys": ["ok", {"key": "Enter", "event": "nope"}]},
            },
            testcase_id="TC-9001",
            index=0,
        )

    assert excinfo.value.path == "steps[0].value.keys[1].event"


def test_unknown_action_fails_and_lists_alternatives():
    with pytest.raises(CompileError) as excinfo:
        _step("点击按钮")

    assert "未知动作" in excinfo.value.message
    assert "navigate" in excinfo.value.message


def test_composite_action_is_refused_instead_of_guessed():
    """一步里塞两个动作时，编译器不替作者决定顺序。"""
    with pytest.raises(CompileError) as excinfo:
        _step("click、type", {"kind": "role", "role": "button"})

    assert "复合动作" in excinfo.value.message
    assert "拆成多个 step" in excinfo.value.message


def test_missing_target_is_a_hard_failure_not_a_silent_drop():
    with pytest.raises(CompileError) as excinfo:
        _step("click")

    assert "必须有 target" in excinfo.value.message


def test_drag_is_refused_because_it_needs_two_locators():
    with pytest.raises(CompileError) as excinfo:
        _step("drag", {"kind": "role", "role": "button"})

    assert "两个 locator" in excinfo.value.message


def test_scroll_requires_explicit_delta():
    with pytest.raises(CompileError) as excinfo:
        _step("scroll", None, {"dx": 0})

    assert "dx" in excinfo.value.message


def test_scroll_until_visible_requires_explicit_budget():
    with pytest.raises(CompileError) as excinfo:
        _step("scroll_until_visible", {"kind": "text", "text": "底部"})

    assert "maxScrolls" in excinfo.value.message


def test_composite_action_error_carries_step_number():
    with pytest.raises(CompileError) as excinfo:
        compile_step(
            {"step": 7, "action": "点击并输入", "target": {"kind": "text", "text": "x"}},
            testcase_id="TC-9001",
            index=6,
        )

    assert excinfo.value.step == 7


def test_every_step_has_non_empty_records_and_annotation():
    """case.v1 要求 records/annotation 非空，编译器必须自己补齐而不是留空。"""
    for action_name, target in (
        ("navigate", {"url": "http://localhost:8080/a.html"}),
        ("click", {"kind": "role", "role": "button"}),
    ):
        step = compile_step(
            {"step": 1, "action": action_name, "target": target},
            testcase_id="TC-9001",
            index=0,
        )
        assert step["records"], action_name
        assert step["annotation"].strip(), action_name
        assert step["title"].strip(), action_name
        assert step["id"].strip(), action_name


def test_step_titles_are_human_readable_not_machine_vocabulary():
    """case 是给人读的交付物；标题写成 type/click 等于把机器词表甩给用户。"""
    step = compile_step(
        {
            "step": 2,
            "action": "type",
            "target": {"kind": "label", "label": "手机号"},
            "value": {"kind": "input", "name": "phone"},
        },
        testcase_id="TC-9001",
        index=1,
    )

    assert step["title"] == "步骤 2：输入"
    assert "输入" in step["annotation"]


def test_explicit_title_and_id_are_preserved():
    step = compile_step(
        {"step": 1, "action": "click", "id": "submit-order", "title": "提交订单",
         "target": {"kind": "role", "role": "button", "name": "提交"}},
        testcase_id="TC-9001",
        index=0,
    )

    assert step["id"] == "submit-order"
    assert step["title"] == "提交订单"


def test_explicit_records_are_preserved():
    step = compile_step(
        {"step": 1, "action": "click", "target": {"kind": "role", "role": "button"},
         "records": ["submit_status", "final_url"]},
        testcase_id="TC-9001",
        index=0,
    )

    assert step["records"] == ["submit_status", "final_url"]


def test_collect_required_inputs_declares_every_variable():
    steps = [
        compile_step(
            {"step": 1, "action": "type", "target": {"kind": "label", "label": "手机号"},
             "value": {"kind": "input", "name": "phone"}},
            testcase_id="TC-9001", index=0,
        ),
        compile_step(
            {"step": 2, "action": "type", "target": {"kind": "label", "label": "密码"},
             "value": {"kind": "input", "name": "pwd", "secret": True}},
            testcase_id="TC-9001", index=1,
        ),
        # 重复变量只声明一次
        compile_step(
            {"step": 3, "action": "type", "target": {"kind": "label", "label": "手机号"},
             "value": {"kind": "input", "name": "phone"}},
            testcase_id="TC-9001", index=2,
        ),
    ]

    assert collect_required_inputs(steps) == [
        {"name": "phone", "secret": False, "required": True},
        {"name": "pwd", "secret": True, "required": True},
    ]


def test_extract_entry_url_uses_the_first_navigate():
    steps = [
        compile_step({"step": 1, "action": "navigate", "target": {"url": "http://localhost:8080/a.html"}},
                     testcase_id="TC-9001", index=0),
    ]

    assert extract_entry_url(steps) == "http://localhost:8080/a.html"
