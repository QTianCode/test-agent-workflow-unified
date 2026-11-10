"""离线 Demo 的确定性与"三不"约束：不联网、不开浏览器、不碰真实资产。"""
from __future__ import annotations

import fnmatch
import importlib.util
import json
import re
import sys
from pathlib import Path

import pytest
import yaml

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT))

from app.workflow.compat import cli, demo  # noqa: E402
from app.workflow.compat.errors import EXIT_OK  # noqa: E402

EXPECTED_ARTIFACTS = (
    "manifest.yaml",
    "DELIVERY.md",
    "source/prd.pages.yaml",
    "source/order-query.html",
    "source/prototype/order-query.svg",
    "requirement/REQ-900-订单查询.yaml",
    "requirement/UI-900-订单查询页面.yaml",
    "testcases/TC-9001-按手机号查询订单.yaml",
    "testcases/TC-9002-手机号格式非法时提示.yaml",
    # case 文件名由编译器按 case.name（kebab-case）生成
    "automation/case-tc-9001.yaml",
    "automation/case-tc-9002.yaml",
    "automation/compile-report.yaml",
    "coverage/COV-900-订单查询覆盖矩阵.yaml",
)


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _root_validate():
    return _load_module("demo_root_validate", PROJECT_ROOT / "validate.py")


def _prd_gate():
    return _load_module("demo_prd_gate", PROJECT_ROOT / "app" / "prd_analysis" / "prd_gate.py")


# ── 确定性 ────────────────────────────────────────────────────────────────────


def test_demo_files_are_deterministic():
    """同一份代码任意次生成必须完全一致，否则重复运行会留下无意义 diff。"""
    assert demo.demo_files() == demo.demo_files()


def test_demo_covers_the_required_asset_kinds(tmp_path):
    result = demo.materialize_demo(tmp_path / "out", mode="offline")

    for relative in EXPECTED_ARTIFACTS:
        assert (tmp_path / "out" / relative).is_file(), relative
    assert set(result.files) >= set(EXPECTED_ARTIFACTS)


# ── 三不约束 ──────────────────────────────────────────────────────────────────


def test_demo_makes_no_network_calls(tmp_path, monkeypatch):
    import socket

    def _boom(*args, **kwargs):
        raise AssertionError("离线 Demo 不得发起网络请求")

    monkeypatch.setattr(socket, "socket", _boom)
    monkeypatch.setattr(socket, "create_connection", _boom)

    result = demo.materialize_demo(tmp_path / "out", mode="offline")
    assert result.status == "passed"


def test_demo_writes_only_inside_the_output_dir(tmp_path, monkeypatch):
    """只写 --output 目录；仓库 requirements/ 下的真实资产一个字节都不能动。"""
    original = Path.write_text
    written: list[Path] = []

    def spy(self, *args, **kwargs):
        written.append(Path(self))
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", spy)
    out_root = (tmp_path / "out").resolve()
    demo.materialize_demo(out_root, mode="offline")

    assert written, "至少应该写出 Demo 产物"
    outside = [str(path) for path in written if not path.resolve().is_relative_to(out_root)]
    assert not outside, f"写到了输出目录之外：{outside}"


def test_simulated_executor_is_structured_and_marked_as_simulated():
    execute = demo.simulate_execution()

    assert execute["mode"] == "offline"
    assert execute["simulated"] is True
    assert execute["status"] == "passed"
    assert [item["testcaseId"] for item in execute["results"]] == [
        demo.DEMO_TC_POSITIVE,
        demo.DEMO_TC_NEGATIVE,
    ]
    for item in execute["results"]:
        assert item["status"] == "passed"
        assert item["evidence"]["note"] == "offline simulation"


# ── Demo 资产必须真的能过校验 ─────────────────────────────────────────────────


def test_demo_requirement_passes_schema_and_quality_gate(tmp_path):
    """Demo 的价值在于走真实链路，所以它必须过 schema 和交付质量硬门禁。"""
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")

    result = _root_validate().validate_requirement_dir_result(out, ascii_mode=True)

    assert result["schema"]["ok"] is True
    assert result["gate"]["status"] == "ready", result["gate"]["issues"]
    assert result["ok"] is True


def test_demo_requirement_assets_are_individually_schema_valid(tmp_path):
    """宽松模式会静默跳过"缺少 id"的文件，所以必须逐个严格校验。

    曾经的真实缺陷：UI 资产模板漏写 `id`，导致它被宽松模式跳过，
    门禁"通过"却根本没检查 UI 资产。
    """
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")
    validator = _root_validate()

    for relative in (
        "requirement/REQ-900-订单查询.yaml",
        "requirement/UI-900-订单查询页面.yaml",
    ):
        ok, messages = validator.validate_asset(out / relative, ascii_mode=True)
        assert ok, f"{relative} 严格校验失败：{messages}"


