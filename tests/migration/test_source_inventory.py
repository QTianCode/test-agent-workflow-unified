from pathlib import Path


ROOT = Path(__file__).parents[2]


def test_migration_inventory_covers_all_tools_and_boundaries() -> None:
    matrix = (ROOT / "docs" / "migration" / "capability-matrix.md").read_text(encoding="utf-8")

    for marker in (
        "Tool 1: PRD analysis",
        "Tool 2: Testcase generation",
        "Tool 3: Code review",
        "Tool 4: Completeness review",
        "Tool 5: UI automation",
        "CLI",
        "ToolRun/WorkflowRun",
        "Agent、CLI、向导共用 Service",
        "外部 `branch-diff-impact-review`",
        "`ui-auto-agent/packages/harness/`",
    ):
        assert marker in matrix


def test_source_baseline_records_dirty_source_worktrees() -> None:
    baseline = (ROOT / "docs" / "migration" / "source-baseline.md").read_text(encoding="utf-8")

    assert "3ad1930" in baseline
    assert "f1bdf79" in baseline
    assert "1-prd-analysis/prd_normalize.py" in baseline
    assert "cases/test34-order-query-20260902/" in baseline
