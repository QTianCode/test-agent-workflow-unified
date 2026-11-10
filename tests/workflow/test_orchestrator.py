"""阶段模型与推进引擎。

重点守住返工里最重要的一条修正：**编排器只执行有确定性实现的阶段**，
`prd_analysis` / `testcase_generation` 只能被"观测"，不能被伪造执行。
"""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from app.workflow.compat import approval, cli, orchestrator, stages
from app.workflow.compat.manifest_store import ManifestStore


# ── 阶段模型 ──────────────────────────────────────────────────────────────────


def test_every_stage_has_a_known_kind():
    for stage in stages.STAGES:
        assert stage.kind in stages.KINDS, stage.name


def test_dependencies_reference_existing_stages_and_match_declarations():
    for stage in stages.STAGES:
        for parent in stage.depends_on:
            assert parent in stages.BY_NAME, f"{stage.name} 依赖了不存在的 {parent}"
    assert stages.DEPENDENCIES == {stage.name: stage.depends_on for stage in stages.STAGES}


def test_executable_stages_are_exactly_the_ones_with_deterministic_code():
    """这是本次返工的核心修正：可离线真执行的只有 source_check 与 compile。

    `2-testcase-gen/` 等工具目录 0 个 .py（纯 SKILL），`prd_analysis` 需要 PRD 输入与语义判断，
    因此它们**没有确定性实现**。若把它们当成可执行阶段，只能靠伪造或莫名其妙地卡住。
    """
    executable = {stage.name for stage in stages.STAGES if stage.kind == stages.KIND_EXECUTABLE}
    agent = {stage.name for stage in stages.STAGES if stage.kind == stages.KIND_AGENT}
    external = {stage.name for stage in stages.STAGES if stage.kind == stages.KIND_EXTERNAL}

    assert executable == {"source_check", "compile"}
    assert agent == {"prd_analysis", "testcase_generation", "code_review", "completeness_review"}
    assert external == {"ui_automation", "coverage"}


def test_registry_executors_cover_exactly_the_executable_stages():
    """注册表与执行器集合必须一一对应，否则要么有人漏实现，要么有人偷偷执行了不该执行的。"""
    assert set(orchestrator.EXECUTORS) == {
        stage.name for stage in stages.STAGES if stage.kind == stages.KIND_EXECUTABLE
    }


def test_agent_stages_explain_what_the_human_or_agent_must_do():
    """说"需要人工"却不给出路，等于把问题原样退回给用户。"""
    for stage in stages.STAGES:
        if stage.kind == stages.KIND_AGENT:
            assert stage.guidance.strip(), stage.name


def test_optional_stages_do_not_block_the_golden_path():
    for name in stages.OPTIONAL_STAGES:
        assert name not in stages.GOLDEN_PATH, name


def test_golden_path_is_a_valid_dependency_order():
    seen: set[str] = set()
    for name in stages.GOLDEN_PATH:
        stage = stages.BY_NAME[name]
        for parent in stage.depends_on:
            assert parent in seen, f"{name} 的依赖 {parent} 出现在它之后"
        seen.add(name)


def test_plan_for_compile_excludes_optional_branches():
    planned = [stage.name for stage in stages.plan_for("compile")]

    assert planned == ["source_check", "prd_analysis", "testcase_generation", "compile"]
    assert "code_review" not in planned


def test_upstream_closure_is_transitive():
    assert stages.upstream_closure("compile") == {
        "compile",
        "testcase_generation",
        "prd_analysis",
        "source_check",
    }


# ── status：只读 ──────────────────────────────────────────────────────────────


def test_legacy_manifest_reports_not_started(empty_requirement: Path):
    (empty_requirement / "manifest.yaml").write_text(
        "reqId: REQ-900153\ntitle: 旧格式\nassets:\n  requirement: [REQ-900153]\n", encoding="utf-8"
    )

    payload = orchestrator.status(empty_requirement)

    assert payload["run"]["status"] == orchestrator.RUN_NOT_STARTED
    assert payload["run"]["currentStage"] is None
    assert payload["stages"] == {}
    assert payload["nextAction"]["command"].startswith("workflow run")