def test_gate_actually_sees_both_requirement_assets(tmp_path):
    """门禁必须真的看到 REQ 和 UI 两个资产，而不是被静默跳过。"""
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")

    inputs = _prd_gate().collect_requirement_inputs(out)

    assert [asset["id"] for asset in inputs["assets"]] == [demo.DEMO_REQ_ID, demo.DEMO_UI_ID]
    assert inputs["pages"] == ["订单查询"]


def test_demo_testcase_and_coverage_assets_pass_their_schemas(tmp_path):
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")
    validator = _root_validate()

    for relative in (
        "testcases/TC-9001-按手机号查询订单.yaml",
        "testcases/TC-9002-手机号格式非法时提示.yaml",
        "coverage/COV-900-订单查询覆盖矩阵.yaml",
    ):
        ok, messages = validator.validate_asset(out / relative, ascii_mode=True)
        assert ok, f"{relative} 校验失败：{messages}"


def test_demo_cases_are_the_real_compiler_output(tmp_path):
    """演示产物必须**就是**编译器产物——不允许 Demo 自己拼一套 case 结构。"""
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")

    generated = demo.compiled_cases()
    assert set(generated) == {
        "automation/case-tc-9001.yaml",
        "automation/case-tc-9002.yaml",
        "automation/compile-report.yaml",
    }
    for relative, content in generated.items():
        assert (out / relative).read_text(encoding="utf-8") == content, relative


def test_delivery_report_paths_match_the_generated_artifacts(tmp_path):
    """DELIVERY 是"可执行文档"：它写的路径必须真的存在。

    曾经这里写着 automation/*.case.json，而实际产物是 automation/case-*.yaml，
    用户按报告去找会直接找不到。
    """
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")
    text = (out / "DELIVERY.md").read_text(encoding="utf-8")

    assert ".case.json" not in text, "报告里不应再出现已废弃的产物扩展名"

    generated = sorted(path.name for path in (out / "automation").glob("*"))
    # 只取"看起来是产物文件"的路径（带扩展名），避免把正文里的模块名也当成产物
    tokens = set(re.findall(r"automation/[A-Za-z0-9._*\-]+\.(?:yaml|yml|json)", text))
    assert tokens, "DELIVERY 应给出 automation/ 下的产物路径"

    for token in tokens:
        pattern = token.split("/", 1)[1]
        assert fnmatch.filter(generated, pattern), f"{token} 与实际产物不一致：{generated}"


def test_demo_generator_and_directory_compile_agree(tmp_path):
    """同一份产物不能有两个内容不同的生产者。

    Demo 生成器与 `workflow compile <dir>` 都会写 `automation/compile-report.yaml`；
    一旦两边字段不同，README 里"随手跑一下 compile"就会把 checked-in 的演示报告改坏。
    """
    sys.path.insert(0, str(PROJECT_ROOT / "app" / "ui_automation"))
    from app.ui_automation.compiler.compile import compile_directory  # noqa: E402

    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")
    generated = demo.compiled_cases()["automation/compile-report.yaml"]

    compile_directory(req)

    assert (req / "automation" / "compile-report.yaml").read_text(encoding="utf-8") == generated


def test_demo_report_is_part_of_the_checked_in_artifacts(tmp_path):
    """编译报告要和 case 一起落盘，而不是只停在内存里。"""
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")

    report = yaml.safe_load((out / "automation" / "compile-report.yaml").read_text(encoding="utf-8"))

    assert report["schemaVersion"] == "compile-report.v1"
    assert report["summary"] == {"total": 2, "compiled": 2, "needsReview": 0, "failed": 0}
    assert [item["caseName"] for item in report["testcases"]] == ["tc-9001", "tc-9002"]


def test_demo_cases_satisfy_the_case_v1_contract(tmp_path):
    """case 必须过本地 case-v1 schema，且形状与外部契约一致。"""
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")

    sys.path.insert(0, str(PROJECT_ROOT / "app" / "ui_automation"))
    from app.ui_automation.compiler.compile import validate_case  # noqa: E402

    for relative in ("automation/case-tc-9001.yaml", "automation/case-tc-9002.yaml"):
        case = yaml.safe_load((out / relative).read_text(encoding="utf-8"))

        assert case["schemaVersion"] == demo.CASE_VERSION
        assert case["name"].islower() and " " not in case["name"]
        assert case["status"] == "active"
        assert case["entry"]["url"] == demo.DEMO_ENTRY_URL
        assert case["requiredInputs"], "应声明变量输入"
        assert validate_case(case) == []
        for step in case["steps"]:
            assert step["annotation"].strip()
            assert step["records"], "case.v1 要求 steps[].records 非空"
            assert step["action"]["kind"]


