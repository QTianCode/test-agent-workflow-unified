from pathlib import Path

import yaml

from app.testcase_generation.testcase_gate import (
    GATE_DEFAULTS,
    evaluate_requirement_dir,
    evaluate_testcases,
    load_gate_config,
)


SUMMARY = """# 测试用例设计汇总

## 场景矩阵

| 场景类型 | 具体场景 | PRD 是否已提供 |
|---|---|---|
| 异常 | 商家有责取消 | 是 |

## REQ→TC 追踪

- 验收1 → `asset-tc-req-001-001`

## 覆盖统计

- 用例总数：1；负向+边界占比：100%
"""


def _assets() -> list[dict]:
    return [
        {
            "id": "asset-req-a",
            "type": "requirement",
            "acceptance": [
                "商家有责取消时，锁单必须先进入「履约中」",
                "未按时送达时，锁单必须保持「履约中」",
            ],
            "claims": [
                {"id": "C-001", "text": "商家有责取消先进入履约中"},
                {"id": "C-002", "text": "仅商家有责取消会进入履约中"},
                {"id": "C-003", "text": "订单未按时送达"},
            ],
        }
    ]


def _case(**overrides):
    base = {
        "id": "asset-tc-req-001-001",
        "type": "testcase",
        "requirementId": "REQ-001",
        "requirementAssetId": "asset-req-a",
        "title": "履约中状态-验收01",
        "scenarioType": "negative",
        "priority": "P1",
        "expectedResult": "商家有责取消后锁单停留在履约中，不得直接完结",
        "steps": [
            {
                "step": 1,
                "action": "click",
                "target": {"kind": "nl", "description": "商家取消订单按钮"},
            }
        ],
        "expected": [{"kind": "visible", "locator": {"kind": "text", "text": "履约中"}}],
        "acceptanceIndex": 0,
        "acceptanceRefs": ["C-001"],
        "analysisStatus": "agent_authored",
    }
    base.update(overrides)
    return base


def _kinds(result: dict) -> set[str]:
    return {item["kind"] for item in result["issues"]}


def _advisory_kinds(result: dict) -> set[str]:
    return {item["kind"] for item in result["advisories"]}


def test_complete_case_passes() -> None:
    result = evaluate_testcases(
        cases=[_case()], requirement_assets=_assets(), summary_text=SUMMARY
    )

    assert result["status"] == "ready"
    assert result["metrics"]["testcaseCount"] == 1


def test_no_cases_is_skipped() -> None:
    result = evaluate_testcases(cases=[], requirement_assets=_assets(), summary_text="")

    assert result["status"] == "ready"
    assert result["skipped"] is True


def test_draft_or_empty_content_blocks() -> None:
    result = evaluate_testcases(
        cases=[_case(analysisStatus="draft", steps=[], expected=[], expectedResult="")],
        requirement_assets=_assets(),
        summary_text=SUMMARY,
    )

    assert "testcase_draft_residue" in _kinds(result)


def test_unmapped_case_blocks() -> None:
    result = evaluate_testcases(
        cases=[_case(acceptanceIndex=None, acceptanceRefs=[])],
        requirement_assets=_assets(),
        summary_text=SUMMARY,
    )

    assert "testcase_unmapped" in _kinds(result)


def test_index_out_of_range_blocks() -> None:
    result = evaluate_testcases(
        cases=[_case(acceptanceIndex=9)], requirement_assets=_assets(), summary_text=SUMMARY
    )

    assert "testcase_unmapped" in _kinds(result)


def test_duplicate_case_ids_block() -> None:
    first = _case()
    second = _case()
    result = evaluate_testcases(
        cases=[first, second], requirement_assets=_assets(), summary_text=SUMMARY
    )

    assert "testcase_duplicate_id" in _kinds(result)


def test_missing_preconditions_is_advisory() -> None:
    result = evaluate_testcases(
        cases=[_case(preconditions=[])], requirement_assets=_assets(), summary_text=SUMMARY
    )

    assert "testcase_preconditions_missing" in _advisory_kinds(result)
    assert result["status"] == "ready"


def test_unknown_action_blocks_compilation() -> None:
    result = evaluate_testcases(
        cases=[_case(steps=[{"step": 1, "action": "open", "target": {"kind": "nl", "description": "详情页"}}])],
        requirement_assets=_assets(),
        summary_text=SUMMARY,
    )

    assert "testcase_step_vocabulary" in _kinds(result)


