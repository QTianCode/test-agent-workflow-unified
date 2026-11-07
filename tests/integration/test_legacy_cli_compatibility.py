from app.workflow.cli import LEGACY_COMMANDS, main


def test_legacy_command_set_is_registered() -> None:
    expected = {
        "doctor",
        "init",
        "demo",
        "validate",
        "compile",
        "status",
        "run",
        "approve",
        "reject",
        "resume",
        "rerun",
        "report",
        "migrate",
    }

    assert expected <= set(LEGACY_COMMANDS)


def test_legacy_help_is_not_reported_as_unknown(capsys) -> None:
    exit_code = main(["doctor", "--help"])

    assert exit_code == 0
    assert "usage" in capsys.readouterr().out.lower()
