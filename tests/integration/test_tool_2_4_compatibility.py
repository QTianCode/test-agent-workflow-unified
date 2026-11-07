from pathlib import Path

import yaml

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def test_testcase_generation_is_independently_callable(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path)

    result = service.run_testcase_generation(
        ToolRequest(
            inputs={
                "title": "订单查询",
                "asset": {
                    "priority": "P1",
                    "scenarioType": "functional",
                    "steps": [{"step": 1, "action": "navigate", "target": {"url": "https://example.test"}}],
                    "expectedResult": "显示订单列表",
                    "expected": [{"kind": "url", "expected": "https://example.test"}],
                },
            }
        )
    )

    assert result.status == "awaiting_review"
    assert result.asset_path.is_file()
    assert result.tool_run.report_path.is_file()
    asset = yaml.safe_load(result.asset_path.read_text(encoding="utf-8"))
    assert asset["type"] == "testcase"
    assert asset["requirementId"].startswith("RUN-")


def test_completeness_review_can_reference_existing_testcase_ids(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path)

    result = service.run_completeness_review(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={
                "title": "订单查询代码完成度",
                "asset": {
                    "testcaseIds": ["asset-026-001"],
                    "findings": [
                        {
                            "testcaseId": "asset-026-001",
                            "verdict": "pass",
                            "codePath": ["src/orders/query.py:10"],
                        }
                    ],
                    "summary": "已找到对应实现",
                },
            },
        )
    )

    assert result.status == "awaiting_review"
    assert result.asset_path.parent.name == "review"
    asset = yaml.safe_load(result.asset_path.read_text(encoding="utf-8"))
    assert asset["type"] == "completeness_review"
    assert asset["sourceAssetIds"] == ["asset-026-001"]


def test_tools_2_and_4_do_not_require_tool_1_or_tool_3(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path)

    testcase = service.run_testcase_generation(
        ToolRequest(inputs={"title": "独立用例", "asset": {"steps": [], "expected": []}})
    )
    review = service.run_completeness_review(
        ToolRequest(
            inputs={
                "title": "独立评审",
                "asset": {
                    "testcaseIds": [testcase.asset_id],
                    "findings": [],
                    "summary": "待人工补充",
                },
            }
        )
    )

    assert testcase.asset_id
    assert review.asset_id
