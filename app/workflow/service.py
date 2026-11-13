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
from app.code_review.analyzer import collect_impact_evidence
from app.code_review.repo_prepare import prepare_repo, resolve_base, resolve_commits, resolve_head
from app.testcase_generation.generator import generate_cases
from app.completeness_review.analyzer import collect_evidence
from app.ui_automation.compiler.compile import compile_testcase
from app.ui_automation.compiler.errors import CompileError
from app.prd_analysis.prd_normalize import collect_source, extract_tables, html_to_markdown
from app.prd_analysis.semantic_assets import build_semantic_assets
from app.prd_analysis.evidence_pack import build_evidence_pack
from .run_store import ToolRunStore
from .requirement_ids import requirement_id_for_new_request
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


# 资产类型 → manifest.assets 的键名。沿用旧 manifest 的键，
# 这样 ``workflow status`` / ``workflow report`` / DELIVERY.md 都能直接读到。
MANIFEST_ASSET_KEYS: dict[str, str] = {
    "requirement": "requirement",
    "ui_inventory": "requirement",
    "testcase": "testcases",
    "code_review": "impact",
    "completeness_review": "review",
    "review": "review",
    "case": "automation",
    "coverage": "coverage",
}


def register_manifest_assets(
    requirement_dir: Path,
    asset_type: str,
    relative_paths: list[str],
    *,
    requirement_id: str = "",
    title: str = "",
) -> None:
    """把产物路径登记进 ``manifest.yaml`` 的 ``assets``，幂等且不覆盖其它类型。

    旧编排层（status/report/DELIVERY）只认 manifest 里的资产清单；
    只写文件不登记，新管线产物在旧编排层里就等于不存在。
    """
    key = MANIFEST_ASSET_KEYS.get(asset_type)
    if key is None:
        return
    manifest_path = requirement_dir / "manifest.yaml"
    payload: dict[str, Any] = {}
    if manifest_path.is_file():
        try:
            loaded = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
        except yaml.YAMLError:
            loaded = None
        payload = loaded if isinstance(loaded, dict) else {}
    if requirement_id:
        payload.setdefault("reqId", requirement_id)
    if title:
        payload.setdefault("title", title)
    assets = payload.get("assets") if isinstance(payload.get("assets"), dict) else {}
    assets = dict(assets)
    existing = [str(item) for item in (assets.get(key) or [])]
    for path in relative_paths:
        if path not in existing:
            existing.append(path)
    assets[key] = existing
    payload["assets"] = assets
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(
        yaml.safe_dump(payload, allow_unicode=True, sort_keys=False),
        encoding="utf-8",
    )


def _testcase_draft_summary(cases: list[dict[str, Any]]) -> str:
    """工具② 的汇总骨架：只给章节与提示，内容由 Agent 撰写。"""
    lines = [
        "<!-- DRAFT：代码生成的用例汇总骨架，不是交付物。 -->",
        "# 测试用例设计汇总（DRAFT 骨架）",
        "",
        f"> 用例 {len(cases)} 条｜来源必须是已审核通过的需求验收标准",
        "> 终稿请写到 `testcase/测试用例设计汇总.md`；本文件不提交、不交付。",
        "",
        "## 场景矩阵",
        "",
        "<!-- 归纳要求：按 场景类型｜具体场景｜PRD 是否已提供｜风险等级 列表；"
        "正常/异常/边界/降级四类都要过一遍。 -->",
        "",
        "（待撰写）",
        "",
        "## REQ→TC 追踪",
        "",
        "<!-- 归纳要求：逐条列出 验收条目 → 用例 ID；未覆盖的验收条目必须显式标出。 -->",
        "",
        "（待撰写）",
        "",
        "## 覆盖统计",
        "",
        "<!-- 归纳要求：用例总数、负向+边界占比、验收覆盖率、待确认项。 -->",
        "",
        "（待撰写）",
        "",
        "## 用例清单",
        "",
    ]
    for case in cases:
        lines.append(
            f"- `{case.get('id')}` {case.get('title')}"
            f"（{case.get('scenarioType')}，{case.get('priority')}）"
        )
    lines.append("")
    return "\n".join(lines)


