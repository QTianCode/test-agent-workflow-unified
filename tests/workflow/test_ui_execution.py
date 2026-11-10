"""`ui_automation` 真实执行：装配 → 预检 → 执行 → 回写覆盖矩阵。

分两类：

- **单元**：TC 追踪、缺输入阻断、状态归并——不碰外部系统，永远跑；
- **live**：真起浏览器执行，用 ``UI_AUTO_AGENT_LIVE=1`` 显式开启。
  默认不开：CI 不该依赖浏览器与网络，而"真实执行"本身是需要人工决定时机的事。
"""

from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path

import pytest
import yaml

from app.workflow.compat import demo, ui_execution
from app.workflow.compat.errors import WorkflowError

UI_AGENT_HOME = Path(os.environ.get("UI_AUTO_AGENT_HOME", "D:/ui-auto-agent"))
MCP_ENTRY = UI_AGENT_HOME / "packages" / "mcp-server" / "dist" / "src" / "index.js"
PROJECT_ROOT = Path(__file__).resolve().parents[2]
LIVE = os.environ.get("UI_AUTO_AGENT_LIVE") == "1"

LIVE_ARGS = [str(MCP_ENTRY)]
LIVE_ENV = {"URL_ALLOWLIST": "localhost,rzzuji.com"}


def _validate(path: Path) -> tuple[bool, list[str]]:
    spec = importlib.util.spec_from_file_location("ui_exec_validate", PROJECT_ROOT / "validate.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.validate_asset(path, ascii_mode=True)


@pytest.fixture
def req_dir(tmp_path: Path) -> Path:
    target = tmp_path / "REQ-900"
    demo.materialize_demo(target, mode="offline")
    return target


# ── TC 追踪 ───────────────────────────────────────────────────────────────────


def test_testcase_id_is_taken_from_traceability_not_guessed_from_the_name():
    """case → TC 必须来自编译产物登记的追踪信息，不能从 case 名猜。

    猜错会写出**指向错误用例**的覆盖记录——比不写更糟。
    """
    assert ui_execution.testcase_id_for("tc-9001", {"testcaseId": "TC-9001"}) == "TC-9001"

    with pytest.raises(WorkflowError) as excinfo:
        ui_execution.testcase_id_for("tc-9001", {"name": "tc-9001"})
    assert excinfo.value.code == "CASE_COMPILE_FAILED"
    assert "不能靠 case 名猜" in excinfo.value.message


# ── 阻断路径 ──────────────────────────────────────────────────────────────────


def test_missing_compiled_cases_blocks_with_a_clear_reason(tmp_path: Path):
    req = tmp_path / "REQ-900"
    req.mkdir()

    result = ui_execution.run_ui_automation(req, mcp_args=["node"], mcp_env={})

    assert result.ok is False
    assert result.stageStatus == "blocked"
    assert "compile" in result.message


def test_missing_inputs_block_instead_of_faking_defaults(req_dir: Path):
    """用错账号跑出来的"通过"毫无意义，所以缺输入就停。"""
    result = ui_execution.run_ui_automation(
        req_dir,
        ui_agent_home=UI_AGENT_HOME,
        mcp_args=LIVE_ARGS,
        mcp_env=LIVE_ENV,
        inputs={"tc-9001": {"phone": "13800000000"}},  # 少了 tc-9002 的 phone_invalid
    )

    assert result.stageStatus == "blocked"
    assert result.errorCode == "INVALID_ARGUMENT"
    assert "tc-9002" in result.message


# ── 状态归并 ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("statuses", "visual", "expected"),
    [
        (["passed", "passed"], [], "passed"),
        (["passed", "failed"], [], "failed"),
        (["passed"], ["tc-9002"], "blocked"),  # 等人工确认既不是失败也不是通过
        (["cancelled"], [], "blocked"),
        ([], [], "failed"),
    ],
)
def test_stage_status_merge(statuses, visual, expected):
    outcomes = [
        ui_execution.CaseOutcome(caseName=f"c{index}", testcaseId=f"TC-{index}", status=status)
        for index, status in enumerate(statuses)
    ]

    assert ui_execution._stage_status(outcomes, visual) == expected


