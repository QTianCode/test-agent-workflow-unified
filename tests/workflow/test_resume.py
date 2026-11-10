"""输入指纹、断点复用判定与审核失效。

覆盖计划 Task 5 的验收点：旧 manifest 兼容、中断后能恢复、改一个源文件不会让所有阶段
无条件失效、审核绑定到正确的版本。
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
import yaml

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT))

from app.workflow.compat import approval, fingerprints  # noqa: E402
from app.workflow.compat.errors import WorkflowError  # noqa: E402
from app.workflow.compat.manifest_store import (  # noqa: E402
    RERUN,
    REUSABLE,
    STAGE_AWAITING_REVIEW,
    STAGE_FAILED,
    STAGE_PASSED,
    STALE,
    ManifestStore,
    affected_stages,
    evaluate_reuse,
    reusable_stages,
)

# 与计划 Task 6 的阶段依赖图一致（阶段 → 上游）
DEPENDENCIES = {
    "source_check": (),
    "prd_analysis": ("source_check",),
    "testcase_generation": ("prd_analysis",),
    "compile": ("testcase_generation",),
    "ui_automation": ("compile",),
    "coverage": ("ui_automation",),
    "code_review": ("testcase_generation",),
    "completeness_review": ("testcase_generation",),
}


# ── 指纹稳定性 ────────────────────────────────────────────────────────────────


def test_same_input_yields_the_same_fingerprint():
    assert fingerprints.sha256_text("abc") == fingerprints.sha256_text("abc")
    assert fingerprints.sha256_text("abc") != fingerprints.sha256_text("abd")


def test_file_digest_of_missing_file_is_none_not_an_error(tmp_path):
    assert fingerprints.file_sha256(tmp_path / "nope.txt") is None


def test_tree_digest_is_order_independent_and_content_sensitive(tmp_path):
    (tmp_path / "b.yaml").write_text("b\n", encoding="utf-8")
    (tmp_path / "a.yaml").write_text("a\n", encoding="utf-8")
    first = fingerprints.tree_sha256(tmp_path, includes=("*.yaml",))

    # 新增文件顺序不同不影响结果
    (tmp_path / "a.yaml").write_text("a\n", encoding="utf-8")
    assert fingerprints.tree_sha256(tmp_path, includes=("*.yaml",)) == first

    (tmp_path / "a.yaml").write_text("changed\n", encoding="utf-8")
    assert fingerprints.tree_sha256(tmp_path, includes=("*.yaml",)) != first


def test_tree_digest_honours_excludes(tmp_path):
    (tmp_path / "keep.yaml").write_text("k\n", encoding="utf-8")
    (tmp_path / "skip.yaml").write_text("s\n", encoding="utf-8")

    without_skip = fingerprints.tree_sha256(tmp_path, includes=("*.yaml",), excludes=("skip.yaml",))
    (tmp_path / "skip.yaml").write_text("changed\n", encoding="utf-8")

    assert fingerprints.tree_sha256(tmp_path, includes=("*.yaml",), excludes=("skip.yaml",)) == without_skip


def test_combine_is_length_prefixed_to_avoid_collisions():
    assert fingerprints.combine("ab", "c") != fingerprints.combine("a", "bc")


def test_input_fingerprint_exposes_parts_for_explainability():
    first = fingerprints.input_fingerprint({"b": "2", "a": "1"})
    second = fingerprints.input_fingerprint({"a": "1", "b": "2"})

    assert first["hash"] == second["hash"], "键顺序不应影响结果"
    assert list(first["parts"]) == ["a", "b"]
    assert first["parts"]["a"] == "1"


def test_input_fingerprint_marks_absent_parts():
    """缺失来源必须显式表达，否则"没算这一项"会被当成"这一项没变"。"""
    result = fingerprints.input_fingerprint({"source": None})

    assert result["parts"]["source"] == "absent"


# ── 密钥绝不进指纹 ────────────────────────────────────────────────────────────


def test_safe_subset_drops_secret_like_keys_recursively():
    subset = fingerprints.safe_subset(
        {
            "requirementsRoot": "requirements",
            "vision": {"model": "qwen3-vl-flash", "apiKey": "sk-abc", "apiKeyEnv": "DASHSCOPE_API_KEY"},
            "uiAutoAgent": {"mode": "mcp", "mcp": {"args": ["x"], "env": {"URL_ALLOWLIST": "a"}}},
            "tokens": ["t"],
        }
    )

    assert subset["requirementsRoot"] == "requirements"
    assert subset["vision"] == {"model": "qwen3-vl-flash"}
    assert "apiKeyEnv" not in subset["vision"]
    assert "tokens" not in subset


def test_config_fingerprint_ignores_secret_values():
    """改了 API Key 不该让所有阶段失效；改了真实配置才该变。"""
    base = {"vision": {"model": "m", "apiKey": "sk-one"}, "requirementsRoot": "requirements"}
    rotated = {"vision": {"model": "m", "apiKey": "sk-two-different"}, "requirementsRoot": "requirements"}
    changed = {"vision": {"model": "other", "apiKey": "sk-one"}, "requirementsRoot": "requirements"}

    assert fingerprints.config_fingerprint(base) == fingerprints.config_fingerprint(rotated)
    assert fingerprints.config_fingerprint(base) != fingerprints.config_fingerprint(changed)


def test_redact_masks_assignments_and_tokens():
    text = "vision:\n  apiKey: sk-abcdefghijklmnop\n  password: hunter2\nnote: ghp-abcdefghijklmnop1234"

    masked = fingerprints.redact(text)

    assert "hunter2" not in masked
    assert "sk-abcdefghijklmnop" not in masked
    assert "ghp-abcdefghijklmnop1234" not in masked
    assert fingerprints.MASK in masked


def test_redact_keeps_harmless_text_intact():
    assert fingerprints.redact("requirementsRoot: requirements") == "requirementsRoot: requirements"


# ── 复用判定 ──────────────────────────────────────────────────────────────────


def _passed(input_hash="sha256:in", output_hash="sha256:out"):
    return {"status": STAGE_PASSED, "inputHash": input_hash, "outputHash": output_hash}


def test_reusable_only_when_nothing_moved():
    assert evaluate_reuse(_passed(), current_input_hash="sha256:in", current_output_hash="sha256:out") == REUSABLE


def test_changed_input_makes_the_stage_stale():
    assert evaluate_reuse(_passed(), current_input_hash="sha256:other", current_output_hash="sha256:out") == STALE


def test_changed_or_missing_output_makes_the_stage_stale():
    assert evaluate_reuse(_passed(), current_input_hash="sha256:in", current_output_hash="sha256:edited") == STALE
    assert evaluate_reuse(
        {"status": STAGE_PASSED, "inputHash": "sha256:in"}, current_input_hash="sha256:in",
        current_output_hash="sha256:new",
    ) == STALE


def test_missing_output_files_force_a_rerun():
    result = evaluate_reuse(
        _passed(), current_input_hash="sha256:in", current_output_hash="sha256:out", outputs_present=False
    )

    assert result == RERUN


@pytest.mark.parametrize("status", ["not_started", STAGE_FAILED, "blocked", STAGE_AWAITING_REVIEW, "partial"])
def test_unfinished_stages_always_rerun(status):
    assert evaluate_reuse({"status": status}, current_input_hash="sha256:in") == RERUN


def test_batch_evaluation_covers_every_recorded_stage():
    stages = {
        "prd_analysis": _passed("sha256:p", "sha256:p-out"),
        "compile": _passed("sha256:c", "sha256:c-out"),
    }

    result = reusable_stages(
        stages,
        input_hashes={"prd_analysis": "sha256:p", "compile": "sha256:changed"},
        output_hashes={"prd_analysis": "sha256:p-out", "compile": "sha256:c-out"},
    )

    assert result == {"prd_analysis": REUSABLE, "compile": STALE}


# ── 局部失效 ──────────────────────────────────────────────────────────────────


def test_affected_stages_include_changed_stage_and_all_downstream():
    affected = affected_stages("compile", DEPENDENCIES)

    assert affected == ["compile", "coverage", "ui_automation"]


def test_changing_a_testcase_does_not_invalidate_prd_analysis():
    """改用例不该让需求分析重跑——否则"局部重跑"就只是口号。"""
    affected = affected_stages("testcase_generation", DEPENDENCIES)

    assert "prd_analysis" not in affected
    assert "source_check" not in affected
    assert "compile" in affected
    assert "coverage" in affected


def test_optional_branches_are_invalidated_independently():
    affected = affected_stages("testcase_generation", DEPENDENCIES)

    assert "code_review" in affected and "completeness_review" in affected
    assert affected_stages("code_review", DEPENDENCIES) == ["code_review"]


# ── 审核绑定版本 ──────────────────────────────────────────────────────────────


def _store(tmp_path: Path) -> ManifestStore:
    return ManifestStore(tmp_path / "REQ-900")


def test_approve_records_who_when_and_which_version(tmp_path):
    store = _store(tmp_path)
    store.set_stage("testcase_generation", status=STAGE_AWAITING_REVIEW, outputHash="sha256:v1")

    record = approval.approve(store, "testcase_generation", comment="用例覆盖到位", output_hash="sha256:v1")

    assert record["reviewer"] == "user"
    assert record["comment"] == "用例覆盖到位"
    assert record["outputHash"] == "sha256:v1"
    assert record["reviewedAt"]


def test_approving_a_gated_stage_advances_it_to_passed(tmp_path):
    store = _store(tmp_path)
    store.set_stage("testcase_generation", status=STAGE_AWAITING_REVIEW, outputHash="sha256:v1")

    approval.approve(store, "testcase_generation", output_hash="sha256:v1")

    assert store.stage("testcase_generation")["status"] == STAGE_PASSED


def test_approve_without_a_version_fingerprint_is_refused(tmp_path):
    """没有产物指纹的批准不是"绑定版本的批准"，必须拒绝创建，而不是留个后门。"""
    store = _store(tmp_path)

    with pytest.raises(WorkflowError) as excinfo:
        approval.approve(store, "testcase_generation", output_hash="")

    assert excinfo.value.code == "INVALID_ARGUMENT"
    assert "指纹" in excinfo.value.message
    assert approval.latest(store, "testcase_generation") is None, "失败时不应留下半条审核记录"


def test_approval_is_valid_on_the_version_it_was_given_for(tmp_path):
    store = _store(tmp_path)
    approval.approve(store, "testcase_generation", output_hash="sha256:v1")

    assert approval.is_approved(store, "testcase_generation", current_output_hash="sha256:v1") is True


def test_editing_the_artifact_invalidates_the_old_approval(tmp_path):
    """在 A 版本上批准的审核，不能对 B 版本继续生效——伪成功就是这么来的。"""
    store = _store(tmp_path)
    approval.approve(store, "testcase_generation", output_hash="sha256:v1")

    decision = approval.evaluate(store, "testcase_generation", current_output_hash="sha256:v2")

    assert decision.status == approval.STATUS_STALE
    assert decision.ok is False
    assert decision.recordedOutputHash == "sha256:v1"
    assert decision.currentOutputHash == "sha256:v2"


def test_unapproved_or_unknown_stage_is_reported_as_missing(tmp_path):
    store = _store(tmp_path)

    assert approval.evaluate(store, "compile").status == approval.STATUS_MISSING
    assert approval.is_approved(store, "compile") is False


def test_reject_requires_a_reason(tmp_path):
    store = _store(tmp_path)

    with pytest.raises(WorkflowError) as excinfo:
        approval.reject(store, "testcase_generation", reason="   ")

    assert excinfo.value.code == "INVALID_ARGUMENT"
    assert "--reason" in excinfo.value.suggested_actions[0]


def test_reject_marks_the_stage_failed_and_keeps_the_history(tmp_path):
    store = _store(tmp_path)
    store.set_stage("testcase_generation", status=STAGE_AWAITING_REVIEW)

    approval.reject(store, "testcase_generation", reason="缺少边界用例")

    assert store.stage("testcase_generation")["status"] == STAGE_FAILED
    assert store.failures()[-1]["code"] == "REVIEW_REJECTED"
    assert approval.evaluate(store, "testcase_generation").status == approval.STATUS_REJECTED
    assert any(item["event"] == "reject" for item in store.history())


def test_audit_trail_survives_reapproval(tmp_path):
    """审核历史是审计材料，重新批准不能抹掉之前的驳回记录。"""
    store = _store(tmp_path)
    approval.reject(store, "testcase_generation", reason="缺少边界用例")
    approval.approve(store, "testcase_generation", comment="已补齐", output_hash="sha256:v2")

    records = store.approvals()

    assert [item["status"] for item in records] == ["rejected", "approved"]
    assert approval.is_approved(store, "testcase_generation", current_output_hash="sha256:v2") is True


def test_invalidate_stale_marks_and_audits(tmp_path):
    store = _store(tmp_path)
    approval.approve(store, "testcase_generation", output_hash="sha256:v1")
    approval.approve(store, "compile", output_hash="sha256:c1")

    stale = approval.invalidate_stale(
        store,
        current_output_hashes={"testcase_generation": "sha256:v2", "compile": "sha256:c1"},
    )

    assert stale == ["testcase_generation"]
    assert store.stage("testcase_generation")["approvalStale"] is True
    assert any(item["event"] == "approval-invalidated" for item in store.history())


def test_legacy_approval_without_a_hash_is_not_effective(tmp_path):
    """旧 manifest 里的"无版本批准"保留用于审计，但不再具备放行效力。"""
    req_dir = tmp_path / "REQ-900"
    req_dir.mkdir(parents=True)
    (req_dir / "manifest.yaml").write_text(
        yaml.safe_dump(
            {
                "approvals": [
                    {
                        "stage": "testcase_generation",
                        "status": "approved",
                        "reviewer": "user",
                        "reviewedAt": "2026-09-01T10:00:00+08:00",
                    }
                ]
            },
            allow_unicode=True,
        ),
        encoding="utf-8",
    )
    store = ManifestStore(req_dir)

    decision = approval.evaluate(store, "testcase_generation", current_output_hash="sha256:v9")

    assert decision.status == approval.STATUS_UNBOUND
    assert decision.ok is False
    assert approval.is_approved(store, "testcase_generation", current_output_hash="sha256:v9") is False


def test_approval_cannot_be_asserted_without_a_current_hash(tmp_path):
    """记录有指纹、但调用方拿不出当前指纹时，无法证明仍然有效——不默认放行。"""
    store = _store(tmp_path)
    approval.approve(store, "testcase_generation", output_hash="sha256:v1")

    decision = approval.evaluate(store, "testcase_generation")

    assert decision.status == approval.STATUS_UNVERIFIED
    assert decision.ok is False


def test_needs_reapproval_lists_every_non_effective_approval(tmp_path):
    """status / run 需要能一次性说清"哪些阶段的批准不能用了、为什么"。"""
    req_dir = tmp_path / "REQ-900"
    req_dir.mkdir(parents=True)
    (req_dir / "manifest.yaml").write_text(
        yaml.safe_dump(
            {
                "approvals": [
                    {"stage": "legacy_stage", "status": "approved", "reviewer": "user",
                     "reviewedAt": "2026-09-01T10:00:00+08:00"},
                    {"stage": "old_stage", "status": "approved", "reviewer": "user",
                     "reviewedAt": "2026-09-01T10:00:00+08:00", "outputHash": "sha256:old"},
                ]
            },
            allow_unicode=True,
        ),
        encoding="utf-8",
    )
    store = ManifestStore(req_dir)
    mapped = approval.needs_reapproval(store)

    assert mapped == {"legacy_stage": approval.STATUS_UNBOUND, "old_stage": approval.STATUS_UNVERIFIED}


# ── 中断后恢复 ────────────────────────────────────────────────────────────────


def test_state_survives_a_process_restart(tmp_path):
    """中断后恢复的前提是"写进去的东西真的在磁盘上"。"""
    req_dir = tmp_path / "REQ-900"
    store = ManifestStore(req_dir)
    store.mark_run(runId="RUN-20260911-001", status="running", currentStage="testcase_generation")
    store.set_stage("prd_analysis", status=STAGE_PASSED, inputHash="sha256:in", outputHash="sha256:out")
    store.set_stage("testcase_generation", status=STAGE_AWAITING_REVIEW)
    store.save()

    resumed = ManifestStore(req_dir)
    resumed.load()

    assert resumed.run()["currentStage"] == "testcase_generation"
    assert resumed.stage("prd_analysis")["status"] == STAGE_PASSED
    assert resumed.stage("testcase_generation")["status"] == STAGE_AWAITING_REVIEW
    # 已通过的阶段在输入未变时可直接复用
    assert (
        evaluate_reuse(
            resumed.stage("prd_analysis"),
            current_input_hash="sha256:in",
            current_output_hash="sha256:out",
        )
        == REUSABLE
    )


def test_manifest_written_by_store_is_readable_yaml(tmp_path):
    req_dir = tmp_path / "REQ-900"
    store = ManifestStore(req_dir)
    store.set_stage("prd_analysis", status=STAGE_PASSED)
    store.save()

    payload = yaml.safe_load((req_dir / "manifest.yaml").read_text(encoding="utf-8"))

    assert payload["stages"]["prd_analysis"]["status"] == STAGE_PASSED
