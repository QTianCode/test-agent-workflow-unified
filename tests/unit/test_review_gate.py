from pathlib import Path

import yaml

from app.completeness_review.review_gate import evaluate_requirement_dir, evaluate_reviews


SUMMARY = """# 代码完成度评审汇总

## 结论分布

- 通过 1；有风险 0；能力缺失 0；未覆盖 0

## TC→代码路径追踪

- asset-tc-001 → order_service.py:1
"""


def _review(**overrides):
    base = {
        "schemaVersion": "testassets.v1",
        "id": "asset-rev-001",
        "type": "completeness_review",
        "requirementId": "REQ-001",
        "title": "完成度评审",
        "testcaseIds": ["asset-tc-001"],
        "searchEvidence": [
            {
                "testcaseId": "asset-tc-001",
                "terms": ["fulfillment_status"],
                "termSource": "derived",
                "hits": ["order_service.py:1:def fulfillment_status"],
            }
        ],
        "findings": [
            {"testcaseId": "asset-tc-001", "verdict": "pass", "codePath": ["order_service.py:1"]}
        ],
        "supplementalTestSuggestions": [],
        "summary": "主流程实现可用，但异常分支未覆盖，需要补充实现与用例。",
        "analysisStatus": "agent_authored",
    }
    base.update(overrides)
    return base


def _kinds(result):
    return {item["kind"] for item in result["issues"]}


def _advisories(result):
    return {item["kind"] for item in result["advisories"]}


def test_complete_review_passes() -> None:
    result = evaluate_reviews(reviews=[_review()], summary_text=SUMMARY)

    assert result["status"] == "ready"
    assert result["metrics"]["reviewCount"] == 1


def test_no_reviews_is_skipped() -> None:
    result = evaluate_reviews(reviews=[], summary_text="")

    assert result["status"] == "ready"
    assert result["skipped"] is True


def test_draft_review_blocks() -> None:
    result = evaluate_reviews(
        reviews=[_review(analysisStatus="draft", findings=[], summary="")],
        summary_text=SUMMARY,
    )

    assert "review_draft_residue" in _kinds(result)


def test_missing_summary_report_blocks() -> None:
    result = evaluate_reviews(reviews=[_review()], summary_text="")

    assert "review_draft_residue" in _kinds(result)


def test_invalid_verdict_blocks() -> None:
    result = evaluate_reviews(
        reviews=[_review(findings=[{"testcaseId": "asset-tc-001", "verdict": "pending"}])],
        summary_text=SUMMARY,
    )

    assert "review_verdict_invalid" in _kinds(result)


def test_pass_without_code_path_blocks() -> None:
    result = evaluate_reviews(
        reviews=[_review(findings=[{"testcaseId": "asset-tc-001", "verdict": "pass"}])],
        summary_text=SUMMARY,
    )

    assert "review_pass_without_codepath" in _kinds(result)


def test_risk_without_issue_blocks() -> None:
    result = evaluate_reviews(
        reviews=[
            _review(
                findings=[
                    {"testcaseId": "asset-tc-001", "verdict": "risk", "codePath": ["a.py:1"]}
                ]
            )
        ],
        summary_text=SUMMARY,
    )

    assert "review_issue_missing" in _kinds(result)


def test_missing_testcase_coverage_blocks() -> None:
    result = evaluate_reviews(
        reviews=[_review(testcaseIds=["asset-tc-001", "asset-tc-002"])],
        summary_text=SUMMARY,
    )

    assert "review_testcase_coverage" in _kinds(result)


def test_not_covered_with_hits_is_advisory() -> None:
    result = evaluate_reviews(
        reviews=[
            _review(
                findings=[
                    {
                        "testcaseId": "asset-tc-001",
                        "verdict": "not-covered",
                        "issues": [{"severity": "medium", "description": "未定位"}],
                    }
                ]
            )
        ],
        summary_text=SUMMARY,
    )

    assert "review_evidence_contradiction" in _advisories(result)


def test_risk_without_suggestion_is_advisory() -> None:
    result = evaluate_reviews(
        reviews=[
            _review(
                findings=[
                    {
                        "testcaseId": "asset-tc-001",
                        "verdict": "gap",
                        "issues": [{"severity": "high", "description": "未实现"}],
                    }
                ]
            )
        ],
        summary_text=SUMMARY,
    )

    assert "review_suggestions_missing" in _advisories(result)
    assert result["status"] == "ready"


def test_evaluate_requirement_dir_reads_disk(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-001"
    (req_dir / "review").mkdir(parents=True)
    (req_dir / "review" / "review.yaml").write_text(
        yaml.safe_dump(_review(), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    blocked = evaluate_requirement_dir(req_dir)
    assert "review_draft_residue" in _kinds(blocked)

    (req_dir / "review" / "完成度评审汇总.md").write_text(SUMMARY, encoding="utf-8")
    ready = evaluate_requirement_dir(req_dir)
    assert ready["status"] == "ready"
