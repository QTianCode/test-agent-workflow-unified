"""manifest 读写：旧文件兼容、写新不丢旧、原子写入。"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
import yaml

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT))

from app.workflow.compat.errors import WorkflowError  # noqa: E402
from app.workflow.compat.manifest_store import (  # noqa: E402
    OUTCOME_REUSED,
    OUTCOME_WORKED,
    STAGE_FAILED,
    STAGE_PASSED,
    STAGE_RUNNING,
    STAGE_SKIPPED,
    STAGE_STATUSES,
    ManifestStore,
    atomic_write_text,
    now_iso,
)

OLD_MANIFEST = {
    "reqId": "REQ-023-user-lock-order-gpt5-6",
    "title": "用户锁单入口、取消约束与履约赔偿",
    "createdAt": "2026-09-04T11:14:24+08:00",
    "tools": ["1-prd-analysis"],
    "modules": ["m1-requirement-analysis"],
    "assets": {
        "requirement": ["REQ-023", "UI-02301"],
        "testcases": ["TC-02301"],
    },
    "fidelity": {"pipeline": ["fetch", "generate"]},
    # 编排器不认识的字段：必须原样保留
    "customNotebook": {"owner": "someone", "note": "手写的，别删"},
}


def write_manifest(req_dir: Path, payload) -> Path:
    req_dir.mkdir(parents=True, exist_ok=True)
    path = req_dir / "manifest.yaml"
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return path


# ── 向后兼容 ──────────────────────────────────────────────────────────────────


def test_missing_manifest_is_not_an_error(tmp_path):
    store = ManifestStore(tmp_path / "REQ-900")

    assert store.exists() is False
    assert store.load() == {}
    assert store.run() == {}
    assert store.stages() == {}
    assert store.approvals() == []


def test_old_manifest_without_state_fields_is_readable(tmp_path):
    req_dir = tmp_path / "REQ-023"
    write_manifest(req_dir, OLD_MANIFEST)

    store = ManifestStore(req_dir)

    assert store.exists() is True
    assert store.load()["reqId"] == OLD_MANIFEST["reqId"]
    # 缺状态字段时返回空结构，而不是 KeyError
    assert store.run() == {}
    assert store.stages() == {}
    assert store.stage("prd_analysis") == {}
    assert store.failures() == []
    assert store.history() == []


@pytest.mark.parametrize(
    "payload,expected_fragment",
    [
        ("just a string", "根节点不是对象"),
        ("- a\n- b\n", "根节点不是对象"),
    ],
)
def test_non_mapping_root_is_rejected(tmp_path, payload, expected_fragment):
    req_dir = tmp_path / "REQ-900"
    req_dir.mkdir()
    (req_dir / "manifest.yaml").write_text(payload, encoding="utf-8")

    with pytest.raises(WorkflowError) as excinfo:
        ManifestStore(req_dir).load()

    assert excinfo.value.code == "MANIFEST_INVALID"
    assert expected_fragment in excinfo.value.message


def test_broken_yaml_is_reported_as_manifest_invalid(tmp_path):
    req_dir = tmp_path / "REQ-900"
    req_dir.mkdir()
    (req_dir / "manifest.yaml").write_text("a: [1, 2\n", encoding="utf-8")

    with pytest.raises(WorkflowError) as excinfo:
        ManifestStore(req_dir).load()

    assert excinfo.value.code == "MANIFEST_INVALID"


# ── 写新不丢旧 ────────────────────────────────────────────────────────────────


def test_writing_state_never_drops_existing_or_unknown_fields(tmp_path):
    """编排器没有资格删掉它不理解的东西。"""
    req_dir = tmp_path / "REQ-023"
    write_manifest(req_dir, OLD_MANIFEST)

    store = ManifestStore(req_dir)
    store.set_stage("prd_analysis", status=STAGE_PASSED, inputHash="sha256:aaa", outputHash="sha256:bbb")
    store.mark_run(runId="RUN-20260911-001", status=STAGE_RUNNING, currentStage="prd_analysis")
    store.append_history({"event": "stage-passed", "stage": "prd_analysis"})
    store.record_failure(stage="compile", code="CASE_COMPILE_FAILED", message="x")
    store.save()

    reloaded = ManifestStore(req_dir).load()

    for key in ("reqId", "title", "createdAt", "tools", "modules", "assets", "fidelity", "customNotebook"):
        assert key in reloaded, f"写状态时丢了 {key}"
    assert reloaded["assets"] == OLD_MANIFEST["assets"]
    assert reloaded["customNotebook"] == OLD_MANIFEST["customNotebook"]

    assert reloaded["stages"]["prd_analysis"]["status"] == STAGE_PASSED
    assert reloaded["run"]["runId"] == "RUN-20260911-001"
    assert reloaded["history"][-1]["event"] == "stage-passed"
    assert reloaded["failures"][-1]["code"] == "CASE_COMPILE_FAILED"


def test_one_execution_counts_exactly_one_attempt(tmp_path):
    """一次真实执行只能算一次。

    曾经的缺陷：`set_stage` 按状态自动 +1，于是 RUNNING 一次、PASSED 一次，
    单次执行被记成 2 次。
    """
    store = ManifestStore(tmp_path / "REQ-900")

    running = store.set_stage("compile", status=STAGE_RUNNING)
    assert "attempts" not in running, "running 只是过程标记，不是一次执行"

    passed = store.set_stage("compile", status=STAGE_PASSED, outcome=OUTCOME_WORKED, outputHash="sha256:z")
    assert passed["attempts"] == 1
    assert passed["startedAt"] and passed["finishedAt"] and passed["lastAttemptAt"]
    assert passed["outputHash"] == "sha256:z"


def test_reuse_does_not_touch_the_execution_count(tmp_path):
    """复用次数与执行次数必须分开——混在一起会同时污染成本基线与审计记录。"""
    store = ManifestStore(tmp_path / "REQ-900")
    store.set_stage("compile", status=STAGE_PASSED, outcome=OUTCOME_WORKED)

    first = store.set_stage("compile", status=STAGE_PASSED, outcome=OUTCOME_REUSED)
    second = store.set_stage("compile", status=STAGE_PASSED, outcome=OUTCOME_REUSED)

    assert first["attempts"] == second["attempts"] == 1
    assert second["reuseCount"] == 2
    assert second["lastReusedAt"]


def test_neutral_updates_count_nothing(tmp_path):
    """status 查询、跳过、批准这类"只是改状态"的写入不能让计数漂移。"""
    store = ManifestStore(tmp_path / "REQ-900")
    store.set_stage("compile", status=STAGE_PASSED, outcome=OUTCOME_WORKED)
    store.set_stage("ui_automation", status=STAGE_SKIPPED)

    state = store.set_stage("compile", status=STAGE_PASSED, approvedBy="user")

    assert state["attempts"] == 1
    assert "reuseCount" not in state
    assert "attempts" not in store.stage("ui_automation"), "跳过什么都没做，不该记尝试"


def test_illegal_outcome_is_rejected(tmp_path):
    with pytest.raises(WorkflowError) as excinfo:
        ManifestStore(tmp_path / "REQ-900").set_stage("compile", outcome="maybe")

    assert excinfo.value.code == "MANIFEST_INVALID"
    assert "maybe" in excinfo.value.message


def test_illegal_stage_status_is_rejected_with_the_allowed_list(tmp_path):
    store = ManifestStore(tmp_path / "REQ-900")

    with pytest.raises(WorkflowError) as excinfo:
        store.set_stage("compile", status="done")

    assert excinfo.value.code == "MANIFEST_INVALID"
    assert "done" in excinfo.value.message
    assert set(excinfo.value.details["allowed"]) == set(STAGE_STATUSES)


def test_every_documented_status_is_accepted(tmp_path):
    """计划里的 9 个状态必须都被接受，否则状态模型和实现会悄悄分叉。"""
    store = ManifestStore(tmp_path / "REQ-900")

    for status in STAGE_STATUSES:
        assert store.set_stage("s", status=status)["status"] == status


# ── 原子写入 ──────────────────────────────────────────────────────────────────


def test_save_leaves_no_temp_file_behind(tmp_path):
    req_dir = tmp_path / "REQ-900"
    store = ManifestStore(req_dir)
    store.set_stage("compile", status=STAGE_PASSED)

    store.save()

    assert (req_dir / "manifest.yaml").is_file()
    assert not (req_dir / ".manifest.yaml.tmp").exists()


def test_save_output_is_valid_yaml_and_round_trips(tmp_path):
    req_dir = tmp_path / "REQ-900"
    store = ManifestStore(req_dir)
    store.set_stage("compile", status=STAGE_PASSED)
    store.save()

    payload = yaml.safe_load((req_dir / "manifest.yaml").read_text(encoding="utf-8"))

    assert payload["stages"]["compile"]["status"] == "passed"


def test_unsaved_in_memory_changes_do_not_touch_the_file(tmp_path):
    """所有变更只在 save() 时落盘——中间态绝不写出去。"""
    req_dir = tmp_path / "REQ-900"
    write_manifest(req_dir, OLD_MANIFEST)
    before = (req_dir / "manifest.yaml").read_text(encoding="utf-8")

    store = ManifestStore(req_dir)
    store.set_stage("compile", status=STAGE_FAILED)

    assert (req_dir / "manifest.yaml").read_text(encoding="utf-8") == before


def test_unserializable_structure_is_refused_without_corrupting_the_file(tmp_path):
    """先序列化再落盘：写不出去的结构绝不能把文件改成半份。

    用 ``Path`` 而不是 set 作为"坏数据"：把路径对象误存进状态是这类 bug 里最常见的一种
    （PyYAML 的 safe_dump 反而支持 set，用它测不出问题）。
    """
    req_dir = tmp_path / "REQ-900"
    write_manifest(req_dir, OLD_MANIFEST)
    before = (req_dir / "manifest.yaml").read_text(encoding="utf-8")

    store = ManifestStore(req_dir)
    store.set_stage("compile", status=STAGE_PASSED, producedAt=Path("requirements/REQ-900"))

    with pytest.raises(WorkflowError) as excinfo:
        store.save()

    assert excinfo.value.code == "MANIFEST_INVALID"
    assert "不可序列化" in excinfo.value.message
    assert (req_dir / "manifest.yaml").read_text(encoding="utf-8") == before


def test_atomic_write_replaces_and_keeps_parent_creation(tmp_path):
    target = tmp_path / "deep" / "nested" / "manifest.yaml"

    atomic_write_text(target, "a: 1\n")

    assert yaml.safe_load(target.read_text(encoding="utf-8")) == {"a": 1}


def test_now_iso_is_second_precision_with_offset():
    value = now_iso()

    assert value.endswith("+08:00")
    assert "T" in value
