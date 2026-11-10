"""编排器必须按新目录约定观测产物。

新管线（工具①~⑤）把用例写到 ``testcase/``、评审写到 ``review/``、
编译产物写到 ``automation/cases/``；旧编排器只认 ``testcases/``、``impact/``、
``automation/case-*.yaml``。两边约定不一致时，``workflow run`` 会在
``testcase_generation`` 阶段把已有产物判成"未产出"并直接阻断。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.workflow.compat import orchestrator


def _make(req: Path, relative_dir: str, *filenames: str) -> Path:
    target = req / relative_dir
    target.mkdir(parents=True, exist_ok=True)
    for name in filenames:
        (target / name).write_text("id: asset-1\n", encoding="utf-8")
    return req


def test_new_testcase_dir_is_observed(tmp_path: Path) -> None:
    req = _make(tmp_path / "REQ-100", "testcase", "asset-tc-001.yaml")

    assert orchestrator.stage_outputs("testcase_generation", req)
    assert orchestrator.artifact_state("testcase_generation", req)["present"] is True


def test_legacy_testcases_dir_is_still_observed(tmp_path: Path) -> None:
    req = _make(tmp_path / "REQ-101", "testcases", "TC-001.yaml")

    assert orchestrator.stage_outputs("testcase_generation", req)


def test_new_code_review_asset_is_not_counted_as_completeness(tmp_path: Path) -> None:
    req = _make(tmp_path / "REQ-102", "review", "code-review.yaml")

    assert orchestrator.stage_outputs("code_review", req)
    assert orchestrator.stage_outputs("completeness_review", req) == []


def test_new_completeness_asset_is_observed(tmp_path: Path) -> None:
    req = _make(tmp_path / "REQ-103", "review", "completeness-review.yaml")

    assert orchestrator.stage_outputs("completeness_review", req)
    assert orchestrator.stage_outputs("code_review", req) == []


def test_legacy_impact_and_rev_assets_keep_their_own_stage(tmp_path: Path) -> None:
    req = _make(tmp_path / "REQ-104", "impact", "IMP-001.yaml")
    _make(req, "review", "REV-001.yaml")

    assert orchestrator.stage_outputs("code_review", req)
    assert orchestrator.stage_outputs("completeness_review", req)


def test_compiled_cases_under_cases_dir_are_observed(tmp_path: Path) -> None:
    req = _make(tmp_path / "REQ-105", "automation/cases", "case-query-order.yaml")

    assert orchestrator.stage_outputs("compile", req)


def test_prd_gate_module_is_loadable_in_unified_layout() -> None:
    gate = orchestrator._load_prd_gate()

    assert gate is not None
    assert hasattr(gate, "evaluate_requirement_dir")


@pytest.mark.parametrize("stage", ["compile", "code_review"])
def test_stage_input_hash_tracks_new_testcase_dir(tmp_path: Path, stage: str) -> None:
    req = _make(tmp_path / "REQ-106", "testcase", "asset-tc-001.yaml")
    before = orchestrator.stage_input_hash(stage, req)
    (req / "testcase" / "asset-tc-002.yaml").write_text("id: asset-2\n", encoding="utf-8")
    after = orchestrator.stage_input_hash(stage, req)

    assert before != after
