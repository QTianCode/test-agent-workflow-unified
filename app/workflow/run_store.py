from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

import yaml

from .reporting import write_tool_report, write_workflow_report


def _run_id(prefix: str) -> str:
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    return f"{prefix}-{timestamp}-{uuid4().hex[:8]}"


@dataclass(frozen=True)
class ToolRunResult:
    tool_run_id: str
    run_path: Path
    report_path: Path
    status: str


@dataclass(frozen=True)
class WorkflowRunResult:
    workflow_run_id: str
    run_path: Path
    report_path: Path
    stages: dict[str, dict[str, Any]]


class ToolRunStore:
    def __init__(self, requirement_dir: str | Path) -> None:
        self.requirement_dir = Path(requirement_dir)

    def create(
        self,
        *,
        tool: str,
        invocation_mode: str,
        status: str,
        inputs: dict[str, Any],
        outputs: list[str],
        evidence: list[str] | None = None,
    ) -> ToolRunResult:
        tool_run_id = _run_id("TOOLRUN")
        run_dir = self.requirement_dir / "runs" / "tools" / tool / tool_run_id
        run_dir.mkdir(parents=True, exist_ok=False)

        payload = {
            "toolRunId": tool_run_id,
            "tool": tool,
            "invocationMode": invocation_mode,
            "status": status,
            "inputs": inputs,
            "outputs": outputs,
            "evidence": evidence or [],
        }
        (run_dir / "input.yaml").write_text(
            yaml.safe_dump(inputs, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        run_path = run_dir / "run.yaml"
        run_path.write_text(
            yaml.safe_dump(payload, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        report_path = write_tool_report(run_dir, payload)
        return ToolRunResult(tool_run_id, run_path, report_path, status)


class WorkflowRunStore:
    def __init__(self, requirement_dir: str | Path) -> None:
        self.requirement_dir = Path(requirement_dir)

    def create(
        self,
        *,
        selected_tools: list[str],
        stages: dict[str, dict[str, Any]],
    ) -> WorkflowRunResult:
        workflow_run_id = _run_id("WORKFLOWRUN")
        run_dir = self.requirement_dir / "runs" / "workflows" / workflow_run_id
        run_dir.mkdir(parents=True, exist_ok=False)
        payload = {
            "workflowRunId": workflow_run_id,
            "selectedTools": selected_tools,
            "stages": stages,
        }
        run_path = run_dir / "run.yaml"
        run_path.write_text(
            yaml.safe_dump(payload, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        report_path = write_workflow_report(run_dir, payload)
        return WorkflowRunResult(workflow_run_id, run_path, report_path, stages)
