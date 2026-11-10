"""旧 CLI 入口在统一项目里必须仍然可达。

旧项目对外暴露 ``workflow tool run|start|finish`` 以及
``--json`` / ``--ascii`` / ``--version`` 等全局参数；新入口增加了五个工具子命令，
但不能因此把旧入口变成 ``invalid choice``。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.workflow.cli import LEGACY_COMMANDS, main


def test_tool_command_is_registered_as_legacy() -> None:
    assert "tool" in LEGACY_COMMANDS


def test_tool_help_routes_to_legacy_cli(capsys) -> None:
    code = main(["tool", "--help"])
    out = capsys.readouterr().out

    assert code == 0
    assert "TOOL_COMMAND" in out


def test_global_json_flag_before_command_routes_to_legacy(tmp_path: Path, capsys) -> None:
    req = tmp_path / "REQ-1"
    req.mkdir()
    code = main(["--json", "status", str(req)])
    out = capsys.readouterr().out

    assert code == 0
    assert '"command": "status"' in out


def test_global_ascii_flag_before_command_routes_to_legacy(tmp_path: Path, capsys) -> None:
    req = tmp_path / "REQ-2"
    req.mkdir()
    code = main(["--ascii", "status", str(req)])

    assert code == 0


def test_version_flag_prints_version(capsys) -> None:
    code = main(["--version"])
    out = capsys.readouterr().out

    assert code == 0
    assert "workflow 0.1.0" in out


def test_new_subcommand_help_still_lists_five_tools(capsys) -> None:
    with pytest.raises(SystemExit) as excinfo:
        main(["--help"])

    assert excinfo.value.code == 0
    out = capsys.readouterr().out
    for name in (
        "analyze-prd",
        "generate-testcases",
        "review-code",
        "review-completeness",
        "automate-ui",
    ):
        assert name in out
