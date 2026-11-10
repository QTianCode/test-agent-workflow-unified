"""编译流水线：schema 自校验、稳定性、批量隔离失败。"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
import yaml

from app.ui_automation.compiler import CASE_SCHEMA_PATH
from app.ui_automation.compiler.compile import (
    case_filename,
    case_name_for,
    compile_case_file,
    compile_directory,
    compile_testcase,
    dump_case,
    validate_case,
    write_case,
)
from app.ui_automation.compiler.errors import CompileError

TC_KEYS = {
    "schemaVersion": "testassets.v1",
    "priority": "P1",
    "type": "functional",
    "reqId": "REQ-900",
}


def make_tc(**overrides):
    tc = {
        **TC_KEYS,
        "id": "TC-9001",
        "title": "按手机号查询订单（正向）",
        "expectedResult": "订单列表展示该手机号名下订单",
        "steps": [
            {"step": 1, "action": "navigate", "target": {"url": "http://localhost:8080/order-query.html"}},
            {
                "step": 2,
                "action": "type",
                "target": {"kind": "label", "label": "手机号"},
                "value": {"kind": "input", "name": "phone"},
            },
            {"step": 3, "action": "click", "target": {"kind": "role", "role": "button", "name": "查询"}},
        ],
        "expected": [{"kind": "visible", "locator": {"kind": "text", "text": "订单列表"}}],
    }
    tc.update(overrides)
    return tc


# ── schema 边界 ───────────────────────────────────────────────────────────────


def test_case_schema_matches_the_external_contract_version():
    schema = json.loads(CASE_SCHEMA_PATH.read_text(encoding="utf-8"))

    assert schema["properties"]["schemaVersion"]["const"] == "case.v1"
    # kebab-case 约束来自外部 case-schema.ts
    assert schema["properties"]["name"]["pattern"] == "^[a-z0-9][a-z0-9-]*$"
    # 外部 AssertionKind 只有 6 种
    assert set(schema["properties"]["status"]["enum"]) == {"active", "needs-review", "unstable"}


def test_compiled_case_passes_the_local_schema():
    result = compile_testcase(make_tc())

    assert result.ok is True
    assert validate_case(result.case) == []


def test_validate_case_catches_a_broken_case():
    """schema 是编译器的自检网：多写/漏写字段必须在这里失败。"""
    case = compile_testcase(make_tc()).case
    del case["steps"][0]["records"]

    errors = validate_case(case)

    assert errors
    assert any("records" in message for message in errors)


def test_case_name_is_kebab_case():
    """name 必须匹配 ^[a-z0-9][a-z0-9-]*$，大写与中文都非法。"""
    assert case_name_for("TC-9001") == "tc-9001"

    result = compile_testcase(make_tc(id="TC-9002"))
    assert result.case["name"] == "tc-9002"


@pytest.mark.parametrize(
    "testcase_id,expected",
    [
        ("TC-9001", "tc-9001"),
        # 关键回归：str.isalnum() 对中文返回 True，不能用来过滤
        ("TC-9001-按手机号查询订单", "tc-9001"),
        ("TC-9001_按手机号查询订单", "tc-9001"),
        ("TC-02301-订单详情满足全部条件时展示可锁单标签", "tc-02301"),
        ("TC--9001", "tc-9001"),
        ("TC-9001 ", "tc-9001"),
    ],
)
def test_case_name_is_always_ascii_kebab(testcase_id, expected):
    name = case_name_for(testcase_id)

    assert name == expected
    assert re.fullmatch(r"^[a-z0-9][a-z0-9-]*$", name), name


def test_case_name_falls_back_to_a_stable_hash_when_no_ascii_is_available():
    """ID 完全没有可用 ASCII 部分时，也不能产出一个空名或抛裸异常。"""
    first = case_name_for("按手机号查询订单")
    second = case_name_for("按手机号查询订单")

    assert first == second, "同输入必须同输出"
    assert re.fullmatch(r"^tc-[0-9a-f]{8}$", first), first
    assert case_name_for("另一个中文标题") != first


def test_case_name_is_bounded_in_length():
    """case.name 会被当成目录名，不能无限长。"""
    long_id = "TC-9001-" + "a" * 300

    name = case_name_for(long_id)

    assert len(name) <= 60
    assert re.fullmatch(r"^[a-z0-9][a-z0-9-]*$", name)


def test_non_conformant_id_is_reported_as_an_input_problem():
    """曾经这个问题被报成"编译器缺陷"，把人带到错误方向。"""
    tc = make_tc(id="TC-9001-按手机号查询订单")

    result = compile_testcase(tc)

    assert result.case["name"] == "tc-9001"
    assert any(issue.code == "TESTCASE_ID_NOT_SCHEMA_CONFORMANT" for issue in result.warnings)
    assert result.status == "needs_review"


# ── 稳定性 ────────────────────────────────────────────────────────────────────


def test_same_input_produces_byte_identical_output():
    first = dump_case(compile_testcase(make_tc()).case)
    second = dump_case(compile_testcase(make_tc()).case)

    assert first == second
    assert first == dump_case(compile_testcase(make_tc()).case)


def test_case_filename_follows_the_skill_convention():
    assert case_filename("tc-9001") == "case-tc-9001.yaml"


# ── 结构 ──────────────────────────────────────────────────────────────────────


def test_case_carries_entry_inputs_and_assertions():
    case = compile_testcase(make_tc()).case

    assert case["entry"]["url"] == "http://localhost:8080/order-query.html"
    assert case["requiredInputs"] == [{"name": "phone", "secret": False, "required": True}]
    assert case["successAssertions"] == [
        {"kind": "visible", "target": {"kind": "text", "text": "订单列表"}, "expected": True}
    ]
    assert case["platform"] == "web"
    assert case["driver"] == {"kind": "playwright", "browser": "chromium"}
    assert case["status"] == "active"


def test_warnings_downgrade_the_case_status_instead_of_being_hidden():
    """case.v1 没有 compileWarnings 字段，所以必须靠 status 与编译报告双通道暴露。"""
    tc = make_tc(expected=[{"kind": "count", "locator": {"kind": "role", "role": "row"}}])

    result = compile_testcase(tc)

    assert result.status == "needs_review"
    assert result.case["status"] == "needs-review"
    assert result.warnings and result.warnings[0].code == "ASSERTION_UNSUPPORTED"
    assert validate_case(result.case) == []


def test_missing_expected_result_falls_back_to_title_with_a_warning():
    tc = make_tc()
    tc.pop("expectedResult")

    result = compile_testcase(tc)

    assert result.case["description"] == tc["title"]
    assert any(issue.code == "DESCRIPTION_FALLBACK" for issue in result.warnings)


def test_case_without_navigate_needs_a_base_url():
    tc = make_tc(
        steps=[{"step": 1, "action": "click", "target": {"kind": "role", "role": "button"}}]
    )

    with pytest.raises(CompileError) as excinfo:
        compile_testcase(tc)
    assert "--base-url" in excinfo.value.message

    result = compile_testcase(tc, base_url="http://localhost:8080/")
    assert result.case["entry"]["url"] == "http://localhost:8080/"


def test_base_url_cannot_bypass_url_validation():
    """回归：曾经 ``entry_url = base_url`` 直接落盘，绕过全部 URL 检查，
    产出 ``status: active`` 但真实 dry-run 判 ``blocked: BUSINESS_URL_GUESS`` 的 case。"""
    tc = make_tc(steps=[{"step": 1, "action": "click", "target": {"kind": "role", "role": "button"}}])

    with pytest.raises(CompileError) as excinfo:
        compile_testcase(tc, base_url="https://business.example/")

    assert "编造" in excinfo.value.message


def test_base_url_is_normalized_before_joining_relative_paths():
    tc = make_tc(
        steps=[{"step": 1, "action": "navigate", "target": {"url": "pages/order-query.html"}}]
    )

    result = compile_testcase(tc, base_url="http://localhost:8080/app")

    assert result.case["entry"]["url"] == "http://localhost:8080/app/pages/order-query.html"


def test_schema_rejects_urls_with_whitespace():
    """本地 schema 也要能挡住，而不是只靠 Python 代码。"""
    case = compile_testcase(make_tc()).case
    case["entry"]["url"] = "http://foo bar/path"

    errors = validate_case(case)

    assert errors
    assert any("entry/url" in message for message in errors)


def test_missing_steps_is_a_hard_failure():
    with pytest.raises(CompileError) as excinfo:
        compile_testcase(make_tc(steps=[]))

    assert "steps" in excinfo.value.message


def test_missing_id_is_a_hard_failure():
    tc = make_tc()
    tc.pop("id")

    with pytest.raises(CompileError) as excinfo:
        compile_testcase(tc)
    assert "id" in excinfo.value.message


# ── 落盘与批量 ────────────────────────────────────────────────────────────────


def test_write_case_creates_automation_file(tmp_path):
    result = compile_testcase(make_tc())

    destination = write_case(result, tmp_path / "automation")

    assert destination == tmp_path / "automation" / "case-tc-9001.yaml"
    payload = yaml.safe_load(destination.read_text(encoding="utf-8"))
    assert payload["schemaVersion"] == "case.v1"


def test_compile_case_file_reads_yaml(tmp_path):
    path = tmp_path / "TC-9001.yaml"
    path.write_text(yaml.safe_dump(make_tc(), allow_unicode=True, sort_keys=False), encoding="utf-8")

    result = compile_case_file(path)

    assert result.ok is True
    assert result.sourcePath == str(path)


def test_batch_isolates_failures_and_still_writes_the_rest(tmp_path):
    """单条失败不能拖垮整批，但必须被显式列出。"""
    req_dir = tmp_path / "REQ-900"
    testcases = req_dir / "testcases"
    testcases.mkdir(parents=True)

    good = make_tc()
    (testcases / "TC-9001-正向.yaml").write_text(
        yaml.safe_dump(good, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    bad = make_tc(id="TC-9002")
    bad["steps"][0]["target"] = {"url": "relative.html"}  # 无 base-url，必然失败
    (testcases / "TC-9002-异常.yaml").write_text(
        yaml.safe_dump(bad, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    report = compile_directory(req_dir)

    assert report["total"] == 2
    assert report["compiled"] == 1
    assert report["ok"] is False
    assert len(report["failed"]) == 1
    issue = report["failed"][0]["issues"][0]
    assert issue["testcaseId"] == "TC-9002"
    assert issue["code"] == "CASE_COMPILE_FAILED"
    assert (req_dir / "automation" / "case-tc-9001.yaml").is_file()
    assert not (req_dir / "automation" / "case-tc-9002.yaml").exists()


def test_batch_reports_needs_review_cases(tmp_path):
    req_dir = tmp_path / "REQ-900"
    (req_dir / "testcases").mkdir(parents=True)

    tc = make_tc(expected=[{"kind": "count", "locator": {"kind": "role", "role": "row"}}])
    (req_dir / "testcases" / "TC-9001.yaml").write_text(
        yaml.safe_dump(tc, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    report = compile_directory(req_dir)

    assert report["ok"] is True
    assert report["needsReview"] == ["TC-9001"]
    written = (req_dir / "automation" / "case-tc-9001.yaml").read_text(encoding="utf-8")
    assert "needs-review" in written


def test_directory_compile_writes_a_compact_report(tmp_path):
    """case 自身的 status:needs-review 只能说明"有问题"，报告才能回答"哪里有问题"。"""
    req_dir = tmp_path / "REQ-900"
    (req_dir / "testcases").mkdir(parents=True)
    (req_dir / "testcases" / "TC-9001.yaml").write_text(
        yaml.safe_dump(make_tc(), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    compile_directory(req_dir)

    report_path = req_dir / "automation" / "compile-report.yaml"
    assert report_path.is_file()
    report = yaml.safe_load(report_path.read_text(encoding="utf-8"))

    assert report["schemaVersion"] == "compile-report.v1"
    assert report["contractVersion"] == "case.v1"
    assert report["summary"] == {"total": 1, "compiled": 1, "needsReview": 0, "failed": 0}
    assert report["testcases"][0]["casePath"] == "automation/case-tc-9001.yaml"
    assert report["testcases"][0]["sourcePath"] == "testcases/TC-9001.yaml"
    # 报告就放在需求目录里，写自己的目录名是冗余的；而且 Demo 生成器是另一个生产者，
    # 冗余字段会让两者产出不一致。
    assert "reqDir" not in report


def test_report_keeps_the_diagnosis_that_made_a_case_needs_review(tmp_path):
    req_dir = tmp_path / "REQ-900"
    (req_dir / "testcases").mkdir(parents=True)
    tc = make_tc(expected=[{"kind": "count", "locator": {"kind": "role", "role": "row"}}])
    (req_dir / "testcases" / "TC-9001.yaml").write_text(
        yaml.safe_dump(tc, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    compile_directory(req_dir)

    report = yaml.safe_load((req_dir / "automation" / "compile-report.yaml").read_text(encoding="utf-8"))
    entry = report["testcases"][0]

    assert entry["status"] == "needs-review"
    assert entry["issues"][0]["code"] == "ASSERTION_UNSUPPORTED"
    assert entry["issues"][0]["path"] == "expected[0]"


def test_report_records_hard_failures_with_their_source(tmp_path):
    req_dir = tmp_path / "REQ-900"
    (req_dir / "testcases").mkdir(parents=True)
    bad = make_tc(id="TC-9002")
    bad["steps"][0]["target"] = {"url": "relative.html"}
    (req_dir / "testcases" / "TC-9002.yaml").write_text(
        yaml.safe_dump(bad, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    compile_directory(req_dir)

    report = yaml.safe_load((req_dir / "automation" / "compile-report.yaml").read_text(encoding="utf-8"))
    assert report["summary"]["failed"] == 1
    assert report["failures"][0]["sourcePath"] == "testcases/TC-9002.yaml"
    assert report["failures"][0]["issues"][0]["testcaseId"] == "TC-9002"


def test_report_contains_no_absolute_paths_or_timestamps(tmp_path):
    """报告是产物的一部分：写绝对路径/时间戳会让它绑定机器与时刻，无法 diff 与归档。"""
    req_dir = tmp_path / "REQ-900"
    (req_dir / "testcases").mkdir(parents=True)
    (req_dir / "testcases" / "TC-9001.yaml").write_text(
        yaml.safe_dump(make_tc(), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    compile_directory(req_dir)
    text = (req_dir / "automation" / "compile-report.yaml").read_text(encoding="utf-8")

    assert str(tmp_path).replace("\\", "/") not in text
    assert "generatedAt" not in text
    assert not re.search(r"\d{4}-\d{2}-\d{2}T", text), text


def test_report_is_byte_stable_across_runs(tmp_path):
    req_dir = tmp_path / "REQ-900"
    (req_dir / "testcases").mkdir(parents=True)
    (req_dir / "testcases" / "TC-9001.yaml").write_text(
        yaml.safe_dump(make_tc(), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    compile_directory(req_dir)
    first = (req_dir / "automation" / "compile-report.yaml").read_text(encoding="utf-8")
    compile_directory(req_dir)
    second = (req_dir / "automation" / "compile-report.yaml").read_text(encoding="utf-8")

    assert first == second


def test_batch_is_idempotent(tmp_path):
    req_dir = tmp_path / "REQ-900"
    (req_dir / "testcases").mkdir(parents=True)
    (req_dir / "testcases" / "TC-9001.yaml").write_text(
        yaml.safe_dump(make_tc(), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    compile_directory(req_dir)
    first = (req_dir / "automation" / "case-tc-9001.yaml").read_text(encoding="utf-8")
    compile_directory(req_dir)
    second = (req_dir / "automation" / "case-tc-9001.yaml").read_text(encoding="utf-8")

    assert first == second