def _review_draft_summary(asset: dict[str, Any]) -> str:
    """工具④ 的汇总骨架：给检索证据与章节提示，判定由 Agent 填写。"""
    evidence = [item for item in asset.get("searchEvidence") or [] if isinstance(item, dict)]
    lines = [
        "<!-- DRAFT：代码生成的评审证据骨架，不是交付物。 -->",
        "# 代码完成度评审汇总（DRAFT 骨架）",
        "",
        f"> 待评审用例 {len(asset.get('testcaseIds') or [])} 条"
        f"｜检索到候选位置的用例 {sum(1 for item in evidence if item.get('hits'))} 条",
        "> 终稿请写到 `review/完成度评审汇总.md`；本文件不提交、不交付。",
        "",
        "## 结论分布",
        "",
        "<!-- 归纳要求：pass=通过 / risk=有风险 / gap=能力缺失 / not-covered=未覆盖，给出数量。 -->",
        "",
        "（待撰写）",
        "",
        "## TC→代码路径追踪",
        "",
        "| 用例 | 检索词 | 候选代码位置 |",
        "|---|---|---|",
    ]
    for item in evidence:
        hits = "<br>".join(item.get("hits") or []) or "—"
        terms = "、".join(item.get("terms") or []) or "—"
        lines.append(f'| {item.get("testcaseId")} | {terms} | {hits} |')
    lines += [
        "",
        "## 逻辑问题与缺口",
        "",
        "<!-- 归纳要求：逐条给出 verdict、严重级别、问题描述与证据（静态推断/已验证）。 -->",
        "",
        "（待撰写）",
        "",
        "## 补充测试建议",
        "",
        "<!-- 归纳要求：每条建议含场景、原因、优先级与 status: proposed；不直接生成 TC。 -->",
        "",
        "（待撰写）",
        "",
        "## 风险画像",
        "",
        "<!-- 归纳要求：四维风险 + 风险分 + 评分依据。 -->",
        "",
        "（待撰写）",
        "",
        "## 待确认项",
        "",
        "（待撰写）",
        "",
        "## 校验结论",
        "",
        "（待撰写）",
        "",
    ]
    return "\n".join(lines)


def _impact_draft_summary(asset: dict[str, Any]) -> str:
    """工具③ 的汇总骨架：给差异证据与章节提示，影响判断由 Agent 填写。"""
    files = [item for item in asset.get("diffEvidence") or [] if isinstance(item, dict)]
    lines = [
        "<!-- DRAFT：代码生成的变更证据骨架，不是交付物。 -->",
        "# 代码评审汇总（DRAFT 骨架）",
        "",
        f'> 基准 `{asset.get("baseBranch")}` → 变更 `{asset.get("changeBranch")}`'
        f'｜变更文件 {len(files)} 个',
        "> 终稿请写到 `review/代码评审汇总.md`；本文件不提交、不交付。",
        "",
        "## 变更范围",
        "",
        "<!-- 归纳要求：按 area 归类文件，说明改了什么逻辑、影响哪条业务。 -->",
        "",
        "| 文件 | 新增行 | 删除行 | 受影响符号 |",
        "|---|---|---|---|",
    ]
    for item in files:
        symbols = "、".join(
            entry.get("symbol", "")
            for entry in item.get("changedSymbols") or []
            if isinstance(entry, dict)
        ) or "—"
        lines.append(
            f'| {item.get("file")} | {len(item.get("added") or [])} |'
            f' {len(item.get("removed") or [])} | {symbols} |'
        )
    lines += [
        "",
        "## 调用链与受影响入口",
        "",
        "<!-- 归纳要求：列出真实业务入口（不是函数名），联动用例时填 testcaseIds。 -->",
        "",
        "（待撰写）",
        "",
        "## 风险",
        "",
        "<!-- 归纳要求：风险须具体到触发条件与后果，禁止使用“订单链路变化”这类模板话术。 -->",
        "",
        "（待撰写）",
        "",
        "## 测试建议",
        "",
        "<!-- 归纳要求：每条建议对应一个可验证场景，能直接落成用例。 -->",
        "",
        "（待撰写）",
        "",
        "## 证据与待确认",
        "",
        f'- 校验方式：{asset.get("verification")}',
        '- 未执行运行验证时不得声称已验证。',
        "",
    ]
    return "\n".join(lines)


def _authoring_status(requirements_root: Path, requirement_id: str) -> str:
    manifest = Path(requirements_root) / requirement_id / "manifest.yaml"
    if not manifest.is_file():
        return ""
    payload = yaml.safe_load(manifest.read_text(encoding="utf-8")) or {}
    if not isinstance(payload, dict):
        return ""
    fidelity = payload.get("fidelity")
    fidelity = fidelity if isinstance(fidelity, dict) else {}
    return str(fidelity.get("analysisStatus") or "")


