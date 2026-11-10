"""离线集成验收：doctor → demo → compile → status → run → approve/reject → resume → rerun。

这条链路被刻意设计成**不依赖任何外部环境**：不联网、不需要 CDP、不需要 API Key、
不需要 MCP，也不依赖 `requirements/` 下那些本地生成、不入库的真实需求资产。
它回答的是"项目装好没有、状态机转不转得动"，而不是"真实站点测得怎么样"。
"""

from __future__ import annotations

import json
import socket
from pathlib import Path

import pytest

from app.workflow.compat import cli, demo, doctor
from app.workflow.compat.errors import (
    EXIT_AWAITING_REVIEW,
    EXIT_BLOCKED,
    EXIT_OK,
    EXIT_USAGE,
)

OFFLINE_CHAIN: tuple[list[str], ...] = (
    ["run", "{req}", "--offline", "--json"],
    ["approve", "{req}", "--stage", "prd_analysis", "--json"],
    ["resume", "{req}", "--offline", "--json"],
    ["approve", "{req}", "--stage", "testcase_generation", "--json"],
    ["resume", "{req}", "--offline", "--json"],
)


def _run_step(argv: list[str], req: Path, capsys) -> tuple[int, dict]:
    code = cli.main([part.format(req=str(req)) for part in argv])
    return code, json.loads(capsys.readouterr().out)


def _drain(req: Path, capsys) -> dict:
    payload: dict = {}
    for argv in OFFLINE_CHAIN:
        _code, payload = _run_step(argv, req, capsys)
    return payload


# ── 完整离线闭环 ──────────────────────────────────────────────────────────────


def test_offline_chain_end_to_end(tmp_path: Path, capsys):
    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")

    # 1) run 停在需求审核门禁
    code, payload = _run_step(OFFLINE_CHAIN[0], req, capsys)
    assert code == EXIT_AWAITING_REVIEW
    assert payload["run"]["currentStage"] == "prd_analysis"

    # 2) 批准 → 继续到用例审核门禁
    code, payload = _run_step(OFFLINE_CHAIN[1], req, capsys)
    assert code == EXIT_OK
    code, payload = _run_step(OFFLINE_CHAIN[2], req, capsys)
    assert code == EXIT_AWAITING_REVIEW
    assert payload["run"]["currentStage"] == "testcase_generation"
    assert "prd_analysis" in payload["reused"], "已批准且输入未变的阶段必须被复用"

    # 3) 再批准 → compile 执行，外部阶段明确跳过
    code, payload = _run_step(OFFLINE_CHAIN[3], req, capsys)
    assert code == EXIT_OK
    code, payload = _run_step(OFFLINE_CHAIN[4], req, capsys)
    assert code == EXIT_OK
    assert payload["run"]["status"] == "partial"
    assert "compile" in payload["executed"]
    assert set(payload["skipped"]) == {"ui_automation", "coverage"}
    assert (req / "automation" / "case-tc-9001.yaml").is_file()
    assert (req / "automation" / "compile-report.yaml").is_file()

    # 4) 幂等：再 resume 不应重复执行任何阶段
    code, payload = _run_step(OFFLINE_CHAIN[4], req, capsys)
    assert code == EXIT_OK
    assert payload["executed"] == []

    # 5) 状态可查询
    code, payload = _run_step(["status", "{req}", "--json"], req, capsys)
    assert code == EXIT_OK
    assert payload["run"]["status"] == "partial"
    assert payload["stages"]["compile"]["status"] == "passed"