def test_status_is_read_only(empty_requirement: Path):
    manifest = empty_requirement / "manifest.yaml"
    manifest.write_text("reqId: REQ-900153\n", encoding="utf-8")
    before = manifest.read_text(encoding="utf-8")

    orchestrator.status(empty_requirement)

    assert manifest.read_text(encoding="utf-8") == before


def test_status_reports_missing_manifest_without_creating_one(empty_requirement: Path):
    payload = orchestrator.status(empty_requirement)

    assert payload["run"]["status"] == orchestrator.RUN_NOT_STARTED
    assert not (empty_requirement / "manifest.yaml").exists(), "只读命令不得创建文件"


@pytest.mark.parametrize(
    "run_status,expected_prefix",
    [
        (orchestrator.RUN_NOT_STARTED, "workflow run"),
        (orchestrator.RUN_RUNNING, "workflow resume"),
        (orchestrator.RUN_AWAITING_REVIEW, "workflow approve"),
        (orchestrator.RUN_FAILED, "workflow resume"),
        (orchestrator.RUN_BLOCKED, "workflow doctor"),
        (orchestrator.RUN_COMPLETED, "workflow report"),
    ],
)
def test_next_action_is_always_a_command_plus_reason(run_status, expected_prefix):
    """统一为对象 {command, reason}：只给命令不说明为什么，用户不知道该不该执行。"""
    action = orchestrator.next_action(run_status=run_status, current_stage="compile", req_dir="REQ-X")

    assert action["command"].startswith(expected_prefix)
    assert action["reason"].strip()


# ── 推进引擎 ──────────────────────────────────────────────────────────────────


def _approve(req_dir: Path, stage: str) -> None:
    """批准一个阶段。

    每次都新建 store：`ManifestStore` 会缓存已读内容，复用旧实例看不到
    `orchestrator` 在别处写进去的状态（这会表现为莫名其妙的 KeyError）。
    """
    store = ManifestStore(req_dir)
    approval.approve(store, stage, output_hash=store.stage(stage)["outputHash"], reviewer="user")


def test_run_stops_at_the_first_approval_gate(demo_requirement: Path):
    payload = orchestrator.run(demo_requirement, offline=True)

    assert payload["exitCode"] == 4
    assert payload["run"]["status"] == orchestrator.RUN_AWAITING_REVIEW
    assert payload["run"]["currentStage"] == "prd_analysis"
    assert payload["approvalsNeeded"] == ["prd_analysis"]


def test_workflow_run_archives_workflow_and_stage_tool_runs(demo_requirement: Path):
    import yaml

    payload = orchestrator.run(demo_requirement, offline=True)

    manifest = yaml.safe_load((demo_requirement / "manifest.yaml").read_text(encoding="utf-8"))
    assert manifest["runs"]["workflows"]
    workflow_record = manifest["runs"]["workflows"][-1]
    assert workflow_record["workflowRunId"].startswith("WORKFLOWRUN-")
    assert (demo_requirement / workflow_record["report"]).is_file()

    tool_records = manifest["runs"]["tools"]
    assert tool_records
    assert {item["tool"] for item in tool_records} >= {"source_check", "prd_analysis"}
    assert all((demo_requirement / item["report"]).is_file() for item in tool_records)
    assert set(workflow_record["toolRunIds"]) == {item["toolRunId"] for item in tool_records}


def test_executable_stage_runs_and_agent_stage_is_only_observed(demo_requirement: Path):
    payload = orchestrator.run(demo_requirement, offline=True)

    assert "source_check" in payload["executed"]
    # prd_analysis 是 SKILL 驱动的：它是被"观测"通过的，不是被执行的
    assert payload["stages"]["prd_analysis"]["status"] == "passed"
    events = [item.get("event") for item in ManifestStore(demo_requirement).history()]
    assert "stage-observed" in events


def test_agent_stage_without_artifacts_is_blocked_not_faked(requirement_without_requirement_assets: Path):
    payload = orchestrator.run(requirement_without_requirement_assets, offline=True)

    assert payload["exitCode"] == 3
    assert payload["run"]["status"] == orchestrator.RUN_BLOCKED
    prd = payload["stages"]["prd_analysis"]
    assert prd["status"] == "blocked"
    assert prd["error"]["code"] == "AGENT_STAGE_REQUIRED"
    assert prd["guidance"].strip()


