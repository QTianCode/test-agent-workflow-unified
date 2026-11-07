from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class ToolRequest:
    requirement_id: str | None = None
    inputs: dict[str, Any] = field(default_factory=dict)


class UnifiedWorkflowService:
    """Stable service boundary shared by Agent, CLI, and the wizard."""

    def __init__(self, requirements_root: str | Path) -> None:
        self.requirements_root = Path(requirements_root)

    def run_prd_analysis(self, request: ToolRequest) -> Any:
        return self._not_migrated("prd-analysis")

    def run_testcase_generation(self, request: ToolRequest) -> Any:
        return self._not_migrated("testcase-generation")

    def run_code_review(self, request: ToolRequest) -> Any:
        return self._not_migrated("code-review")

    def run_completeness_review(self, request: ToolRequest) -> Any:
        return self._not_migrated("completeness-review")

    def run_ui_automation(self, request: ToolRequest) -> Any:
        return self._not_migrated("ui-automation")

    @staticmethod
    def _not_migrated(tool: str) -> Any:
        raise NotImplementedError(f"{tool} is not migrated yet")
