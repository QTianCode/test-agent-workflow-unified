from pathlib import Path

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def _git_repo(path: Path) -> None:
    (path / ".git").mkdir(parents=True)


def test_code_review_can_be_called_with_structured_agent_result(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path)

    result = service.run_code_review(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={
                "title": "订单查询变更影响",
                "repo": str(tmp_path / "repo"),
                "asset": {
                    "baseBranch": "main",
                    "changeBranch": "feature/order-query",
                    "changes": [],
                    "affected": [],
                    "risks": [],
                    "testSuggestions": ["覆盖订单查询主流程"],
                },
            },
        )
    )

    assert result.status == "awaiting_review"
    assert result.asset_path.parent.name == "review"
    assert result.asset_path.is_file()


def test_code_review_collects_diff_without_external_skill_path(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    _git_repo(repo)
    service = UnifiedWorkflowService(tmp_path / "requirements")

    result = service.run_code_review(
        ToolRequest(
            requirement_id="REQ-026",
            inputs={
                "title": "静态代码评审",
                "repo": str(repo),
                "baseBranch": "main",
                "changeBranch": "feature/order-query",
            },
        )
    )

    assert result.status == "awaiting_review"
    assert result.asset_path.is_file()
    text = result.asset_path.read_text(encoding="utf-8")
    assert "type: code_review" in text
