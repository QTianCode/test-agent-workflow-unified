"""工具级与流程级运行归档。

所有运行记录都挂在一个 ``requirements/<承接目录>/`` 下。业务工具只提供
结构化输入、输出和状态；本模块统一负责运行 ID、事件、报告和 manifest 索引。
"""

from __future__ import annotations

import json
import re
import secrets
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import yaml

from .errors import WorkflowError
from .manifest_store import ManifestStore, atomic_write_text, now_iso

TOOL_STATUSES = frozenset(
    {
        "running",
        "passed",
        "partial",
        "failed",
        "blocked",
        "skipped",
        "cancelled",
        "awaiting_review",
    }
)
WORKFLOW_STATUSES = frozenset(
    {"running", "completed", "partial", "failed", "blocked", "cancelled", "awaiting_review"}
)


def _new_id(prefix: str) -> str:
    stamp = datetime.now(timezone(timedelta(hours=8))).strftime("%Y%m%d-%H%M%S-%f")
    return f"{prefix}-{stamp}-{secrets.token_hex(2)}"


def _slug(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug or "tool"


def _write_json(path: Path, payload: Any) -> Path:
    return atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


def _relative(container: Path, path: Path) -> str:
    try:
        return path.relative_to(container).as_posix()
    except ValueError:
        return path.as_posix()


def _assert_under(path: Path, parent: Path, *, label: str) -> None:
    try:
        path.resolve().relative_to(parent.resolve())
    except ValueError as exc:
        raise WorkflowError(
            "REQUIREMENTS_ROOT_INVALID",
            f"{label} 必须位于 requirements 根目录内：{path}",
            details={"path": str(path), "requirementsRoot": str(parent)},
        ) from exc


@dataclass
class ToolRun:
    store: "RunStore"
    container: Path
    tool: str
    run_id: str
    root: Path
    workflow_run_id: str | None = None
    invocation_mode: str = "standalone"
    data: dict[str, Any] = field(default_factory=dict)

    def record_input(self, payload: dict[str, Any]) -> Path:
        self.data["input"] = payload
        path = _write_json(self.root / "input.json", payload)
        self.append_event("input-recorded", status="passed")
        self._write_state()
        return path

    def append_event(self, event: str, **fields: Any) -> dict[str, Any]:
        entry = {"at": now_iso(), "event": event, **fields}
        path = self.root / "events.jsonl"
        old = path.read_text(encoding="utf-8") if path.is_file() else ""
        atomic_write_text(path, old + json.dumps(entry, ensure_ascii=False) + "\n")
        return entry

    def append_mcp_call(self, event: dict[str, Any]) -> dict[str, Any]:
        """写入脱敏后的 MCP 调用明细，不把业务输入混进通用生命周期日志。"""
        entry = {"at": now_iso(), **event}
        path = self.root / "mcp-calls.jsonl"
        old = path.read_text(encoding="utf-8") if path.is_file() else ""
        atomic_write_text(path, old + json.dumps(entry, ensure_ascii=False) + "\n")
        return entry

    def finalize(
        self,
        *,
        status: str,
        outputs: list[str] | None = None,
        summary: str = "",
        errors: list[dict[str, Any]] | None = None,
        warnings: list[Any] | None = None,
        validation: dict[str, Any] | None = None,
        external_reports: list[dict[str, Any]] | None = None,
    ) -> Path:
        if status not in TOOL_STATUSES - {"running"}:
            raise WorkflowError("MANIFEST_INVALID", f"非法工具运行状态：{status}")
        output_items = list(outputs or [])
        finished = now_iso()
        self.data.update(
            {
                "status": status,
                "finishedAt": finished,
                "updatedAt": finished,
                "summary": summary,
                "outputs": output_items,
                "errors": list(errors or []),
                "warnings": list(warnings or []),
                "validation": dict(validation or {}),
                "externalReports": list(external_reports or []),
            }
        )
        _write_json(self.root / "output-index.json", {"outputs": output_items})
        self.append_event("tool-run-finish", status=status)
        self._write_state()
        report = atomic_write_text(self.root / "REPORT.md", self._render_report())
        self.store._index_tool_run(self)
        return report

    def _write_state(self) -> Path:
        text = yaml.safe_dump(self.data, allow_unicode=True, sort_keys=False)
        return atomic_write_text(self.root / "run.yaml", text)

    def _render_report(self) -> str:
        lines = [
            f"# {self.tool} 工具运行报告",
            "",
            f"- toolRunId：`{self.run_id}`",
            f"- 状态：`{self.data.get('status')}`",
            f"- 调用方式：`{self.invocation_mode}`",
            f"- workflowRunId：`{self.workflow_run_id or '—'}`",
            f"- 开始时间：`{self.data.get('startedAt')}`",
            f"- 结束时间：`{self.data.get('finishedAt') or '—'}`",
            "",
            "## 执行摘要",
            "",
            self.data.get("summary") or "无补充摘要。",
            "",
            "## 输出",
            "",
        ]
        outputs = self.data.get("outputs") or []
        lines.extend([f"- `{item}`" for item in outputs] or ["无。"])
        lines.extend(["", "## 错误与阻断", ""])
        errors = self.data.get("errors") or []
        lines.extend(
            [f"- `{item.get('code', 'ERROR')}`：{item.get('message', '')}" for item in errors]
            or ["无。"]
        )
        lines.extend(["", "## 校验", ""])
        validation = self.data.get("validation") or {}
        lines.extend([f"- `{key}`：`{value}`" for key, value in validation.items()] or ["未记录。"])
        return "\n".join(lines).rstrip() + "\n"


@dataclass
class WorkflowRun:
    store: "RunStore"
    container: Path
    run_id: str
    root: Path
    data: dict[str, Any] = field(default_factory=dict)
    stages: list[dict[str, Any]] = field(default_factory=list)

    def attach_tool_run(self, *, stage: str, tool_run: ToolRun) -> None:
        self.stages.append(
            {
                "stage": stage,
                "toolRunId": tool_run.run_id,
                "status": tool_run.data.get("status"),
                "report": _relative(self.container, tool_run.root / "REPORT.md"),
            }
        )
        _write_json(self.root / "stage-index.json", {"stages": self.stages})
        self._write_state()

    def finalize(self, *, status: str) -> Path:
        if status not in WORKFLOW_STATUSES - {"running"}:
            raise WorkflowError("MANIFEST_INVALID", f"非法流程运行状态：{status}")
        self.data.update({"status": status, "finishedAt": now_iso(), "stages": self.stages})
        self._write_state()
        delivery = atomic_write_text(self.root / "DELIVERY.md", self._render_report())
        self.store._index_workflow_run(self)
        return delivery

    def _write_state(self) -> Path:
        return atomic_write_text(
            self.root / "run.yaml",
            yaml.safe_dump(self.data, allow_unicode=True, sort_keys=False),
        )

    def _render_report(self) -> str:
        lines = [
            "# 流程运行报告",
            "",
            f"- workflowRunId：`{self.run_id}`",
            f"- 状态：`{self.data.get('status')}`",
            "",
            "## 工具运行",
            "",
        ]
        lines.extend(
            [
                f"- `{item['stage']}`：`{item.get('status')}`，"
                f"toolRunId `{item['toolRunId']}`，报告 `{item['report']}`"
                for item in self.stages
            ]
            or ["无。"]
        )
        return "\n".join(lines).rstrip() + "\n"


class RunStore:
    def __init__(self, requirements_root: Path | str) -> None:
        self.requirements_root = Path(requirements_root)
        self.requirements_root.mkdir(parents=True, exist_ok=True)

    def create_standalone_container(self, purpose: str) -> Path:
        path = self.requirements_root / f"RUN-{_new_id('R').removeprefix('R-')}-{_slug(purpose)}"
        path.mkdir(parents=True, exist_ok=False)
        ManifestStore(path).save()
        return path

    def start_tool_run(
        self,
        container: Path | str,
        *,
        tool: str,
        workflow_run_id: str | None = None,
        invocation_mode: str = "standalone",
    ) -> ToolRun:
        container = Path(container)
        _assert_under(container, self.requirements_root, label="运行承接目录")
        container.mkdir(parents=True, exist_ok=True)
        run_id = _new_id("TOOLRUN")
        root = container / "runs" / "tools" / _slug(tool) / run_id
        root.mkdir(parents=True, exist_ok=False)
        data = {
            "schemaVersion": "tool-run.v1",
            "toolRunId": run_id,
            "runType": "tool",
            "tool": tool,
            "invocationMode": invocation_mode,
            "workflowRunId": workflow_run_id,
            "status": "running",
            "startedAt": now_iso(),
        }
        run = ToolRun(self, container, tool, run_id, root, workflow_run_id, invocation_mode, data)
        run._write_state()
        run.append_event("tool-run-start", status="running")
        self._index_tool_run(run)
        return run

    def load_tool_run(self, run_dir: Path | str) -> ToolRun:
        root = Path(run_dir)
        state_path = root / "run.yaml"
        if not state_path.is_file():
            raise WorkflowError("INVALID_ARGUMENT", f"工具运行目录缺少 run.yaml：{root}")
        data = yaml.safe_load(state_path.read_text(encoding="utf-8")) or {}
        container = root.parents[3]
        _assert_under(container, self.requirements_root, label="运行承接目录")
        return ToolRun(
            self,
            container,
            str(data.get("tool") or root.parent.name),
            str(data.get("toolRunId") or root.name),
            root,
            data.get("workflowRunId"),
            str(data.get("invocationMode") or "standalone"),
            data,
        )

    def start_workflow_run(self, container: Path | str, *, command: str) -> WorkflowRun:
        container = Path(container)
        _assert_under(container, self.requirements_root, label="运行承接目录")
        container.mkdir(parents=True, exist_ok=True)
        run_id = _new_id("WORKFLOWRUN")
        root = container / "runs" / "workflows" / run_id
        root.mkdir(parents=True, exist_ok=False)
        data = {
            "schemaVersion": "workflow-run.v1",
            "workflowRunId": run_id,
            "runType": "workflow",
            "command": command,
            "status": "running",
            "startedAt": now_iso(),
        }
        run = WorkflowRun(self, container, run_id, root, data)
        run._write_state()
        _write_json(root / "stage-index.json", {"stages": []})
        self._index_workflow_run(run)
        return run

    def _index_tool_run(self, run: ToolRun) -> None:
        store = ManifestStore(run.container)
        data = store.load()
        runs = dict(data.get("runs") or {}) if isinstance(data.get("runs"), dict) else {}
        records = [item for item in (runs.get("tools") or []) if isinstance(item, dict)]
        record = {
            "toolRunId": run.run_id,
            "tool": run.tool,
            "invocationMode": run.invocation_mode,
            "workflowRunId": run.workflow_run_id,
            "status": run.data.get("status"),
            "startedAt": run.data.get("startedAt"),
            "finishedAt": run.data.get("finishedAt"),
            "report": _relative(run.container, run.root / "REPORT.md"),
            "execution": _relative(run.container, run.root / "run.yaml"),
        }
        records = [item for item in records if item.get("toolRunId") != run.run_id]
        records.append(record)
        runs["tools"] = records
        data["runs"] = runs
        store.save()

    def _index_workflow_run(self, run: WorkflowRun) -> None:
        store = ManifestStore(run.container)
        data = store.load()
        runs = dict(data.get("runs") or {}) if isinstance(data.get("runs"), dict) else {}
        records = [item for item in (runs.get("workflows") or []) if isinstance(item, dict)]
        record = {
            "workflowRunId": run.run_id,
            "status": run.data.get("status"),
            "startedAt": run.data.get("startedAt"),
            "finishedAt": run.data.get("finishedAt"),
            "report": _relative(run.container, run.root / "DELIVERY.md"),
            "toolRunIds": [item["toolRunId"] for item in run.stages],
        }
        records = [item for item in records if item.get("workflowRunId") != run.run_id]
        records.append(record)
        runs["workflows"] = records
        data["runs"] = runs
        store.save()


__all__ = ["RunStore", "ToolRun", "WorkflowRun", "TOOL_STATUSES", "WORKFLOW_STATUSES"]
