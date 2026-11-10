from pathlib import Path
import re

from app.workflow.cli import main
from app.workflow.wizard import render_menu


def test_cli_can_run_standalone_code_review(tmp_path: Path, capsys) -> None:
    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)

    exit_code = main(
        [
            "review-code",
            "--requirements-root",
            str(tmp_path / "requirements"),
            "--repo",
            str(repo),
            "--base",
            "main",
            "--head",
            "feature/test",
            "--title",
            "代码评审",
        ]
    )

    assert exit_code == 0
    assert "toolRunId" in capsys.readouterr().out


def test_cli_can_generate_testcase_from_input_file(tmp_path: Path, capsys) -> None:
    input_path = tmp_path / "testcase.yaml"
    input_path.write_text(
        "title: 独立用例\nasset:\n  steps: []\n  expected: []\n",
        encoding="utf-8",
    )

    exit_code = main(
        [
            "generate-testcases",
            "--requirements-root",
            str(tmp_path / "requirements"),
            "--input",
            str(input_path),
        ]
    )

    assert exit_code == 0
    assert "assetPath" in capsys.readouterr().out


def test_cli_can_analyze_prd_from_structured_input(tmp_path: Path, capsys) -> None:
    input_path = tmp_path / "requirement.yaml"
    input_path.write_text(
        "title: 订单查询\nasset:\n  summary: 查询订单\n  acceptance: [订单列表可见]\n",
        encoding="utf-8",
    )

    exit_code = main(
        [
            "analyze-prd",
            "--requirements-root",
            str(tmp_path / "requirements"),
            "--requirement-id",
            "order_query",
            "--input",
            str(input_path),
        ]
    )

    assert exit_code == 0
    output = capsys.readouterr().out
    assert "requirement" in output
    assert re.search(r"REQ-\d{8}-order_query", output)


def test_wizard_menu_contains_all_independent_tools() -> None:
    menu = render_menu()

    for command in (
        "analyze-prd",
        "generate-testcases",
        "review-code",
        "review-completeness",
        "automate-ui",
    ):
        assert command in menu
