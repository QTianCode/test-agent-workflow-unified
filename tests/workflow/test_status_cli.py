"""`workflow status` CLI：只读、结构化、给出下一步。"""
from __future__ import annotations

import json
from pathlib import Path

from app.workflow.compat import cli
from app.workflow.compat.errors import EXIT_USAGE


def _json_of(capsys) -> dict:
    return json.loads(capsys.readouterr().out)


def test_status_reads_legacy_manifest_as_not_started(tmp_path: Path, capsys):
    req = tmp_path / "REQ-900153"
    req.mkdir()
    (req / "manifest.yaml").write_text(
        "reqId: REQ-900153\ntitle: 旧格式\nassets:\n  requirement: [REQ-900153]\n",
        encoding="utf-8",
    )

    code = cli.main(["status", str(req), "--json"])
    payload = _json_of(capsys)

    assert code == 0
    assert payload["command"] == "status"
    assert payload["run"]["status"] == "not_started"
    assert payload["nextAction"]["command"].startswith("workflow run")


def test_status_reports_stage_state_and_next_action(tmp_path: Path, capsys):
    req = tmp_path / "REQ-900153"
    req.mkdir()
    (req / "manifest.yaml").write_text(
        "reqId: REQ-900153\n"
        "assets: {}\n"
        "run:\n"
        "  status: awaiting_review\n"
        "  currentStage: testcase_generation\n"
        "stages:\n"
        "  prd_analysis:\n"
        "    status: passed\n"
        "    inputHash: sha256:aaa\n"
        "    outputHash: sha256:bbb\n",
        encoding="utf-8",
    )

    code = cli.main(["status", str(req), "--json"])
    payload = _json_of(capsys)

    assert code == 0
    assert payload["stages"]["prd_analysis"]["status"] == "passed"
    assert payload["nextAction"]["command"].startswith("workflow approve")
    assert "testcase_generation" in payload["nextAction"]["command"]


def test_status_never_modifies_the_manifest(tmp_path: Path, capsys):
    req = tmp_path / "REQ-900153"
    req.mkdir()
    manifest = req / "manifest.yaml"
    manifest.write_text("reqId: REQ-900153\n", encoding="utf-8")
    before = manifest.read_text(encoding="utf-8")

    cli.main(["status", str(req), "--json"])
    capsys.readouterr()

    assert manifest.read_text(encoding="utf-8") == before


def test_status_human_output_shows_stage_and_next_step(demo_requirement: Path, capsys):
    cli.main(["run", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()

    cli.main(["status", str(demo_requirement)])
    out = capsys.readouterr().out

    assert "=== 运行状态 ===" in out
    assert "下一步：" in out
    assert "源检查" in out  # 阶段用中文标题展示，而不是内部 id


def test_status_on_missing_directory_is_a_usage_error(tmp_path: Path, capsys):
    code = cli.main(["status", str(tmp_path / "nope"), "--json"])

    assert code == EXIT_USAGE
    assert _json_of(capsys)["error"]["code"] == "REQ_DIR_NOT_FOUND"
