from __future__ import annotations

from pathlib import Path
from typing import Any


STATUS_LABELS = {
    "not_run": "未执行",
    "reused": "已复用",
    "blocked": "已阻断",
    "skipped": "已跳过",
    "passed": "通过",
    "failed": "失败",
    "awaiting_review": "等待审核",
}


def write_tool_report(run_dir: Path, payload: dict[str, Any]) -> Path:
    report_path = run_dir / "REPORT.md"
    lines = [
        "# Tool Run Report",
        "",
        f"- Tool: `{payload['tool']}`",
        f"- ToolRun: `{payload['toolRunId']}`",
        f"- Invocation: `{payload['invocationMode']}`",
        f"- Status: `{payload['status']}` ({STATUS_LABELS.get(payload['status'], payload['status'])})",
        "",
        "## Inputs",
        "",
        _bullet_lines(payload.get("inputs") or {}),
        "",
        "## Outputs",
        "",
    ]
    lines.extend(f"- `{item}`" for item in payload.get("outputs") or [])
    lines.extend(
        [
            "",
            "## Evidence",
            "",
        ]
    )
    lines.extend(f"- `{item}`" for item in payload.get("evidence") or [])
    lines.extend(
        [
            "",
            "This tool report is immutable after creation. Later workflow reports may reference it but must not rewrite it.",
            "",
        ]
    )
    report_path.write_text("\n".join(lines), encoding="utf-8")
    return report_path


def write_workflow_report(run_dir: Path, payload: dict[str, Any]) -> Path:
    report_path = run_dir / "REPORT.md"
    lines = [
        "# Workflow Run Report",
        "",
        f"- WorkflowRun: `{payload['workflowRunId']}`",
        f"- Selected tools: {', '.join(f'`{item}`' for item in payload.get('selectedTools') or [])}",
        "",
        "## Stages",
        "",
        "| Stage | Status | Meaning | Source ToolRun |",
        "|---|---|---|---|",
    ]
    for stage, state in payload.get("stages", {}).items():
        status = str(state.get("status", "not_run"))
        source = state.get("sourceToolRunId", "")
        lines.append(
            f"| `{stage}` | `{status}` | {STATUS_LABELS.get(status, status)} | `{source}` |"
        )
    lines.extend(
        [
            "",
            "This workflow report describes only the selected workflow composition. It does not claim unselected stages passed.",
            "",
        ]
    )
    report_path.write_text("\n".join(lines), encoding="utf-8")
    return report_path


def write_delivery_report(
    requirement_dir: str | Path,
    *,
    stages: dict[str, dict[str, Any]],
) -> Path:
    path = Path(requirement_dir) / "DELIVERY.md"
    lines = [
        "# Delivery Report",
        "",
        "This report summarizes recorded tool and workflow results. Unselected stages are not treated as passed.",
        "",
        "| Stage | Status | Meaning |",
        "|---|---|---|",
    ]
    for stage, state in stages.items():
        status = str(state.get("status", "not_run"))
        lines.append(f"| `{stage}` | `{status}` | {STATUS_LABELS.get(status, status)} |")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _bullet_lines(value: dict[str, Any]) -> str:
    if not value:
        return "- none"
    return "\n".join(f"- `{key}`: `{item}`" for key, item in value.items())
