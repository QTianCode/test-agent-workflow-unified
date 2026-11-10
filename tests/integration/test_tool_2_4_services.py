from pathlib import Path

import yaml

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def test_testcase_service_generates_shells_per_acceptance(tmp_path: Path) -> None:
    result = UnifiedWorkflowService(tmp_path / "requirements").run_testcase_generation(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={
                "title": "履约中状态",
                "requirementAsset": {
                    "id": "asset-req-fulfillment",
                    "requirementId": "REQ-026",
                    "title": "履约中状态",
                    "acceptance": [
                        "商家有责取消时，锁单必须先进入「履约中」",
                        "未按时送达时，锁单必须保持「履约中」",
                    ],
                    "acceptanceRefs": [["C-001"], ["C-001"]],
                    "claims": [{"id": "C-001", "text": "订单进入履约中状态"}],
                },
            },
        )
    )

    testcase_dir = tmp_path / "requirements" / "REQ-026" / "testcase"
    files = list(testcase_dir.glob("*.yaml"))
    assert len(files) == 2
    assert result.status == "awaiting_review"
    payloads = [yaml.safe_load(path.read_text(encoding="utf-8")) for path in files]
    assert all(item["analysisStatus"] == "draft" for item in payloads)
    assert all(item["steps"] == [] and item["expectedResult"] == "" for item in payloads)
    assert [item["acceptanceIndex"] for item in payloads] == [0, 1]

    draft_summary = testcase_dir / ".draft" / "测试用例设计汇总.draft.md"
    assert draft_summary.is_file()
    assert "DRAFT" in draft_summary.read_text(encoding="utf-8")
    assert not (testcase_dir / "测试用例设计汇总.md").exists()


def test_completeness_service_generates_static_review_from_testcases(tmp_path: Path) -> None:
    result = UnifiedWorkflowService(tmp_path / "requirements").run_completeness_review(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={
                "repo": str(tmp_path / "repo"),
                "testcases": [
                    {
                        "id": "asset-tc-001",
                        "title": "履约中状态",
                        "searchTerms": ["fulfillment_status"],
                    }
                ],
            },
        )
    )

    review = yaml.safe_load(result.asset_path.read_text(encoding="utf-8"))
    assert review["verification"] == "静态推断"
    assert review["testcaseIds"] == ["asset-tc-001"]
    assert review["analysisStatus"] == "draft"
    assert review["findings"] == []
    assert review["searchEvidence"]
    assert review["searchEvidence"][0]["testcaseId"] == "asset-tc-001"

    draft = tmp_path / "requirements" / "REQ-026" / "review" / ".draft" / "完成度评审汇总.draft.md"
    assert draft.is_file()
    assert "DRAFT" in draft.read_text(encoding="utf-8")
    assert not (tmp_path / "requirements" / "REQ-026" / "review" / "完成度评审汇总.md").exists()