class UnifiedWorkflowService:
    """Stable service boundary shared by Agent, CLI, and the wizard."""

    def __init__(self, requirements_root: str | Path) -> None:
        self.requirements_root = Path(requirements_root)

    def run_prd_analysis(self, request: ToolRequest) -> Any:
        requirement_id = requirement_id_for_new_request(
            request.requirement_id,
            requirements_root=self.requirements_root,
        )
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
        if not source_path and (requirement_dir / "source" / "prd.pages.yaml").is_file():
            build_semantic_assets(requirement_dir)
            build_evidence_pack(requirement_dir)
            generated_paths = [
                str(path.relative_to(requirement_dir)).replace("\\", "/")
                for path in (requirement_dir / "requirement").glob("*.yaml")
            ]
            draft_dir = requirement_dir / "requirement" / ".draft"
            generated_paths.extend(
                str(path.relative_to(requirement_dir)).replace("\\", "/")
                for path in sorted(draft_dir.glob("*"))
                if path.is_file()
            )
            first_asset = next((path for path in (requirement_dir / "requirement").glob("*.yaml")), None)
            if first_asset is None:
                raise ValueError("semantic asset generation produced no requirement asset")
            first_payload = yaml.safe_load(first_asset.read_text(encoding="utf-8")) or {}
            tool_run = ToolRunStore(requirement_dir).create(
                tool="prd-analysis",
                invocation_mode="standalone",
                status="awaiting_review",
                inputs=request.inputs,
                outputs=generated_paths,
            )
            return ToolAssetResult(
                str(first_payload.get("id") or first_asset.stem),
                first_asset,
                tool_run,
                "awaiting_review",
                "DRAFT evidence pack generated; write requirement/需求分析汇总.md "
                "and set analysisStatus=agent_authored before validating",
            )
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
        register_manifest_assets(
            requirement_dir,
            "requirement",
            [
                str(asset_path.relative_to(requirement_dir)).replace("\\", "/"),
                str(summary_path.relative_to(requirement_dir)).replace("\\", "/"),
            ],
            requirement_id=requirement_id,
            title=title,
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
        if _authoring_status(self.requirements_root, requirement_id) == "draft":
            raise ValueError(
                f"{requirement_id} 的需求分析仍为 draft：请先按 prd-analysis SKILL 完成 "
                "requirement/需求分析汇总.md，并把 analysisStatus 改为 agent_authored"
            )
        title = str(request.inputs.get("title") or "generated-testcase")
        data = dict(request.inputs.get("asset") or {})
        generated_cases = []
        if not data and request.inputs.get("requirementAsset"):
            generated_cases = generate_cases(dict(request.inputs["requirementAsset"]))
            data = generated_cases[0] if generated_cases else {}
        if generated_cases:
            requirement_store = RequirementStore(self.requirements_root)
            requirement_dir = requirement_store.ensure_requirement(requirement_id)
            written_paths: list[str] = []
            for generated in generated_cases:
                generated_title = str(generated.get("title") or title)
                generated_path = requirement_store.asset_path(
                    requirement_id,
                    "testcase",
                    f"{_safe_filename(generated_title)}.yaml",
                )
                generated_path.write_text(
                    yaml.safe_dump(generated, allow_unicode=True, sort_keys=False),
                    encoding="utf-8",
                )
                written_paths.append(
                    str(generated_path.relative_to(requirement_dir)).replace("\\", "/")
                )
            draft_dir = requirement_dir / "testcase" / ".draft"
            draft_dir.mkdir(parents=True, exist_ok=True)
            summary_path = draft_dir / "测试用例设计汇总.draft.md"
            summary_path.write_text(
                _testcase_draft_summary(generated_cases), encoding="utf-8"
            )
            register_manifest_assets(
                requirement_dir,
                "testcase",
                written_paths,
                requirement_id=requirement_id,
                title=title,
            )
            tool_run = ToolRunStore(requirement_dir).create(
                tool="testcase-generation",
                invocation_mode="standalone",
                status="awaiting_review",
                inputs=request.inputs,
                outputs=written_paths + [
                    str(summary_path.relative_to(requirement_dir)).replace("\\", "/")
                ],
            )
            first = generated_cases[0]
            return ToolAssetResult(
                str(first["id"]),
                requirement_store.asset_path(
                    requirement_id,
                    "testcase",
                    f"{_safe_filename(str(first.get('title') or title))}.yaml",
                ),
                tool_run,
                "awaiting_review",
                "CASE DRAFT generated; fill steps/expected/expectedResult, set "
                "analysisStatus=agent_authored, and write testcase/测试用例设计汇总.md",
            )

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
        register_manifest_assets(
            requirement_dir,
            "testcase",
            [str(asset_path.relative_to(requirement_dir)).replace("\\", "/")],
            requirement_id=requirement_id,
            title=title,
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
        prepared = prepare_repo(
            str(request.inputs.get("repo") or ""),
            fetch=bool(request.inputs.get("fetch", True)),
            full=bool(request.inputs.get("full", False)),
            cache_dir=request.inputs.get("cacheDir"),
            size_threshold_mb=int(request.inputs.get("sizeThresholdMb") or 150),
        )
        prep_meta = prepared.get("meta") or {}
        prep_warnings = list(prep_meta.get("warnings") or [])
        repo = Path(str(prepared.get("path") or ""))
        base_requested = str(
            request.inputs.get("baseBranch") or data.get("baseBranch") or "auto"
        )
        base_warnings: list[str] = []
        try:
            base_branch, base_warnings = resolve_base(repo, base_requested)
        except ValueError as exc:
            base_branch = base_requested
            base_warnings.append(str(exc))
        head_requested = str(
            request.inputs.get("changeBranch") or data.get("changeBranch") or "HEAD"
        )
        try:
            change_branch, head_warnings = resolve_head(repo, head_requested)
        except ValueError as exc:
            change_branch = head_requested
            head_warnings = [str(exc)]
        base_warnings.extend(head_warnings)
        commits = resolve_commits(repo, base_branch, change_branch)
        data.setdefault("baseBranch", base_branch)
        data.setdefault("changeBranch", head_requested)
        data["baseRef"] = base_branch
        data["changeRef"] = change_branch
        data.update({key: value for key, value in prep_meta.items() if key != "warnings"})
        data.update(commits)
        if not supplied_asset:
            evidence = collect_impact_evidence(
                repo,
                base_branch=base_branch,
                change_branch=change_branch,
            )
            data.update(
                {
                    "diffEvidence": evidence["files"],
                    "changes": [],
                    "affected": [],
                    "risks": [],
                    "testSuggestions": [],
                    "verification": evidence["verification"],
                    "analysisWarnings": prep_warnings + base_warnings + evidence["warnings"],
                    "summary": "",
                    "analysisStatus": "draft",
                    "pendingAgent": [
                        "changes",
                        "affected",
                        "risks",
                        "testSuggestions",
                        "summary",
                    ],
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
        draft_dir = requirement_dir / "review" / ".draft"
        draft_dir.mkdir(parents=True, exist_ok=True)
        draft_path = draft_dir / "代码评审汇总.draft.md"
        draft_path.write_text(_impact_draft_summary(asset.to_dict()), encoding="utf-8")
        register_manifest_assets(
            requirement_dir,
            "code_review",
            [str(asset_path.relative_to(requirement_dir)).replace("\\", "/")],
            requirement_id=requirement_id,
            title=title,
        )
        tool_run = ToolRunStore(requirement_dir).create(
            tool="code-review",
            invocation_mode="standalone",
            status="awaiting_review",
            inputs=request.inputs,
            outputs=[
                str(asset_path.relative_to(requirement_dir)).replace("\\", "/"),
                str(draft_path.relative_to(requirement_dir)).replace("\\", "/"),
            ],
        )
        return ToolAssetResult(
            asset_id,
            asset_path,
            tool_run,
            "awaiting_review",
            "IMPACT DRAFT generated; fill changes/affected/risks/testSuggestions, set "
            "analysisStatus=agent_authored, and write review/代码评审汇总.md",
        )

    def run_completeness_review(self, request: ToolRequest) -> Any:
        requirement_id = request.requirement_id or f"RUN-{uuid4().hex[:12]}"
        title = str(request.inputs.get("title") or "completeness-review")
        data = dict(request.inputs.get("asset") or {})
        if not data and request.inputs.get("testcases") is not None:
            testcases = [
                item
                for item in request.inputs.get("testcases") or []
                if isinstance(item, dict)
            ]
            evidence = collect_evidence(
                request.inputs.get("repo") or ".", testcases
            )
            data = {
                "verification": evidence["verification"],
                "searchEvidence": evidence["evidence"],
                "testcaseIds": [
                    str(item.get("id")) for item in testcases if item.get("id")
                ],
                "findings": [],
                "supplementalTestSuggestions": [],
                "summary": "",
                "analysisStatus": "draft",
                "pendingAgent": [
                    "findings",
                    "risk",
                    "supplementalTestSuggestions",
                    "summary",
                ],
            }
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
        draft_dir = requirement_dir / "review" / ".draft"
        draft_dir.mkdir(parents=True, exist_ok=True)
        draft_path = draft_dir / "完成度评审汇总.draft.md"
        draft_path.write_text(
            _review_draft_summary(asset.to_dict()), encoding="utf-8"
        )
        register_manifest_assets(
            requirement_dir,
            "completeness_review",
            [str(asset_path.relative_to(requirement_dir)).replace("\\", "/")],
            requirement_id=requirement_id,
            title=title,
        )
        tool_run = ToolRunStore(requirement_dir).create(
            tool="completeness-review",
            invocation_mode="standalone",
            status="awaiting_review",
            inputs=request.inputs,
            outputs=[
                str(asset_path.relative_to(requirement_dir)).replace("\\", "/"),
                str(draft_path.relative_to(requirement_dir)).replace("\\", "/"),
            ],
        )
        return ToolAssetResult(
            asset_id,
            asset_path,
            tool_run,
            "awaiting_review",
            "REVIEW DRAFT generated; fill findings/risk/suggestions, set "
            "analysisStatus=agent_authored, and write review/完成度评审汇总.md",
        )

    def run_ui_automation(self, request: ToolRequest) -> Any:
        testcase = request.inputs.get("testcase")
        if not isinstance(testcase, dict):
            raise ValueError("ui-automation requires inputs.testcase")

        requirement_id = request.requirement_id or f"RUN-{uuid4().hex[:12]}"
        requirement_store = RequirementStore(self.requirements_root)
        requirement_dir = requirement_store.ensure_requirement(requirement_id)
        testcase_id = str(testcase.get("id") or "unknown")
        report_path = requirement_dir / "automation" / "compile-report.yaml"
        report_path.parent.mkdir(parents=True, exist_ok=True)
        try:
            compiled = compile_testcase(testcase)
        except CompileError as exc:
            previous = yaml.safe_load(report_path.read_text(encoding="utf-8")) if report_path.is_file() else None
            entries = [
                item
                for item in (previous or {}).get("testcases") or []
                if isinstance(item, dict) and str(item.get("testcaseId")) != testcase_id
            ]
            entries.append(
                {
                    "testcaseId": testcase_id,
                    "caseName": None,
                    "casePath": None,
                    "status": "blocked",
                    "issues": [{"code": "CASE_COMPILE_FAILED", "message": str(exc)}],
                }
            )
            report_path.write_text(
                yaml.safe_dump(
                    {
                        "schemaVersion": "compile-report.v1",
                        "testcases": sorted(entries, key=lambda item: str(item.get("testcaseId"))),
                    },
                    allow_unicode=True,
                    sort_keys=False,
                ),
                encoding="utf-8",
            )
            tool_run = ToolRunStore(requirement_dir).create(
                tool="ui-automation",
                invocation_mode="standalone",
                status="blocked",
                inputs=request.inputs,
                outputs=[str(report_path.relative_to(requirement_dir)).replace("\\", "/")],
            )
            register_manifest_assets(
                requirement_dir,
                "case",
                [str(report_path.relative_to(requirement_dir)).replace("\\", "/")],
                requirement_id=requirement_id,
            )
            return ToolAssetResult(
                testcase_id,
                report_path,
                tool_run,
                "blocked",
                "离线编译失败：nl locator 无法写入静态 case，需先用 Harness 在真实页面定位并回填语义 locator 后重编译",
            )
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
        compile_report_path = report_path
        previous = yaml.safe_load(compile_report_path.read_text(encoding="utf-8")) if compile_report_path.is_file() else None
        entries = [
            item
            for item in (previous or {}).get("testcases") or []
            if isinstance(item, dict) and str(item.get("testcaseId")) != testcase_id
        ]
        entries.append(
            {
                "testcaseId": testcase_id,
                "caseName": compiled.caseName,
                "casePath": str(case_path.relative_to(requirement_dir)).replace("\\", "/"),
                "status": "ok" if compiled.ok else "needs-review",
                "issues": [issue.to_dict() for issue in compiled.issues],
            }
        )
        compile_report_path.write_text(
            yaml.safe_dump(
                {
                    "schemaVersion": "compile-report.v1",
                    "testcases": sorted(entries, key=lambda item: str(item.get("testcaseId"))),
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
            if compiled.ok:
                message = "case compiled; execution was not requested"
            else:
                message = (
                    "case compiled with issues (needs-review); resolve locators on a live "
                    "page before claiming automation coverage"
                )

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
        register_manifest_assets(
            requirement_dir,
            "case",
            [
                str(case_path.relative_to(requirement_dir)).replace("\\", "/"),
                str(compile_report_path.relative_to(requirement_dir)).replace("\\", "/"),
            ],
            requirement_id=requirement_id,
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
