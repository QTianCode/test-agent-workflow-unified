"""文档与代码不漂移。

CLI 参考和排障文档如果和代码不一致，比没有文档更糟——用户会照着敲一条不存在的命令。
这些断言把"文档漂移"变成可测的失败。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.workflow.compat import cli, demo
from app.workflow.compat.commands import COMMAND_NAMES
from app.workflow.compat.errors import ERROR_CATALOG, EXIT_AWAITING_REVIEW, EXIT_BLOCKED, EXIT_FAILED, EXIT_OK, EXIT_USAGE

PROJECT_ROOT = Path(__file__).resolve().parents[2]
CLI_REFERENCE = PROJECT_ROOT / "docs" / "workflow-cli-reference.md"
TROUBLESHOOTING = PROJECT_ROOT / "docs" / "workflow-troubleshooting.md"


def _text(path: Path) -> str:
    assert path.is_file(), f"文档缺失：{path}"
    return path.read_text(encoding="utf-8")


# ── 命令 ──────────────────────────────────────────────────────────────────────


def test_every_command_is_documented():
    reference = _text(CLI_REFERENCE)

    missing = [name for name in COMMAND_NAMES if f"`{name}`" not in reference]
    assert not missing, f"CLI 参考缺少这些命令：{missing}"


def test_documented_commands_are_actually_registered():
    """反向检查：文档里不该出现代码里没有的命令（例如已删除的旧命令）。"""
    reference = _text(CLI_REFERENCE)

    for candidate in ("orchestrate", "execute", "coverage-run"):
        assert f"python -m workflow {candidate}" not in reference, f"文档提到未注册的命令：{candidate}"


def test_version_in_the_reference_matches_the_code():
    from app.workflow.compat import __version__

    assert __version__ in _text(CLI_REFERENCE)


# ── 错误码与退出码 ────────────────────────────────────────────────────────────


def test_every_error_code_is_documented():
    troubleshooting = _text(TROUBLESHOOTING)

    missing = [code for code in ERROR_CATALOG if code not in troubleshooting]
    assert not missing, f"排障文档缺少这些错误码：{missing}"


def test_every_exit_code_is_documented_in_the_reference():
    """完整退出码表**只在** CLI 参考里维护一份，避免两处各写一张表然后慢慢分叉。"""
    reference = _text(CLI_REFERENCE)

    for code in (EXIT_OK, EXIT_FAILED, EXIT_USAGE, EXIT_BLOCKED, EXIT_AWAITING_REVIEW):
        assert f"`{code}`" in reference, f"CLI 参考未说明退出码 {code}"


def test_troubleshooting_explains_the_non_zero_codes():
    """排障文档只需要讲清"非零码意味着什么、下一步做什么"，不必重复整张表。"""
    troubleshooting = _text(TROUBLESHOOTING)

    for code in (EXIT_FAILED, EXIT_USAGE, EXIT_BLOCKED, EXIT_AWAITING_REVIEW):
        assert f"`{code}`" in troubleshooting, f"排障文档未说明退出码 {code}"
    assert "workflow-cli-reference.md" in troubleshooting, "排障文档应指向完整退出码表"


def test_plan_mandated_failure_scenarios_are_covered():
    """计划 Task 10 Step 3 点名要求覆盖的故障场景。"""
    troubleshooting = _text(TROUBLESHOOTING)

    for scenario in (
        "CDP_NOT_AVAILABLE",
        "VISION_NOT_CONFIGURED",
        "MCP_CALL_FAILED",
        "CASE_COMPILE_FAILED",
        "ELEMENT_NOT_FOUND",
        "FRAME_CONTENT_UNAVAILABLE",
        "OUTPUT_NOT_WRITABLE",
    ):
        assert scenario in troubleshooting, f"计划要求覆盖的场景缺失：{scenario}"


def test_attribution_codes_are_separated_from_workflow_error_codes():
    """`ELEMENT_NOT_FOUND` 是 harness 的错误码，不是 workflow 的错误码。

    文档若不区分这两者，用户会去 `ERROR_CATALOG` 里找一个根本不存在的码。
    """
    troubleshooting = _text(TROUBLESHOOTING)

    assert "ELEMENT_NOT_FOUND" not in ERROR_CATALOG
    assert "FRAME_CONTENT_UNAVAILABLE" not in ERROR_CATALOG
    assert "harness 侧错误码是 `NOT_FOUND`" in troubleshooting


# ── --json 的 stdout 纯净性 ───────────────────────────────────────────────────


def _run_json(argv: list[str], capsys) -> dict:
    """跑一条命令并要求 stdout 是纯 JSON。诊断信息写 stderr 是允许的。"""
    code = cli.main([*argv, "--json"])
    captured = capsys.readouterr()
    payload = json.loads(captured.out)  # stdout 混入任何非 JSON 文本都会在这里失败
    return {"code": code, "payload": payload, "stderr": captured.err}


@pytest.fixture
def req_dir(tmp_path: Path) -> Path:
    target = tmp_path / "REQ-900"
    demo.materialize_demo(target, mode="offline")
    return target


def test_json_stdout_is_pure_for_every_command(req_dir: Path, capsys):
    """所有命令都必须满足「stdout 仅 JSON」——这是可管道消费的前提。"""
    for argv in (
        ["doctor"],
        ["demo", "--offline", "--output", str(req_dir.parent / "out")],
        ["validate", str(req_dir)],
        ["compile", str(req_dir)],
        ["status", str(req_dir)],
        ["report", str(req_dir)],
        ["run", str(req_dir), "--offline"],
        ["approve", str(req_dir), "--stage", "prd_analysis"],
        ["resume", str(req_dir), "--offline"],
        ["reject", str(req_dir), "--stage", "prd_analysis", "--reason", "探测"],
        ["rerun", str(req_dir), "--stage", "source_check", "--offline"],
    ):
        result = _run_json(argv, capsys)
        assert result["payload"].get("command") == argv[0]


# ── 过期表述 ──────────────────────────────────────────────────────────────────


def test_user_facing_docs_have_no_stale_pending_markers():
    """Task 10 Step 5：清理旧的"待实现"说明。

    `docs/superpowers/plans/` 下的计划文档是**历史记录**，允许保留过期表述；
    README 与 AI_GUIDE 是面向当前使用者的，不能再说"某命令尚未实现"。
    """
    stale = ("待实现", "尚未实现", "会随后续里程碑交付", "未实现的命令")

    for name in ("README.md", "agent/AI_GUIDE.md"):
        text = _text(PROJECT_ROOT / name)
        hits = [phrase for phrase in stale if phrase in text]
        assert not hits, f"{name} 仍有过期表述：{hits}"


def test_reference_and_troubleshooting_are_linked_from_readme():
    """文档链接必须可达，否则写了也没人找得到。"""
    readme = _text(PROJECT_ROOT / "README.md")

    assert "docs/workflow-cli-reference.md" in readme
    assert "docs/workflow-troubleshooting.md" in readme