def test_navigate_requires_url() -> None:
    result = evaluate_testcases(
        cases=[_case(steps=[{"step": 1, "action": "navigate", "target": {"kind": "nl", "description": "详情页"}}])],
        requirement_assets=_assets(),
        summary_text=SUMMARY,
    )

    assert "testcase_step_vocabulary" in _kinds(result)


def test_non_semantic_locator_blocks() -> None:
    result = evaluate_testcases(
        cases=[_case(expected=[{"kind": "visible", "locator": {"kind": "css", "text": "#app"}}])],
        requirement_assets=_assets(),
        summary_text=SUMMARY,
    )

    assert "testcase_step_vocabulary" in _kinds(result)


def test_short_claim_fragments_do_not_trigger_claim_dump() -> None:
    result = evaluate_testcases(
        cases=[_case(expectedResult="商家有责取消后锁单停留在履约中，不得直接展示已完结")],
        requirement_assets=_assets(),
        summary_text=SUMMARY,
    )

    assert "testcase_claim_dump" not in _kinds(result)


def test_claim_dump_expected_result_blocks() -> None:
    dump = "商家有责取消先进入履约中；仅商家有责取消会进入履约中；订单未按时送达"
    result = evaluate_testcases(
        cases=[_case(expectedResult=dump)],
        requirement_assets=_assets(),
        summary_text=SUMMARY,
    )

    assert "testcase_claim_dump" in _kinds(result)


def test_low_negative_ratio_blocks() -> None:
    cases = [_case(scenarioType="functional") for _ in range(4)]
    cases[0]["id"] = "asset-tc-req-001-001"

    result = evaluate_testcases(
        cases=cases, requirement_assets=_assets(), summary_text=SUMMARY
    )

    assert "testcase_negative_ratio" in _kinds(result)


def test_limiting_term_without_negative_case_blocks() -> None:
    assets = _assets()
    assets[0]["acceptance"] = ["仅商家有责取消时，锁单才进入「履约中」"]
    result = evaluate_testcases(
        cases=[_case(scenarioType="functional", acceptanceIndex=0)],
        requirement_assets=assets,
        summary_text=SUMMARY,
    )

    assert "testcase_limiting_inverse" in _kinds(result)


def test_missing_summary_blocks() -> None:
    result = evaluate_testcases(
        cases=[_case()], requirement_assets=_assets(), summary_text=""
    )

    assert "testcase_summary_missing" in _kinds(result)


def test_summary_chapters_and_coverage_are_advisory() -> None:
    result = evaluate_testcases(
        cases=[_case()], requirement_assets=_assets(), summary_text="# 只有标题\n"
    )

    kinds = _advisory_kinds(result)
    assert "testcase_summary_chapters" in kinds
    assert "acceptance_coverage" in kinds
    assert result["status"] == "ready"


def test_gate_config_defaults_and_override(tmp_path: Path) -> None:
    assert load_gate_config(tmp_path)["testcaseNegativeRatio"] == GATE_DEFAULTS["testcaseNegativeRatio"]

    (tmp_path / "config.yaml").write_text(
        "qualityGate:\n  testcaseNegativeRatio: 0.5\n", encoding="utf-8"
    )
    assert load_gate_config(tmp_path)["testcaseNegativeRatio"] == 0.5


def _write_req_dir(req_dir: Path) -> None:
    (req_dir / "requirement").mkdir(parents=True)
    (req_dir / "testcase").mkdir(parents=True)
    (req_dir / "requirement" / "asset-req-a.yaml").write_text(
        yaml.safe_dump(_assets()[0], allow_unicode=True, sort_keys=False), encoding="utf-8"
    )
    (req_dir / "testcase" / "case.yaml").write_text(
        yaml.safe_dump(_case(), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )


def test_evaluate_requirement_dir_reads_disk_state(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-001"
    _write_req_dir(req_dir)

    blocked = evaluate_requirement_dir(req_dir)
    assert "testcase_summary_missing" in _kinds(blocked)

    (req_dir / "testcase" / "测试用例设计汇总.md").write_text(SUMMARY, encoding="utf-8")
    ready = evaluate_requirement_dir(req_dir)
    assert ready["status"] == "ready"