def test_offline_chain_makes_no_network_calls(tmp_path: Path, capsys, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("离线闭环不得发起网络请求")

    monkeypatch.setattr(socket, "socket", _boom)
    monkeypatch.setattr(socket, "create_connection", _boom)

    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")

    payload = _drain(req, capsys)

    assert payload["run"]["status"] == "partial"


def test_offline_chain_writes_only_inside_the_target_requirement(tmp_path: Path, capsys, monkeypatch):
    """不得写进仓库的 requirements/ —— 真实资产一个字节都不能动。"""
    original = Path.write_text
    written: list[Path] = []

    def spy(self, *args, **kwargs):
        written.append(Path(self))
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", spy)

    req = (tmp_path / "REQ-DEMO").resolve()
    demo.materialize_demo(req, mode="offline")
    written.clear()  # Demo 生成阶段本来就会写；只关心编排阶段

    _drain(req, capsys)

    outside = [str(path) for path in written if not path.resolve().is_relative_to(req)]
    assert not outside, f"编排过程写到了需求目录之外：{outside}"


def test_every_step_emits_parseable_json(tmp_path: Path, capsys):
    """stdout 必须始终可被机器消费：`| ConvertFrom-Json` 不能踩到杂质。"""
    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")

    for argv in OFFLINE_CHAIN + (["status", "{req}", "--json"], ["compile", "{req}", "--json"]):
        code = cli.main([part.format(req=str(req)) for part in argv])
        captured = capsys.readouterr()
        payload = json.loads(captured.out)
        assert isinstance(payload, dict)
        assert captured.err == ""
        assert code in (EXIT_OK, EXIT_AWAITING_REVIEW, EXIT_BLOCKED, EXIT_USAGE)


def test_chain_is_reproducible_across_runs(tmp_path: Path, capsys):
    """同样的输入跑两遍，产物必须逐字节一致——否则"可重复运行"无从谈起。"""
    outputs = []
    for name in ("first", "second"):
        req = tmp_path / name / "REQ-DEMO"
        demo.materialize_demo(req, mode="offline")
        _drain(req, capsys)
        outputs.append(
            {
                relative: (req / relative).read_text(encoding="utf-8")
                for relative in (
                    "automation/case-tc-9001.yaml",
                    "automation/compile-report.yaml",
                    "DELIVERY.md",
                )
            }
        )

    assert outputs[0] == outputs[1]


# ── 改动 → 失效 → 局部重跑 ────────────────────────────────────────────────────


def test_editing_a_testcase_requires_reapproval_but_keeps_upstream(tmp_path: Path, capsys):
    """手改用例 = 用例阶段的**产物**变了。

    - 旧批准随即失效（审批绑定的是产物指纹），必须重新确认 → 退出码 4；
    - 上游 `prd_analysis` 不受影响，继续复用 → 不会"改一处、全盘重跑"；
    - 该阶段是**观测**而非执行，所以编排器不会把人的改动覆盖掉。
    """
    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")
    _drain(req, capsys)

    tc = next((req / "testcases").glob("*.yaml"))
    edited = tc.read_text(encoding="utf-8") + "\n# 人工改动\n"
    tc.write_text(edited, encoding="utf-8")

    code, payload = _run_step(["resume", "{req}", "--offline", "--json"], req, capsys)

    assert code == EXIT_AWAITING_REVIEW
    assert payload["run"]["currentStage"] == "testcase_generation"
    assert "prd_analysis" in payload["reused"]
    assert "prd_analysis" not in payload["executed"]
    assert tc.read_text(encoding="utf-8") == edited, "观测型阶段不得覆盖人的改动"


def test_changing_requirement_invalidates_the_analysis_stage(tmp_path: Path, capsys):
    """反向验证：上游真的变了，就应该失效——不能为了"少重跑"而该跑不跑。"""
    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")
    _drain(req, capsys)

    requirement = next((req / "requirement").glob("REQ-900-*.yaml"))
    requirement.write_text(
        requirement.read_text(encoding="utf-8") + "\nanalysis:\n  - 人工补充说明\n", encoding="utf-8"
    )

    code, payload = _run_step(["resume", "{req}", "--offline", "--json"], req, capsys)

    assert code == EXIT_AWAITING_REVIEW
    assert payload["run"]["currentStage"] == "prd_analysis"
    assert "prd_analysis" in payload["executed"]
    assert "source_check" in payload["reused"]


def test_rerun_failed_after_a_blocked_external_stage(tmp_path: Path, capsys):
    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")
    _drain(req, capsys)

    # 非离线跑一次：ui_automation 被阻断（不伪造成功）
    code, payload = _run_step(["resume", "{req}", "--json"], req, capsys)
    assert code == EXIT_BLOCKED
    assert payload["stages"]["ui_automation"]["status"] == "blocked"

    code, payload = _run_step(["rerun", "{req}", "--failed", "--offline", "--json"], req, capsys)

    assert code == EXIT_OK
    assert payload["rerun"]["origin"] == "ui_automation"
    assert set(payload["skipped"]) == {"ui_automation", "coverage"}


def test_reject_then_status_points_at_resume(tmp_path: Path, capsys):
    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")
    _run_step(OFFLINE_CHAIN[0], req, capsys)

    code, _payload = _run_step(
        ["reject", "{req}", "--stage", "prd_analysis", "--reason", "缺边界场景", "--json"], req, capsys
    )
    assert code == EXIT_OK

    _code, status = _run_step(["status", "{req}", "--json"], req, capsys)

    assert status["run"]["status"] == "failed"
    assert status["nextAction"]["command"].startswith("workflow resume")
    assert status["needsReapproval"]["prd_analysis"] == "rejected"


# ── doctor 与环境无关性 ───────────────────────────────────────────────────────


def test_offline_capability_needs_no_configuration(tmp_path: Path):
    """什么都不配（没有 config.yaml、没有 CDP、没有 MCP），离线模式也必须可用。

    这是"新用户第一次上手"的核心承诺：装好依赖就能拿到可证伪的成功信号。
    """
    report = doctor.evaluate(doctor.default_env(repo_root=tmp_path))

    assert report["ok"] is True
    assert "offline" in report["availableModes"]
    assert "ui_automation" in report["unavailableCapabilities"]


def test_doctor_command_is_json_parseable(capsys):
    cli.main(["doctor", "--json"])
    payload = json.loads(capsys.readouterr().out)

    assert payload["command"] == "doctor"
    assert "checks" in payload


@pytest.mark.parametrize("command", ["status", "run", "resume", "rerun", "approve", "reject"])
def test_workflow_commands_are_no_longer_placeholders(command, capsys):
    """返工计划点名的六个命令都必须有真实实现，而不是 NOT_IMPLEMENTED 占位。"""
    from app.workflow.compat import commands

    handler = commands.HANDLERS[command]
    assert handler.__name__ != "handler", f"{command} 仍是占位实现"
