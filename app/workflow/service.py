from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
import subprocess
import shutil
from typing import Any
from uuid import uuid4

import yaml
from bs4 import BeautifulSoup

from app.assets.models import Asset
from app.assets.store import RequirementStore
from app.code_review.analyzer import analyze_repository
from app.ui_automation.compiler.compile import compile_testcase
from app.prd_analysis.prd_normalize import collect_source, extract_tables, html_to_markdown
from .run_store import ToolRunStore
from . import ui_execution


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
    message: str = ""


class UnifiedWorkflowService:
    """Stable service boundary shared by Agent, CLI, and the wizard."""

    def __init__(self, requirements_root: str | Path) -> None:
        self.requirements_root = Path(requirements_root)

    def run_prd_analysis(self, request: ToolRequest) -> Any:
        requirement_id = request.requirement_id or f"RUN-{uuid4().hex[:12]}"
        title = str(request.inputs.get("title") or "prd-analysis")
        data = dict(request.inputs.get("asset") or {})
        asset_id = str(data.pop("id", "") or f"asset-{uuid4().hex[:10]}")
        asset = Asset(
            id=asset_id,
            type="requirement",
            requirement_id=requirement_id,
            title=title,
            data=data,
        )
        requirement_store = RequirementStore(self.requirements_root)
        requirement_dir = requirement_store.ensure_requirement(requirement_id)
        source_path = request.inputs.get("sourcePath")
        if source_path:
            source = Path(str(source_path))
            if not source.is_file():
                raise FileNotFoundError(f"PRD source does not exist: {source}")
            source_dir = requirement_dir / "source" / "prd"
            source_dir.mkdir(parents=True, exist_ok=True)
            copied = source_dir / source.name
            shutil.copy2(source, copied)
            soup = BeautifulSoup(
                source.read_text(encoding="utf-8", errors="ignore"),
                "lxml",
            )
            normalized = html_to_markdown(soup)
            normalized_path = source_dir / f"{source.stem}.normalized.md"
            normalized_path.write_text(normalized, encoding="utf-8")
            fields, _ = extract_tables(soup)
            source_info = collect_source(soup, copied)
            data.update(
                {
                    "summary": normalized.strip(),
                    "acceptance": data.get("acceptance") or [],
                    "fields": fields,
                    "source": source_info,
                    "normalizedPath": str(normalized_path.relative_to(requirement_dir)).replace("\\", "/"),
                    "analysisStatus": "needs_agent_review",
                }
            )
        asset_path = requirement_store.asset_path(
            requirement_id,
            "requirement",
            f"{_safe_filename(title)}.yaml",
        )
        asset_path.write_text(
            yaml.safe_dump(asset.to_dict(), allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        summary_path = requirement_dir / "requirement" / "summary.md"
        summary_path.write_text(
            "\n".join(
                [
                    f"# {title}",
                    "",
                    "## 解析结果",
                    "",
                    f"- 需求资产：`{asset_id}`",
                    f"- 分析状态：`{data.get('analysisStatus', 'needs_agent_review')}`",
                    f"- 归一化来源：`{data.get('normalizedPath', '未提供')}`",
                    "",
                    "## 摘要",
                    "",
                    str(data.get("summary") or "待 Agent 进行语义分析"),
                    "",
                    "## 说明",
                    "",
                    "本文件由确定性 PRD 解析生成；异常、边界、降级、冲突和量化验收标准仍需 Agent 按 PRD 分析规则审核。",
                    "",
                ]
            ),
            encoding="utf-8",
        )
        manifest_path = requirement_dir / "manifest.yaml"
        manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
        manifest = manifest if isinstance(manifest, dict) else {}
        manifest.setdefault("reqId", requirement_id)
        manifest.setdefault("title", title)
        manifest["assets"] = {
            **(manifest.get("assets") if isinstance(manifest.get("assets"), dict) else {}),
            "requirement": [
                str(asset_path.relative_to(requirement_dir)).replace("\\", "/"),
                str(summary_path.relative_to(requirement_dir)).replace("\\", "/"),
            ],
        }
        manifest_path.write_text(
            yaml.safe_dump(manifest, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        tool_run = ToolRunStore(requirement_dir).create(
            tool="prd-analysis",
            invocation_mode="standalone",
            status="awaiting_review",
            inputs=request.inputs,
            outputs=[str(asset_path.relative_to(requirement_dir)).replace("\\", "/")],
        )
        return ToolAssetResult(asset_id, asset_path, tool_run, "awaiting_review")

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
        requirement_id = request.requirement_id or f"RUN-{uuid4().hex[:12]}"
        title = str(request.inputs.get("title") or "code-review")
        data = dict(request.inputs.get("asset") or {})
        supplied_asset = bool(data)
        repo = Path(str(request.inputs.get("repo") or ""))
        base_branch = str(request.inputs.get("baseBranch") or data.get("baseBranch") or "main")
        change_branch = str(
            request.inputs.get("changeBranch") or data.get("changeBranch") or "HEAD"
        )
        data.setdefault("baseBranch", base_branch)
        data.setdefault("changeBranch", change_branch)
        if not supplied_asset:
            analysis = analyze_repository(
                repo,
                base_branch=base_branch,
                change_branch=change_branch,
            )
            data.update(
                {
                    "changes": analysis["changes"],
                    "affected": [
                        {
                            "entry": symbol,
                            "testcaseIds": [],
                        }
                        for symbol in analysis["symbols"]
                    ],
                    "risks": analysis["risks"],
                    "testSuggestions": analysis["testSuggestions"],
                    "verification": analysis["verification"],
                    "analysisWarnings": analysis["analysisWarnings"],
                }
            )
        else:
            data.setdefault("changes", self._collect_git_changes(repo, base_branch, change_branch))
            data.setdefault("affected", [])
            data.setdefault("risks", [])
            data.setdefault("testSuggestions", [])
        asset_id = str(data.pop("id", "") or f"asset-{uuid4().hex[:10]}")
        asset = Asset(
            id=asset_id,
            type="code_review",
            requirement_id=requirement_id,
            title=title,
            data=data,
        )
        requirement_store = RequirementStore(self.requirements_root)
        requirement_dir = requirement_store.ensure_requirement(requirement_id)
        asset_path = requirement_store.asset_path(
            requirement_id,
            "code_review",
            f"{_safe_filename(title)}.yaml",
        )
        asset_path.write_text(
            yaml.safe_dump(asset.to_dict(), allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        tool_run = ToolRunStore(requirement_dir).create(
            tool="code-review",
            invocation_mode="standalone",
            status="awaiting_review",
            inputs=request.inputs,
            outputs=[str(asset_path.relative_to(requirement_dir)).replace("\\", "/")],
        )
        return ToolAssetResult(asset_id, asset_path, tool_run, "awaiting_review")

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
        testcase = request.inputs.get("testcase")
        if not isinstance(testcase, dict):
            raise ValueError("ui-automation requires inputs.testcase")

        requirement_id = request.requirement_id or f"RUN-{uuid4().hex[:12]}"
        requirement_store = RequirementStore(self.requirements_root)
        requirement_dir = requirement_store.ensure_requirement(requirement_id)
        compiled = compile_testcase(testcase)
        if compiled.case is None:
            raise ValueError("ui-automation compiler did not produce a case")

        case_path = requirement_store.asset_path(
            requirement_id,
            "case",
            f"case-{compiled.caseName}.yaml",
        )
        case_path.write_text(
            yaml.safe_dump(compiled.case, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        compile_report_path = requirement_dir / "automation" / "compile-report.yaml"
        compile_report_path.write_text(
            yaml.safe_dump(
                {
                    "schemaVersion": "compile-report.v1",
                    "testcases": [
                        {
                            "testcaseId": testcase.get("id"),
                            "caseName": compiled.caseName,
                            "casePath": str(case_path.relative_to(requirement_dir)).replace("\\", "/"),
                            "status": "ok" if compiled.ok else "needs-review",
                            "issues": [issue.to_dict() for issue in compiled.issues],
                        }
                    ],
                },
                allow_unicode=True,
                sort_keys=False,
            ),
            encoding="utf-8",
        )
        execute = bool(request.inputs.get("execute"))
        if execute:
            server_entry = (
                Path(__file__).resolve().parents[1]
                / "ui_automation"
                / "packages"
                / "mcp-server"
                / "dist"
                / "src"
                / "index.js"
            )
            if not server_entry.is_file():
                status = "blocked"
                message = f"internal Harness MCP server is not built: {server_entry}"
            else:
                try:
                    outcome = ui_execution.run_ui_automation(
                        requirement_dir,
                        mcp_command="node",
                        mcp_args=[str(server_entry)],
                        mcp_env=request.inputs.get("mcpEnv") or {},
                    )
                    status = outcome.stageStatus
                    message = outcome.message
                except Exception as exc:
                    status = "blocked"
                    message = f"internal Harness execution failed: {exc}"
        else:
            status = "awaiting_review"
            message = "case compiled; execution was not requested"

        tool_run = ToolRunStore(requirement_dir).create(
            tool="ui-automation",
            invocation_mode="standalone",
            status=status,
            inputs=request.inputs,
            outputs=[
                str(case_path.relative_to(requirement_dir)).replace("\\", "/"),
                str(compile_report_path.relative_to(requirement_dir)).replace("\\", "/"),
            ],
        )
        return ToolAssetResult(
            compiled.caseName,
            case_path,
            tool_run,
            status,
            message,
        )

    @staticmethod
    def _not_migrated(tool: str) -> Any:
        raise NotImplementedError(f"{tool} is not migrated yet")

    @staticmethod
    def _collect_git_changes(repo: Path, base_branch: str, change_branch: str) -> list[dict[str, Any]]:
        if not repo.is_dir() or not (repo / ".git").exists():
            return []
        try:
            result = subprocess.run(
                ["git", "-C", str(repo), "diff", "--name-status", f"{base_branch}...{change_branch}"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )
        except OSError:
            return []
        if result.returncode != 0:
            return []
        return [
            {"area": "repository-change", "files": [line.split("\t", 1)[-1]], "logic": "", "business": ""}
            for line in result.stdout.splitlines()
            if line.strip()
        ]


def _safe_filename(value: str) -> str:
    return "".join(char if char.isalnum() or char in "-_" else "-" for char in value).strip("-") or "asset"
