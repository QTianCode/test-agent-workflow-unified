from pathlib import Path

import yaml

from app.code_review.impact_gate import (
    RISK_BOILERPLATE,
    evaluate_impacts,
    evaluate_requirement_dir,
)


SUMMARY = """# 代码评审汇总

## 变更范围

- order_lock_service.py：违约金比例硬编码、赔偿金额取整

## 风险

- 未发货取消违约金按 100% 计算，用户被多收
"""


def _impact(**overrides):
    base = {
        "schemaVersion": "testassets.v1",
        "id": "asset-imp-001",
        "type": "code_review",
        "requirementId": "REQ-001",
        "title": "违约金变更影响",
        "baseBranch": "main",
        "changeBranch": "feature/cancel-penalty",
        "verification": "静态推断",
        "diffEvidence": [
            {
                "file": "order_lock_service.py",
                "added": ["    rate = 1.0"],
                "removed": ["    rate = 1.0 if shipped else 0.3"],
                "changedSymbols": [{"symbol": "cancel_penalty", "changedLines": 2}],
            }
        ],
        "changes": [
            {
                "area": "用户取消违约金",
                "files": ["order_lock_service.py"],
                "logic": "rate 硬编码为 1.0，未发货 30% 分支被移除",
                "business": "未发货有责取消违约金由 30% 变 100%",
            }
        ],
        "affected": [{"entry": "用户取消订单-违约金计算", "testcaseIds": []}],
        "risks": [
            {
                "risk": "未发货取消按 100% 计费，用户被多收",
                "trigger": "用户有责取消且未发货",
                "consequence": "违约金由 30 元变 100 元",
                "level": "high",
            }
        ],
        "testSuggestions": ["覆盖未发货有责取消的 30% 违约金断言"],
        "summary": "违约金与赔偿舍入两处改动均影响资金口径，需优先补测。",
        "analysisStatus": "agent_authored",
    }
    base.update(overrides)
    return base


def _kinds(result):
    return {item["kind"] for item in result["issues"]}


def _advisories(result):
    return {item["kind"] for item in result["advisories"]}


def test_complete_impact_passes() -> None:
    result = evaluate_impacts(impacts=[_impact()], summary_text=SUMMARY)

    assert result["status"] == "ready"
    assert result["metrics"]["impactCount"] == 1


def test_no_impacts_is_skipped() -> None:
    result = evaluate_impacts(impacts=[], summary_text="")

    assert result["status"] == "ready"
    assert result["skipped"] is True


def test_draft_impact_blocks() -> None:
    result = evaluate_impacts(
        impacts=[_impact(analysisStatus="draft", changes=[], summary="")],
        summary_text=SUMMARY,
    )

    assert "impact_draft_residue" in _kinds(result)


def test_missing_summary_blocks() -> None:
    result = evaluate_impacts(impacts=[_impact()], summary_text="")

    assert "impact_draft_residue" in _kinds(result)


def test_placeholder_logic_blocks() -> None:
    impact = _impact()
    impact["changes"] = [
        {
            "area": "general",
            "files": ["order_lock_service.py"],
            "logic": "order_lock_service.py 当前版本包含 3 个可识别函数/方法符号",
            "business": "需要结合调用入口确认业务影响",
        }
    ]
    result = evaluate_impacts(impacts=[impact], summary_text=SUMMARY)

    assert "impact_logic_placeholder" in _kinds(result)


def test_boilerplate_risks_block() -> None:
    impact = _impact()
    impact["risks"] = [
        {"risk": next(iter(RISK_BOILERPLATE)), "trigger": "t", "consequence": "c", "level": "high"}
    ]
    result = evaluate_impacts(impacts=[impact], summary_text=SUMMARY)

    assert "impact_risk_boilerplate" in _kinds(result)


def test_missing_affected_and_suggestions_block() -> None:
    result = evaluate_impacts(
        impacts=[_impact(affected=[], testSuggestions=[])], summary_text=SUMMARY
    )

    kinds = _kinds(result)
    assert "impact_affected_missing" in kinds
    assert "impact_suggestion_missing" in kinds


def test_uncovered_evidence_file_is_advisory() -> None:
    impact = _impact()
    impact["diffEvidence"].append({"file": "config/penalty.yaml", "added": [], "removed": []})
    result = evaluate_impacts(impacts=[impact], summary_text=SUMMARY)

    assert "impact_file_uncovered" in _advisories(result)
    assert result["status"] == "ready"


def test_evaluate_requirement_dir_reads_disk(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-001"
    (req_dir / "review").mkdir(parents=True)
    (req_dir / "review" / "impact.yaml").write_text(
        yaml.safe_dump(_impact(), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    blocked = evaluate_requirement_dir(req_dir)
    assert "impact_draft_residue" in _kinds(blocked)

    (req_dir / "review" / "代码评审汇总.md").write_text(SUMMARY, encoding="utf-8")
    ready = evaluate_requirement_dir(req_dir)
    assert ready["status"] == "ready"