def test_demo_assets_use_reserved_numeric_ids(tmp_path):
    """schema 把 ID 约束为纯数字，Demo 用 9xx 预留区间表达"独立不占用真实序列"。"""
    out = tmp_path / "out"
    demo.materialize_demo(out, mode="offline")

    assert demo.DEMO_REQ_ID == "REQ-900"
    assert demo.DEMO_UI_ID == "UI-900"
    assert demo.DEMO_TC_POSITIVE == "TC-9001"
    assert demo.DEMO_TC_NEGATIVE == "TC-9002"
    assert demo.DEMO_COV_ID == "COV-900"
    for identifier in (demo.DEMO_REQ_ID, demo.DEMO_UI_ID, demo.DEMO_TC_POSITIVE,
                       demo.DEMO_TC_NEGATIVE, demo.DEMO_COV_ID):
        prefix, number = identifier.split("-", 1)
        assert number.isdigit(), f"{identifier} 必须是纯数字 ID（schema 约束）"
        assert number.startswith("9"), f"{identifier} 应落在预留 9xx 区间"


# ── 报告 ──────────────────────────────────────────────────────────────────────


def test_delivery_report_indexes_every_asset(tmp_path):
    out = tmp_path / "out"
    result = demo.materialize_demo(out, mode="offline")
    text = (out / "DELIVERY.md").read_text(encoding="utf-8")

    for asset_id in (
        demo.DEMO_REQ_ID,
        demo.DEMO_UI_ID,
        demo.DEMO_TC_POSITIVE,
        demo.DEMO_TC_NEGATIVE,
        demo.DEMO_COV_ID,
    ):
        assert asset_id in text, f"DELIVERY.md 未索引 {asset_id}"

    assert result.mode == "offline"
    assert "离线" in text
    assert "下一步" in text


# ── CLI ───────────────────────────────────────────────────────────────────────


def test_demo_command_reports_success_as_json(tmp_path, capsys):
    code = cli.main(["demo", "--offline", "--output", str(tmp_path / "out"), "--json"])
    payload = json.loads(capsys.readouterr().out)

    assert code == EXIT_OK
    assert payload["command"] == "demo"
    assert payload["status"] == "passed"
    assert payload["mode"] == "offline"
    assert payload["execute"]["simulated"] is True


# 运行层写进 manifest 的状态字段。它们不属于"生成器产出的演示内容"，
# 本地跑过 workflow run 之后会多出来，比对时忽略。
_ORCHESTRATOR_STATE_KEYS = ("run", "stages", "approvals", "failures", "history")


def _without_state(yaml_text: str) -> str:
    payload = yaml.safe_load(yaml_text) or {}
    for key in _ORCHESTRATOR_STATE_KEYS:
        payload.pop(key, None)
    return yaml.safe_dump(payload, allow_unicode=True, sort_keys=False)


def test_checked_in_demo_matches_the_generator(tmp_path):
    """仓库里的 demo/ 必须与生成器输出一致，防止演示产物漂移。"""
    checked_in = PROJECT_ROOT / "demo"
    if not checked_in.is_dir():
        pytest.skip("demo/ 尚未生成")

    demo.materialize_demo(tmp_path / "out", mode="offline")

    for relative, content in demo.demo_files().items():
        actual = (checked_in / relative).read_text(encoding="utf-8")
        if relative == "manifest.yaml":
            actual, content = _without_state(actual), _without_state(content)
        assert actual == content, relative

    # DELIVERY.md 也要比对——它现在是位置无关的，能逐字节比较。
    # 此前它含输出路径，所以漏掉它正好掩盖了不一致。
    assert (checked_in / "DELIVERY.md").read_text(encoding="utf-8") == (
        tmp_path / "out" / "DELIVERY.md"
    ).read_text(encoding="utf-8")


def test_delivery_report_is_location_independent(tmp_path):
    """DELIVERY.md 不得写机器相关路径：否则换个 --output 内容就变，既不能 diff 也不能归档。"""
    first = tmp_path / "first"
    second = tmp_path / "second" / "nested"

    demo.materialize_demo(first, mode="offline")
    demo.materialize_demo(second, mode="offline")

    text_first = (first / "DELIVERY.md").read_text(encoding="utf-8")
    text_second = (second / "DELIVERY.md").read_text(encoding="utf-8")

    assert text_first == text_second
    assert str(first).replace("\\", "/") not in text_first
    assert str(tmp_path).replace("\\", "/") not in text_first
