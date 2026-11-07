from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from uuid import uuid4

import yaml

from app.assets.models import Asset
from app.assets.store import RequirementStore
from .run_store import ToolRunStore


@dataclass(frozen=True)
class ToolRequest:
    requirement_id: str | None = None
    inputs: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ToolAssetResult:
    asset_id: str
    asset_path: Path
    tool_run: Any
    status: str


class UnifiedWorkflowService:
    """Stable service boundary shared by Agent, CLI, and the wizard."""

    def __init__(self, requirements_root: str | Path) -> None:
        self.requirements_root = Path(requirements_root)

    def run_prd_analysis(self, request: ToolRequest) -> Any:
        return self._not_migrated("prd-analysis")

    def run_testcase_generation(self, request: ToolRequest) -> Any:
        requirement_id = request.requirement_id or f"RUN-{uuid4().hex[:12]}"
        title = str(request.inputs.get("title") or "generated-testcase")
        data = dict(request.inputs.get("asset") or {})
        asset_id = str(data.pop("id", "") or f"asset-{uuid4().hex[:10]}")
        asset = Asset(
            id=asset_id,
            type="testcase",
            requirement_id=requirement_id,
            title=title,
            data=data,
        )
        requirement_store = RequirementStore(self.requirements_root)
        requirement_dir = requirement_store.ensure_requirement(requirement_id)
        asset_path = requirement_store.asset_path(
            requirement_id,
            "testcase",
            f"{_safe_filename(title)}.yaml",
        )
        asset_path.write_text(
            yaml.safe_dump(asset.to_dict(), allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        tool_run = ToolRunStore(requirement_dir).create(
            tool="testcase-generation",
            invocation_mode="standalone",
            status="awaiting_review",
            inputs=request.inputs,
            outputs=[str(asset_path.relative_to(requirement_dir)).replace("\\", "/")],
        )
        return ToolAssetResult(asset_id, asset_path, tool_run, "awaiting_review")

    def run_code_review(self, request: ToolRequest) -> Any:
        return self._not_migrated("code-review")

    def run_completeness_review(self, request: ToolRequest) -> Any:
        requirement_id = request.requirement_id or f"RUN-{uuid4().hex[:12]}"
        title = str(request.inputs.get("title") or "completeness-review")
        data = dict(request.inputs.get("asset") or {})
        testcase_ids = list(data.get("testcaseIds") or [])
        asset_id = str(data.pop("id", "") or f"asset-{uuid4().hex[:10]}")
        data["sourceAssetIds"] = testcase_ids
        asset = Asset(
            id=asset_id,
            type="completeness_review",
            requirement_id=requirement_id,
            title=title,
            data=data,
        )
        requirement_store = RequirementStore(self.requirements_root)
        requirement_dir = requirement_store.ensure_requirement(requirement_id)
        asset_path = requirement_store.asset_path(
            requirement_id,
            "completeness_review",
            f"{_safe_filename(title)}.yaml",
        )
        asset_path.write_text(
            yaml.safe_dump(asset.to_dict(), allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        tool_run = ToolRunStore(requirement_dir).create(
            tool="completeness-review",
            invocation_mode="standalone",
            status="awaiting_review",
            inputs=request.inputs,
            outputs=[str(asset_path.relative_to(requirement_dir)).replace("\\", "/")],
        )
        return ToolAssetResult(asset_id, asset_path, tool_run, "awaiting_review")

    def run_ui_automation(self, request: ToolRequest) -> Any:
        return self._not_migrated("ui-automation")

    @staticmethod
    def _not_migrated(tool: str) -> Any:
        raise NotImplementedError(f"{tool} is not migrated yet")


def _safe_filename(value: str) -> str:
    return "".join(char if char.isalnum() or char in "-_" else "-" for char in value).strip("-") or "asset"