def test_missing_source_blocks_before_anything_else(empty_requirement: Path):
    payload = orchestrator.run(empty_requirement, offline=True)

    assert payload["exitCode"] == 3
    assert payload["stages"]["source_check"]["error"]["code"] == "SOURCE_MISSING"


def test_approved_stages_are_reused_on_resume(demo_requirement: Path):
    orchestrator.run(demo_requirement, offline=True)
    _approve(demo_requirement, "prd_analysis")

    payload = orchestrator.resume(demo_requirement, offline=True)

    assert "source_check" in payload["reused"]
    assert "prd_analysis" in payload["reused"]
    assert payload["run"]["currentStage"] == "testcase_generation"


def test_full_offline_path_compiles_and_skips_external_stages(demo_requirement: Path):
    orchestrator.run(demo_requirement, offline=True)
    _approve(demo_requirement, "prd_analysis")
    orchestrator.resume(demo_requirement, offline=True)
    _approve(demo_requirement, "testcase_generation")

    payload = orchestrator.resume(demo_requirement, offline=True)

    assert payload["exitCode"] == 0
    assert payload["run"]["status"] == orchestrator.RUN_PARTIAL
    assert "compile" in payload["executed"]
    assert set(payload["skipped"]) == {"ui_automation", "coverage"}
    for name in ("ui_automation", "coverage"):
        assert payload["stages"][name]["status"] == "skipped"
        assert payload["stages"][name]["status"] != "passed", "外部阶段绝不能被标成通过"
    assert (demo_requirement / "automation" / "case-tc-9001.yaml").is_file()


def test_repeated_resume_is_idempotent(demo_requirement: Path):
    orchestrator.run(demo_requirement, offline=True)
    _approve(demo_requirement, "prd_analysis")
    orchestrator.resume(demo_requirement, offline=True)
    _approve(demo_requirement, "testcase_generation")
    orchestrator.resume(demo_requirement, offline=True)

    payload = orchestrator.resume(demo_requirement, offline=True)

    assert payload["executed"] == [], "没有任何输入变化时不应重复执行"
    assert set(payload["reused"]) >= {"source_check", "prd_analysis", "testcase_generation", "compile"}


def test_reused_stage_does_not_increment_attempts(demo_requirement: Path):
    """重复 resume：executed 为空、attempts 不变、reuseCount 增加。

    这是计数语义的验收点——曾经单次执行被记成 2 次、复用又被记成执行，
    于是 attempts 既数不清执行次数，也数不清复用收益。
    """
    orchestrator.run(demo_requirement, offline=True)
    _approve(demo_requirement, "prd_analysis")
    orchestrator.resume(demo_requirement, offline=True)
    _approve(demo_requirement, "testcase_generation")
    first = orchestrator.resume(demo_requirement, offline=True)
    second = orchestrator.resume(demo_requirement, offline=True)

    assert second["executed"] == []

    for name in ("source_check", "prd_analysis", "testcase_generation", "compile"):
        assert second["stages"][name]["attempts"] == first["stages"][name]["attempts"], name
        # compile 是在 first 那一轮才首次执行的，所以 first 里还没有 reuseCount
        before = first["stages"][name].get("reuseCount", 0)
        assert second["stages"][name].get("reuseCount", 0) == before + 1, name

    # 真实执行过的阶段只应记 1 次（RUNNING 标记不能也算一次）
    for name in ("source_check", "prd_analysis", "testcase_generation", "compile"):
        assert first["stages"][name]["attempts"] == 1, name

    # 跳过的外部阶段什么都没做，不应有任何尝试记录
    assert "attempts" not in second["stages"]["ui_automation"]


