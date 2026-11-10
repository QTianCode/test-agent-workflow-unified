"""run / resume / approve / reject / rerun 的 CLI 端到端行为。

这些测试补上了返工计划里点名的缺口：Task 5 的 manifest/approval 能力此前只有单元测试，
没有一条从 CLI 进去的端到端验证。
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.workflow.compat import cli
from app.workflow.compat.errors import EXIT_AWAITING_REVIEW, EXIT_BLOCKED, EXIT_OK, EXIT_USAGE
from app.workflow.compat.manifest_store import ManifestStore


def _json_of(capsys) -> dict:
    return json.loads(capsys.readouterr().out)


def _grant_all_gates(req: Path, capsys) -> dict:
    """走完两次审核门禁，直到 compile 执行完；返回最后一步的 JSON 结果。

    每步都要把 capsys 读掉：否则 stdout 会累积成多份 JSON 拼接，`json.loads` 直接报
    "Extra data"——那是测试写法问题，不是被测代码的问题。
    """
    payload: dict = {}
    for argv in (
        ["run", str(req), "--offline", "--json"],
        ["approve", str(req), "--stage", "prd_analysis", "--json"],
        ["resume", str(req), "--offline", "--json"],
        ["approve", str(req), "--stage", "testcase_generation", "--json"],
        ["resume", str(req), "--offline", "--json"],
    ):
        cli.main(argv)
        payload = json.loads(capsys.readouterr().out)
    return payload


# ── run ───────────────────────────────────────────────────────────────────────


def test_run_stops_at_approval_gate_with_exit_code_4(demo_requirement: Path, capsys):
    code = cli.main(["run", str(demo_requirement), "--offline", "--non-interactive", "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_AWAITING_REVIEW
    assert payload["run"]["status"] == "awaiting_review"
    assert payload["nextAction"]["command"].startswith("workflow approve")


def test_run_json_stdout_is_pure_json(demo_requirement: Path, capsys):
    cli.main(["run", str(demo_requirement), "--offline", "--json"])
    captured = capsys.readouterr()

    payload = json.loads(captured.out)  # 有杂质就会在这里失败
    assert payload["command"] == "run"
    assert captured.err == ""


def test_run_human_output_explains_the_gate(demo_requirement: Path, capsys):
    cli.main(["run", str(demo_requirement), "--offline"])
    out = capsys.readouterr().out

    assert "等待人工审核" in out
    assert "下一步：" in out


def test_run_without_source_blocks_with_actionable_error(empty_requirement: Path, capsys):
    code = cli.main(["run", str(empty_requirement), "--offline", "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_BLOCKED
    assert payload["stages"]["source_check"]["status"] == "blocked"
    assert payload["stages"]["source_check"]["error"]["code"] == "SOURCE_MISSING"


# ── approve / reject ──────────────────────────────────────────────────────────


def test_approve_requires_a_recorded_output_hash(tmp_path: Path, capsys):
    """没有产物指纹的批准不是"绑定版本的批准"，必须拒绝创建。"""
    req = tmp_path / "REQ-900153"
    req.mkdir()
    (req / "manifest.yaml").write_text(
        "reqId: REQ-900153\nstages:\n  prd_analysis:\n    status: passed\n",
        encoding="utf-8",
    )

    code = cli.main(["approve", str(req), "--stage", "prd_analysis", "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_USAGE
    assert payload["error"]["code"] == "INVALID_ARGUMENT"
    assert ManifestStore(req).approvals() == [], "失败时不得留下半条审核记录"


def test_approve_rejects_unknown_stage(demo_requirement: Path, capsys):
    cli.main(["run", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()

    code = cli.main(["approve", str(demo_requirement), "--stage", "not-a-stage", "--json"])

    assert code == EXIT_USAGE
    assert _json_of(capsys)["error"]["code"] == "INVALID_ARGUMENT"


def test_approve_binds_the_current_output_hash(demo_requirement: Path, capsys):
    cli.main(["run", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()

    code = cli.main(["approve", str(demo_requirement), "--stage", "prd_analysis", "--comment", "已核对", "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_OK
    recorded = payload["approval"]["outputHash"]
    assert recorded
    assert ManifestStore(demo_requirement).stage("prd_analysis")["outputHash"] == recorded


def test_approve_is_refused_when_artifacts_changed_after_passing(demo_requirement: Path, capsys):
    """产物变了还对旧版本批准，等于给伪成功盖章。"""
    cli.main(["run", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()

    summary = next((demo_requirement / "requirement").glob("*.md"))
    summary.write_text(summary.read_text(encoding="utf-8") + "\n改动\n", encoding="utf-8")

    code = cli.main(["approve", str(demo_requirement), "--stage", "prd_analysis", "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_USAGE
    assert payload["error"]["code"] == "INVALID_ARGUMENT"
    assert "变化" in payload["error"]["message"]


def test_reject_requires_a_reason_at_the_cli_level(demo_requirement: Path, capsys):
    code = cli.main(["reject", str(demo_requirement), "--stage", "prd_analysis", "--json"])

    assert code == EXIT_USAGE
    assert "reason" in _json_of(capsys)["error"]["message"]


def test_reject_marks_stage_and_run_failed(demo_requirement: Path, capsys):
    cli.main(["run", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()

    code = cli.main(["reject", str(demo_requirement), "--stage", "prd_analysis", "--reason", "缺少边界场景", "--json"])
    assert code == EXIT_OK
    capsys.readouterr()

    status = cli.main(["status", str(demo_requirement), "--json"])
    payload = _json_of(capsys)

    assert status == EXIT_OK
    assert payload["stages"]["prd_analysis"]["status"] == "failed"
    assert payload["run"]["status"] == "failed"
    assert payload["nextAction"]["command"].startswith("workflow resume")


# ── resume / rerun ────────────────────────────────────────────────────────────


def test_full_offline_flow_reaches_compile_and_skips_external(demo_requirement: Path, capsys):
    payout = _grant_all_gates(demo_requirement, capsys)

    assert payout["command"] == "resume"
    assert payout["run"]["status"] == "partial"
    assert "compile" in payout["executed"]
    assert set(payout["skipped"]) == {"ui_automation", "coverage"}
    assert (demo_requirement / "automation" / "case-tc-9001.yaml").is_file()


def test_rerun_stage_only_touches_that_stage_and_downstream(demo_requirement: Path, capsys):
    _grant_all_gates(demo_requirement, capsys)
    capsys.readouterr()

    code = cli.main(["rerun", str(demo_requirement), "--stage", "compile", "--offline", "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_OK
    assert payload["rerun"]["targets"] == ["compile", "ui_automation", "coverage"]
    assert payload["executed"] == ["compile"]


def test_rerun_rejects_multiple_scopes(demo_requirement: Path, capsys):
    code = cli.main(["rerun", str(demo_requirement), "--stage", "compile", "--failed", "--json"])

    assert code == EXIT_USAGE
    assert _json_of(capsys)["error"]["code"] == "INVALID_ARGUMENT"


def test_rerun_failed_with_nothing_failed_is_a_clear_error(demo_requirement: Path, capsys):
    _grant_all_gates(demo_requirement, capsys)
    capsys.readouterr()

    code = cli.main(["rerun", str(demo_requirement), "--failed", "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_USAGE
    assert "没有失败" in payload["error"]["message"]


def test_rerun_failed_finds_a_blocked_stage(demo_requirement: Path, capsys):
    _grant_all_gates(demo_requirement, capsys)
    capsys.readouterr()
    # 非离线跑一次，ui_automation 会被阻断（不伪造成功）
    cli.main(["resume", str(demo_requirement), "--json"])
    capsys.readouterr()

    code = cli.main(["rerun", str(demo_requirement), "--failed", "--offline", "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_OK
    assert payload["rerun"]["origin"] == "ui_automation"


def test_non_offline_resume_never_reports_ui_success(demo_requirement: Path, capsys):
    _grant_all_gates(demo_requirement, capsys)
    capsys.readouterr()

    code = cli.main(["resume", str(demo_requirement), "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_BLOCKED
    assert payload["stages"]["ui_automation"]["status"] == "blocked"
    assert payload["stages"]["ui_automation"]["status"] != "passed"


def test_human_output_explains_what_partial_means(demo_requirement: Path, capsys):
    """exitCode=0 + run.status=partial 时，人读输出必须说清"哪部分做了、哪部分没做"。"""
    _grant_all_gates(demo_requirement, capsys)
    capsys.readouterr()

    cli.main(["resume", str(demo_requirement), "--offline"])
    out = capsys.readouterr().out

    assert "本地离线阶段" in out
    assert "真实 UI 执行" in out
    assert "COV 回写" in out
    assert "partial 不是失败" in out


def test_resume_twice_is_idempotent(demo_requirement: Path, capsys):
    _grant_all_gates(demo_requirement, capsys)
    capsys.readouterr()

    cli.main(["resume", str(demo_requirement), "--offline", "--json"])
    payload = _json_of(capsys)

    assert payload["executed"] == []
    assert "compile" in payload["reused"]
