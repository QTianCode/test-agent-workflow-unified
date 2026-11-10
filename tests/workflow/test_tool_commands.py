from __future__ import annotations

import json
from pathlib import Path

import yaml

from app.workflow.compat import cli, commands, ui_execution


def _payload(capsys) -> dict:
    return json.loads(capsys.readouterr().out)


def test_tool_run_compile_creates_a_tool_report(demo_requirement: Path, capsys):
    code = cli.main(["tool", "run", "compile", str(demo_requirement), "--json"])
    payload = _payload(capsys)

    assert code == 0
    assert payload["toolRunId"].startswith("TOOLRUN-")
    assert payload["status"] == "passed"
    assert (demo_requirement / payload["report"]).is_file()


def test_agent_tool_can_start_and_finish_around_skill_execution(tmp_path: Path, capsys):
    req = tmp_path / "requirements" / "REQ-027"
    (req / "testcases").mkdir(parents=True)
    (req / "manifest.yaml").write_text("reqId: REQ-027\n", encoding="utf-8")

    assert cli.main(["tool", "start", "completeness_review", str(req), "--json"]) == 0
    started = _payload(capsys)
    run_dir = req / started["runDir"]

    (req / "review").mkdir()
    (req / "review" / "REV-027.yaml").write_text("id: REV-027\n", encoding="utf-8")

    assert cli.main(
        [
            "tool",
            "finish",
            str(run_dir),
            "--status",
            "passed",
            "--output",
            "review/REV-027.yaml",
            "--json",
        ]
    ) == 0
    finished = _payload(capsys)

    assert finished["toolRunId"] == started["toolRunId"]
    assert (req / finished["report"]).is_file()
    manifest = yaml.safe_load((req / "manifest.yaml").read_text(encoding="utf-8"))
    assert manifest["runs"]["tools"][-1]["status"] == "passed"


def test_tool_finish_rejects_missing_output(tmp_path: Path, capsys):
    req = tmp_path / "requirements" / "REQ-027"
    req.mkdir(parents=True)
    (req / "manifest.yaml").write_text("reqId: REQ-027\n", encoding="utf-8")
    cli.main(["tool", "start", "completeness_review", str(req), "--json"])
    started = _payload(capsys)
    run_dir = req / started["runDir"]

    code = cli.main(
        ["tool", "finish", str(run_dir), "--status", "passed", "--output", "review/missing.yaml", "--json"]
    )
    payload = _payload(capsys)

    assert code != 0
    assert payload["error"]["code"] == "OUTPUT_NOT_FOUND"
    state = yaml.safe_load((run_dir / "run.yaml").read_text(encoding="utf-8"))
    assert state["status"] == "running"


def test_tool_input_record_redacts_cli_inputs(demo_requirement: Path, monkeypatch, capsys):
    monkeypatch.setattr(commands, "_load_root_validate", lambda: type("Validator", (), {
        "validate_requirement_dir_result": lambda _self, _req, ascii_mode: {"ok": True}
    })())

    cli.main(["tool", "run", "validate", str(demo_requirement), "--input", "password=secret", "--json"])
    payload = _payload(capsys)
    input_path = demo_requirement / payload["runDir"] / "input.json"

    text = input_path.read_text(encoding="utf-8")
    assert "secret" not in text
    assert "[REDACTED]" in text


def test_standalone_ui_tool_archives_tool_run_and_coverage(demo_requirement: Path, monkeypatch, capsys):
    coverage = demo_requirement / "coverage" / "COV-900.yaml"
    coverage.parent.mkdir(parents=True, exist_ok=True)
    coverage.write_text("schemaVersion: testassets.v1\nid: COV-900\nresults: []\n", encoding="utf-8")
    fake = ui_execution.UiRunResult(
        ok=True,
        stageStatus="passed",
        coveragePath=coverage,
        message="独立 UI 工具调用完成",
    )
    monkeypatch.setattr(
        ui_execution,
        "ui_agent_settings",
        lambda: {"configured": True, "command": "node", "args": ["fake.js"], "env": {}, "workspaceRoot": None},
    )
    monkeypatch.setattr(ui_execution, "compiled_case_inputs", lambda _req: ([], {}))
    monkeypatch.setattr(ui_execution, "resolve_inputs", lambda *args, **kwargs: ui_execution.InputResolution())
    monkeypatch.setattr(ui_execution, "run_ui_automation", lambda *args, **kwargs: fake)

    code = cli.main(["tool", "run", "ui_automation", str(demo_requirement), "--json"])
    payload = _payload(capsys)

    assert code == 0
    assert payload["status"] == "passed"
    run_root = demo_requirement / payload["runDir"]
    assert (run_root / "REPORT.md").is_file()
    assert (run_root / "output-index.json").is_file()
    assert "coverage/COV-900.yaml" in json.loads((run_root / "output-index.json").read_text())["outputs"]


def test_tool_exception_is_finalized_with_a_report(demo_requirement: Path, monkeypatch, capsys):
    monkeypatch.setattr(commands, "_load_root_validate", lambda: (_ for _ in ()).throw(RuntimeError("compiler exploded")))

    code = cli.main(["tool", "run", "validate", str(demo_requirement), "--json"])
    payload = _payload(capsys)

    assert code != 0
    assert payload["status"] == "failed"
    run_root = demo_requirement / payload["runDir"]
    state = yaml.safe_load((run_root / "run.yaml").read_text(encoding="utf-8"))
    assert state["status"] == "failed"
    assert "compiler exploded" in (run_root / "REPORT.md").read_text(encoding="utf-8")