def test_reused_and_executed_tool_runs_are_distinguishable(demo_requirement: Path, capsys):
    cli.main(["run", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()
    cli.main(["resume", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()

    manifest = yaml.safe_load((demo_requirement / "manifest.yaml").read_text(encoding="utf-8"))
    records = manifest["runs"]["tools"]
    assert any(item.get("status") == "passed" for item in records)
    execution_modes = []
    for item in records:
        state = yaml.safe_load((demo_requirement / item["execution"]).read_text(encoding="utf-8"))
        execution_modes.append(state.get("executionMode"))
    assert "executed" in execution_modes
    assert "reused" in execution_modes


def test_run_id_lifecycle_is_fixed(demo_requirement: Path):
    """runId 表示**同一条需求工作流的生命周期**，规则固定不模糊：

    - 显式 `run` → 开启新一轮，新 runId；
    - `resume` / `rerun` → 沿用当前 runId（是同一次工作流的延续）。

    这样 `runId` / `attempts` / `history` 三者各表达一件事，不会互相顶替。
    """
    first = orchestrator.run(demo_requirement, offline=True, auto_approve=True)
    run_id = first["run"]["runId"]
    assert run_id

    resumed = orchestrator.resume(demo_requirement, offline=True, auto_approve=True)
    assert resumed["run"]["runId"] == run_id, "resume 是延续，不是新一轮"

    rerun = orchestrator.rerun(demo_requirement, stage="compile", offline=True, auto_approve=True)
    assert rerun["run"]["runId"] == run_id, "rerun 是延续，不是新一轮"

    again = orchestrator.run(demo_requirement, offline=True, auto_approve=True)
    assert again["run"]["runId"] != run_id, "显式重新 run 应开启新一轮"


def test_rerun_failed_ignores_offline_skipped_stages(demo_requirement: Path):
    """offline 的 skipped 是"有意跳过"，不是失败——不能被 --failed 当成要重跑的对象。"""
    from app.workflow.compat.errors import WorkflowError

    orchestrator.run(demo_requirement, offline=True, auto_approve=True)
    assert orchestrator.status(demo_requirement)["stages"]["ui_automation"]["status"] == "skipped"

    with pytest.raises(WorkflowError) as excinfo:
        orchestrator.rerun(demo_requirement, failed=True)

    assert "没有失败" in excinfo.value.message


def test_rerun_failed_finds_a_blocked_external_stage(demo_requirement: Path):
    """真实配置缺失导致 blocked 时，--failed 必须能定位到它并重跑。"""
    orchestrator.run(demo_requirement, offline=True, auto_approve=True)
    blocked = orchestrator.resume(demo_requirement, offline=False, auto_approve=True)
    assert blocked["stages"]["ui_automation"]["status"] == "blocked"

    payload = orchestrator.rerun(demo_requirement, failed=True, offline=True, auto_approve=True)

    assert payload["rerun"]["origin"] == "ui_automation"
    assert set(payload["rerun"]["targets"]) == {"ui_automation", "coverage"}
    assert set(payload["skipped"]) == {"ui_automation", "coverage"}


def test_status_reports_no_pending_reapproval_for_unchanged_artifacts(demo_requirement: Path):
    """已批准且产物未变时，needsReapproval 必须是空的。

    曾经的缺陷：status() 调用 needs_reapproval() 时没传当前产物指纹，
    于是每条记录都被判成 unverified，"已批准"被误报成"待重新审核"。
    """
    orchestrator.run(demo_requirement, offline=True)
    _approve(demo_requirement, "prd_analysis")
    orchestrator.resume(demo_requirement, offline=True)
    _approve(demo_requirement, "testcase_generation")
    orchestrator.resume(demo_requirement, offline=True)

    payload = orchestrator.status(demo_requirement)

    assert payload["needsReapproval"] == {}


def test_status_still_flags_a_gate_that_has_not_been_reviewed(demo_requirement: Path):
    """反过来：真正还没审核的门禁阶段必须被列出来，不能一律清空。"""
    orchestrator.run(demo_requirement, offline=True)

    payload = orchestrator.status(demo_requirement)

    assert payload["needsReapproval"] == {"prd_analysis": "missing"}


def test_edit_upstream_input_invalidates_downstream_only(demo_requirement: Path):
    """改用例不该让需求分析重跑——否则"局部重跑"只是口号。"""
    orchestrator.run(demo_requirement, offline=True)
    _approve(demo_requirement, "prd_analysis")
    orchestrator.resume(demo_requirement, offline=True)
    _approve(demo_requirement, "testcase_generation")
    orchestrator.resume(demo_requirement, offline=True)

    tc = next((demo_requirement / "testcases").glob("*.yaml"))
    tc.write_text(tc.read_text(encoding="utf-8") + "\n# 改动用例\n", encoding="utf-8")

    payload = orchestrator.resume(demo_requirement, offline=True)

    assert "prd_analysis" in payload["reused"]
    assert "testcase_generation" in payload["executed"] or "compile" in payload["executed"]
    assert "prd_analysis" not in payload["executed"]


def test_non_offline_never_fakes_ui_success(demo_requirement: Path):
    """ui-auto-agent 能力可用与否，都不允许把 UI 执行写成 passed。"""
    orchestrator.run(demo_requirement, offline=True)
    _approve(demo_requirement, "prd_analysis")
    orchestrator.resume(demo_requirement, offline=True)
    _approve(demo_requirement, "testcase_generation")

    payload = orchestrator.resume(demo_requirement, offline=False)

    assert payload["exitCode"] == 3
    assert payload["run"]["status"] == orchestrator.RUN_BLOCKED
    stage = payload["stages"]["ui_automation"]
    assert stage["status"] == "blocked"
    # 关键不变量是「绝不伪造 UI 成功」：可以阻断、可以失败，但**不能是 passed**。
    # 具体错误码会随能力接入程度变化（未配置 → 未接入 → 现在：缺输入/真实执行结果），
    # 所以这里不锁死单一码，只要求落在"非成功"的合法集合里。
    assert stage["status"] != "passed"
    assert stage["error"]["code"] in {
        "UI_AUTO_AGENT_NOT_CONFIGURED",
        "UI_EXECUTION_NOT_AVAILABLE",
        "UI_VISUAL_CONFIRMATION_REQUIRED",
        "UI_RUN_FAILED",
        "INVALID_ARGUMENT",
    }


def test_auto_approve_records_that_it_was_automatic(demo_requirement: Path):
    payload = orchestrator.run(demo_requirement, offline=True, auto_approve=True)

    assert payload["exitCode"] in (0, 3)
    records = ManifestStore(demo_requirement).approvals()
    assert records, "自动批准也要留痕"
    assert all(record["source"] == approval.SOURCE_AUTO for record in records)


# ── 局部重跑 ──────────────────────────────────────────────────────────────────


def test_rerun_stage_limits_scope_to_that_stage_and_downstream(demo_requirement: Path):
    orchestrator.run(demo_requirement, offline=True, auto_approve=True)

    payload = orchestrator.rerun(demo_requirement, stage="compile", offline=True)

    assert payload["rerun"]["origin"] == "compile"
    assert payload["rerun"]["targets"] == ["compile", "ui_automation", "coverage"]
    assert payload["executed"] == ["compile"]


def test_rerun_resolves_asset_prefix_to_owning_stage(demo_requirement: Path):
    orchestrator.run(demo_requirement, offline=True, auto_approve=True)

    payload = orchestrator.rerun(demo_requirement, asset="TC-9001", offline=True)

    assert payload["rerun"]["origin"] == "testcase_generation"
    assert "compile" in payload["rerun"]["targets"]


def test_rerun_requires_exactly_one_scope(demo_requirement: Path):
    from app.workflow.compat.errors import WorkflowError

    with pytest.raises(WorkflowError) as excinfo:
        orchestrator.rerun(demo_requirement, stage="compile", failed=True)
    assert excinfo.value.code == "INVALID_ARGUMENT"

    with pytest.raises(WorkflowError):
        orchestrator.rerun(demo_requirement)


def test_rerun_failed_reports_clearly_when_nothing_failed(demo_requirement: Path):
    from app.workflow.compat.errors import WorkflowError

    orchestrator.run(demo_requirement, offline=True, auto_approve=True)

    with pytest.raises(WorkflowError) as excinfo:
        orchestrator.rerun(demo_requirement, failed=True)

    assert excinfo.value.code == "INVALID_ARGUMENT"
    assert "没有失败" in excinfo.value.message