# ── 输入解析（文件默认值 + 环境变量密钥 + CLI 覆盖）────────────────────────────


def _write_inputs(req_dir: Path, payload: dict) -> None:
    path = ui_execution.inputs_path(req_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")


def test_inputs_merge_defaults_then_per_case(req_dir: Path):
    _write_inputs(req_dir, {"defaults": {"env": "test34"}, "cases": {"tc-9002": {"phone_invalid": "123"}}})

    resolution = ui_execution.resolve_inputs(req_dir, case_names=["tc-9001", "tc-9002"])

    assert resolution.inputs["tc-9001"] == {"env": "test34"}
    assert resolution.inputs["tc-9002"] == {"env": "test34", "phone_invalid": "123"}


def test_secrets_come_from_env_and_never_from_the_file(req_dir: Path):
    """密钥只写 `passwordEnv`，文件里不出现明文——文件可能被误提交。"""
    _write_inputs(req_dir, {"defaults": {"phone": "13800000000", "passwordEnv": "UI_TEST_PASSWORD"}})

    resolution = ui_execution.resolve_inputs(
        req_dir, case_names=["tc-9001"], environ={"UI_TEST_PASSWORD": "s3cret"}
    )

    assert resolution.inputs["tc-9001"]["password"] == "s3cret"
    assert "passwordEnv" not in resolution.inputs["tc-9001"]
    assert "s3cret" not in ui_execution.inputs_path(req_dir).read_text(encoding="utf-8")


def test_missing_env_variable_warns_instead_of_inventing_a_value(req_dir: Path):
    _write_inputs(req_dir, {"defaults": {"passwordEnv": "UI_TEST_PASSWORD"}})

    resolution = ui_execution.resolve_inputs(req_dir, case_names=["tc-9001"], environ={})

    assert "password" not in resolution.inputs["tc-9001"]
    assert any("UI_TEST_PASSWORD" in item for item in resolution.warnings)


def test_cli_overrides_win_over_file_values(req_dir: Path):
    _write_inputs(req_dir, {"defaults": {"phone": "111"}, "cases": {"tc-9001": {"phone": "222"}}})

    resolution = ui_execution.resolve_inputs(
        req_dir,
        case_names=["tc-9001", "tc-9002"],
        overrides=["phone=333", "tc-9002.phone=444"],
    )

    assert resolution.inputs["tc-9001"]["phone"] == "333"  # 共享覆盖压过文件按 case 值
    assert resolution.inputs["tc-9002"]["phone"] == "444"  # 按 case 覆盖最优先


def test_missing_required_inputs_are_reported_not_defaulted(req_dir: Path):
    resolution = ui_execution.resolve_inputs(
        req_dir,
        case_names=["tc-9001", "tc-9002"],
        required={"tc-9001": ["phone"], "tc-9002": ["phone_invalid"]},
    )

    assert resolution.ok is False
    assert {item["caseName"] for item in resolution.missing} == {"tc-9001", "tc-9002"}


def test_bad_override_format_is_a_usage_error(req_dir: Path):
    with pytest.raises(WorkflowError) as excinfo:
        ui_execution.resolve_inputs(req_dir, case_names=["tc-9001"], overrides=["phone"])

    assert excinfo.value.code == "INVALID_ARGUMENT"


def test_compiled_case_inputs_reads_the_declared_requirements(req_dir: Path):
    names, required = ui_execution.compiled_case_inputs(req_dir)

    assert names == ["tc-9001", "tc-9002"]
    assert required["tc-9001"] == ["phone"]
    assert required["tc-9002"] == ["phone_invalid"]


# ── 接入点设置 ────────────────────────────────────────────────────────────────


def test_ui_agent_settings_reads_the_mcp_launch_config(tmp_path: Path):
    config = tmp_path / "config.yaml"
    config.write_text(
        yaml.safe_dump(
            {
                "uiAutoAgent": {
                    "mode": "mcp",
                    "mcp": {"command": "node", "args": ["/x/index.js"], "env": {"URL_ALLOWLIST": "localhost"}},
                    "workspaceRoot": "/x/ui-auto-agent",
                }
            },
            allow_unicode=True,
        ),
        encoding="utf-8",
    )

    settings = ui_execution.ui_agent_settings(config_path=config)

    assert settings["configured"] is True
    assert settings["command"] == "node"
    assert settings["args"] == ["/x/index.js"]
    assert settings["env"] == {"URL_ALLOWLIST": "localhost"}
    assert settings["workspaceRoot"] == "/x/ui-auto-agent"


def test_ui_agent_settings_reports_unconfigured_without_args(tmp_path: Path):
    config = tmp_path / "config.yaml"
    config.write_text(yaml.safe_dump({"uiAutoAgent": {"mode": "local"}}, allow_unicode=True), encoding="utf-8")

    settings = ui_execution.ui_agent_settings(config_path=config)

    assert settings["configured"] is False


# ── 真实执行 ──────────────────────────────────────────────────────────────────


@pytest.mark.skipif(not LIVE, reason="真实执行需显式开启：设 UI_AUTO_AGENT_LIVE=1")
@pytest.mark.skipif(not MCP_ENTRY.is_file(), reason=f"MCP server 未构建（{MCP_ENTRY}）")
def test_live_execution_writes_a_schema_valid_coverage(req_dir: Path):
    """跑通真实链路：装配工作区 → dry-run → start_flow → 写 COV。

    这里**不假设用例会通过**——Demo 的用例指向 ``localhost:8080``，本机没有服务，
    预期就是失败。失败也要能产出结构合法、归因正确的覆盖矩阵，这才是可用的链路。
    """
    result = ui_execution.run_ui_automation(
        req_dir,
        ui_agent_home=UI_AGENT_HOME,
        mcp_args=LIVE_ARGS,
        mcp_env=LIVE_ENV,
        inputs={"tc-9001": {"phone": "13800000000"}, "tc-9002": {"phone_invalid": "123"}},
        timeout_s=600,
    )

    # 无论通过与否，都必须留下可审计的结果
    assert result.coveragePath is not None and result.coveragePath.is_file(), result.message
    assert result.outcomes, "执行必须给出每个 case 的结果"
    assert result.stageStatus in {"passed", "failed", "blocked"}

    payload = yaml.safe_load(result.coveragePath.read_text(encoding="utf-8"))
    assert payload["id"].startswith("COV-")
    assert len(payload["results"]) == len(result.outcomes)

    for entry in payload["results"]:
        assert entry["status"] in {"passed", "failed", "skipped"}
        if entry["status"] == "failed":
            assert entry["attribution"] in {
                "locator",
                "assertion",
                "site",
                "harness",
                "cancelled",
                "unknown",
            }, "真实失败必须带归因，否则排障无从下手"

    ok, messages = _validate(result.coveragePath)
    assert ok, messages


@pytest.mark.skipif(not LIVE, reason="真实执行需显式开启：设 UI_AUTO_AGENT_LIVE=1")
@pytest.mark.skipif(not MCP_ENTRY.is_file(), reason=f"MCP server 未构建（{MCP_ENTRY}）")
def test_live_execution_never_leaks_inputs(req_dir: Path):
    """真实执行后，覆盖矩阵里不得出现我们传进去的原始输入。"""
    phone = "13800000000"
    result = ui_execution.run_ui_automation(
        req_dir,
        ui_agent_home=UI_AGENT_HOME,
        mcp_args=LIVE_ARGS,
        mcp_env=LIVE_ENV,
        inputs={"tc-9001": {"phone": phone}, "tc-9002": {"phone_invalid": "123"}},
        timeout_s=600,
    )

    dumped = json.dumps(yaml.safe_load(result.coveragePath.read_text(encoding="utf-8")), ensure_ascii=False)

    assert phone not in dumped
