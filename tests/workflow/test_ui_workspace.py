"""内建工作区：让本仓库编译出的 case 能被真实 Harness 加载。

关键验证不是"文件写对了"，而是**真实 Harness 认不认**——
所以核心用例会把工作区根注入 MCP server，调 `validate_case` / `dry_run_flow` 让它自己判断。
这两步都只读定义、不导航、不打站点，可以安全自动化。

依赖外部项目（`D:/ui-auto-agent`），缺了则相关用例跳过。
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
import yaml

from app.workflow.compat import demo, ui_agent, ui_workspace
from app.workflow.compat.errors import WorkflowError

UI_AGENT_HOME = Path(os.environ.get("UI_AUTO_AGENT_HOME", "D:/ui-auto-agent"))
MCP_ENTRY = UI_AGENT_HOME / "packages" / "mcp-server" / "dist" / "src" / "index.js"
PROJECT_ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def req_dir(tmp_path: Path) -> Path:
    """一份带真实编译产物的需求目录（用离线 Demo，避免依赖本机私有资产）。"""
    target = tmp_path / "REQ-900"
    demo.materialize_demo(target, mode="offline")
    return target


# ── 结构 ──────────────────────────────────────────────────────────────────────


def test_workspace_has_the_layout_the_harness_expects(req_dir: Path):
    workspace = ui_workspace.build_workspace(req_dir, ui_agent_home=UI_AGENT_HOME)

    assert workspace.caseNames == ["tc-9001", "tc-9002"]
    for name in workspace.caseNames:
        case_home = workspace.root / "cases" / name
        assert (case_home / "case.yaml").is_file()
        assert (case_home / "current.json").is_file()
        assert (case_home / "scripts" / f"{ui_workspace.SCRIPT_VERSION}.json").is_file()
    assert (workspace.root / ui_workspace.CONFIG_FILENAME).is_file()
    assert workspace.reportsDir is not None and workspace.reportsDir.is_dir()


def test_env_points_the_harness_at_our_workspace(req_dir: Path):
    """不设这个变量，Harness 会去自己的仓库找 case，然后报 case not found。"""
    workspace = ui_workspace.build_workspace(req_dir, ui_agent_home=UI_AGENT_HOME)

    assert workspace.env == {"UI_AUTO_AGENT_WORKSPACE_ROOT": str(workspace.root).replace("\\", "/")}


def test_pointer_and_script_version_agree_with_the_directory_name(req_dir: Path):
    """`CaseStore.getCurrentScript` 会校验 `pointer.case === name`，不一致直接报 INVALID_CASE。"""
    workspace = ui_workspace.build_workspace(req_dir, ui_agent_home=UI_AGENT_HOME)

    for name in workspace.caseNames:
        case_home = workspace.root / "cases" / name
        pointer = json.loads((case_home / "current.json").read_text(encoding="utf-8"))
        script = json.loads((case_home / "scripts" / f"{ui_workspace.SCRIPT_VERSION}.json").read_text(encoding="utf-8"))

        assert pointer["case"] == name
        assert pointer["currentVersion"] == ui_workspace.SCRIPT_VERSION
        assert script["caseName"] == name
        assert script["version"] == ui_workspace.SCRIPT_VERSION


def test_script_stub_is_honest_about_not_being_a_real_script(req_dir: Path):
    """占位脚本必须自证是占位：否则会被误当成可用脚本去跑录制/回放。"""
    workspace = ui_workspace.build_workspace(req_dir, ui_agent_home=UI_AGENT_HOME)
    script = json.loads(
        (workspace.root / "cases" / "tc-9001" / "scripts" / f"{ui_workspace.SCRIPT_VERSION}.json").read_text(encoding="utf-8")
    )

    assert script["schemaVersion"] == "case-script.v1"
    assert "占位" in json.dumps(script, ensure_ascii=False)


def test_workspace_is_inside_the_requirement_and_not_the_external_project(req_dir: Path):
    """不修改外部项目：工作区必须落在需求目录下。"""
    workspace = ui_workspace.build_workspace(req_dir, ui_agent_home=UI_AGENT_HOME)

    assert workspace.root == req_dir / ui_workspace.WORKSPACE_DIRNAME
    assert UI_AGENT_HOME not in workspace.root.parents


# ── 密钥 ──────────────────────────────────────────────────────────────────────


def test_neighbour_secrets_never_reach_the_workspace(tmp_path: Path):
    """外部项目的 apiKey 不得被复制进需求目录。"""
    home = tmp_path / "ui-auto-agent"
    home.mkdir()
    (home / ui_workspace.CONFIG_FILENAME).write_text(
        yaml.safe_dump(
            {
                "driver": {"browser": "chromium", "headless": True},
                "vision": {"apiKey": "sk-this-must-not-be-copied-1234567890", "model": "qwen3-vl-flash", "apiKeyEnv": "DASHSCOPE_API_KEY"},
                "auth": {"token": "ghp_shouldnotleak0000000000"},
            },
            allow_unicode=True,
        ),
        encoding="utf-8",
    )
    req = tmp_path / "REQ-900"
    req.mkdir()

    workspace = ui_workspace.build_workspace(req, ui_agent_home=home)
    text = (workspace.root / ui_workspace.CONFIG_FILENAME).read_text(encoding="utf-8")

    assert "sk-this-must-not-be-copied" not in text
    assert "ghp_shouldnotleak" not in text
    # 非密钥结构保留，apiKeyEnv 间接引用也保留
    assert "chromium" in text
    assert "DASHSCOPE_API_KEY" in text


def test_missing_neighbour_config_degrades_with_a_warning(tmp_path: Path):
    """没有外部配置时不能静默：生成最小配置并说明视觉可能降级。"""
    req = tmp_path / "REQ-900"
    req.mkdir()

    workspace = ui_workspace.build_workspace(req, ui_agent_home=tmp_path / "absent")

    assert workspace.configSource is None
    assert any("视觉" in item for item in workspace.warnings)


def test_workspace_is_not_tracked_by_git():
    """工作区是运行产物，不能被提交（否则会把 demo/ 这类跟踪目录弄脏）。"""
    ignored = (PROJECT_ROOT / ".gitignore").read_text(encoding="utf-8")

    assert f"{ui_workspace.WORKSPACE_DIRNAME}/" in ignored


# ── 拒绝写不合法的东西 ────────────────────────────────────────────────────────


def test_invalid_case_name_fails_loudly(tmp_path: Path):
    """Harness 的 case 名只允许小写字母数字与连字符——不合法就别写，写到工作区也是白写。"""
    req = tmp_path / "REQ-900"
    (req / "automation").mkdir(parents=True)
    (req / "automation" / "case-中文名.yaml").write_text(
        yaml.safe_dump(
            {"schemaVersion": "case.v1", "name": "订单查询", "title": "x", "description": "y"},
            allow_unicode=True,
        ),
        encoding="utf-8",
    )

    with pytest.raises(WorkflowError) as excinfo:
        ui_workspace.build_workspace(req)

    assert excinfo.value.code == "CASE_COMPILE_FAILED"
    assert "命名约束" in excinfo.value.message


# ── 真实 Harness 验收 ─────────────────────────────────────────────────────────


@pytest.mark.skipif(not MCP_ENTRY.is_file(), reason=f"ui-auto-agent MCP server 未构建（{MCP_ENTRY}）")
def test_the_real_harness_accepts_our_workspace(req_dir: Path):
    """**核心验证**：把工作区交给真实 Harness，让它自己判断我们的 case 合不合法。

    这条用例能抓到"文件写对了但 Harness 不认"这类问题——例如 case.yaml 缺字段、
    case 名不合规、指针与脚本版本不一致。
    """
    workspace = ui_workspace.build_workspace(req_dir, ui_agent_home=UI_AGENT_HOME)

    mcp = ui_agent.McpSession(command="node", args=[str(MCP_ENTRY)], env=workspace.env, timeout_s=90)
    with mcp:
        listing = mcp.call("list_cases")
        assert listing.ok, listing.error_message
        assert set(workspace.caseNames) <= set(listing.payload["cases"]), (
            "Harness 没有列出我们装配的 case，说明工作区根或目录结构不对"
        )

        for name in workspace.caseNames:
            result = mcp.call("validate_case", {"case_name": name, "source": "case"})
            assert result.ok, f"{name}: {result.error_message}"
            assert result.payload.get("name") == name


@pytest.mark.skipif(not MCP_ENTRY.is_file(), reason=f"ui-auto-agent MCP server 未构建（{MCP_ENTRY}）")
def test_the_real_harness_dry_run_passes_on_our_workspace(req_dir: Path):
    """dry-run 会做更严的结构与能力校验，且**不执行**——正好用来验编译产物是否真能用。"""
    workspace = ui_workspace.build_workspace(req_dir, ui_agent_home=UI_AGENT_HOME)

    mcp = ui_agent.McpSession(command="node", args=[str(MCP_ENTRY)], env=workspace.env, timeout_s=120)
    with mcp:
        for name in workspace.caseNames:
            result = mcp.call("dry_run_flow", {"case_name": name, "source": "case"})
            assert result.ok, f"{name}: {result.error_message}"
            assert result.payload.get("ok") is not False
