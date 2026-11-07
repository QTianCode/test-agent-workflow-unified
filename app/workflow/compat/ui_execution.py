"""`ui_automation` 阶段的真实执行：装配工作区 → 预检 → 执行 → 回写覆盖矩阵。

**只做编排与记录**：过程明细由 Harness 写进它自己的 ``reports/``（我们不复制）；
本仓库只落两样东西——``coverage/COV-*.yaml``（结果）与 manifest 里的阶段状态。

三段式（跟着它的能力走，不自作主张）：

1. ``dry_run_flow``：结构 + 能力预检，**不执行**。不过就别往下走——省得起了浏览器才发现 case 有问题；
2. ``start_flow``：执行并**直接返回 flow report**（官方语义就是这样，无需轮询）；
3. 结果转 COV：``report.status`` 为 ``passed`` 直接过；``visual_required`` **不自动确认**，
   记为需人工介入；其余按 ``attribution`` 定性后如实记录。

**视觉兜底**：``visual_required`` 表示 Harness 在等人工确认视觉定位。自动提交候选等于
用机器判断冒充人工确认，所以这里只如实上报，把恢复动作交给人。
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping

import yaml

from . import attribution as attribution_module
from . import ui_agent, ui_workspace
from .errors import WorkflowError

COVERAGE_DIRNAME = "coverage"
STATUS_PASSED = "passed"
STATUS_VISUAL_REQUIRED = "visual_required"
STATUS_CANCELLED = "cancelled"


@dataclass
class CaseOutcome:
    """单个 case 的执行结果。

    ``rawReport`` 保留 Harness 的原始 flow report，用于交给
    :func:`attribution.build_result_entry` 生成 COV 条目——COV 的归因、重试、
    证据与脱敏都由那一个函数负责（它已在 23 份真实归档上验证过），
    这里**不再手搓一套映射**，否则就会出现两套归因口径。
    """

    caseName: str
    testcaseId: str
    status: str
    flowRunId: str | None = None
    attribution: str | None = None
    failedStep: dict[str, Any] | None = None
    reportPath: str | None = None
    rawReport: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "caseName": self.caseName,
            "testcaseId": self.testcaseId,
            "status": self.status,
        }
        for key in ("flowRunId", "attribution", "failedStep", "reportPath"):
            value = getattr(self, key)
            if value is not None:
                payload[key] = value
        return payload


@dataclass
class UiRunResult:
    ok: bool
    stageStatus: str  # passed | failed | blocked | skipped
    outcomes: list[CaseOutcome] = field(default_factory=list)
    coveragePath: Path | None = None
    visualPending: list[str] = field(default_factory=list)
    workspace: ui_workspace.UiWorkspace | None = None
    errorCode: str | None = None
    message: str = ""
    details: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "stageStatus": self.stageStatus,
            "outcomes": [item.to_dict() for item in self.outcomes],
            "coveragePath": str(self.coveragePath).replace("\\", "/") if self.coveragePath else None,
            "visualPending": list(self.visualPending),
            "workspace": self.workspace.to_dict() if self.workspace else None,
            "errorCode": self.errorCode,
            "message": self.message,
            "details": dict(self.details),
        }


def testcase_id_for(case_name: str, compiled: dict[str, Any]) -> str:
    """case → TC 号。

    **不能从 case 名猜**：两者没有可推导关系。优先取编译产物里携带的追踪信息
    （编译报告里登记了 ``testcaseId``），取不到就显式失败——写出指向错误用例的
    覆盖记录比不写更糟。
    """
    for key in ("testcaseId", "testcase_id"):
        value = compiled.get(key)
        if isinstance(value, str) and value.startswith("TC-"):
            return value
    raise WorkflowError(
        "CASE_COMPILE_FAILED",
        f"case {case_name!r} 在编译报告里没有对应的 testcaseId，无法建立 case → TC 的追踪；"
        "不能靠 case 名猜一个 TC 号（会写出指向错误用例的覆盖记录）",
        details={
            "caseName": case_name,
            "expectedIn": "automation/compile-report.yaml 的 testcases[].{caseName,testcaseId}",
            "availableKeys": sorted(compiled),
        },
    )


def _testcase_index(req_dir: Path) -> dict[str, str]:
    """case 名 → TC 号，取自**编译报告**。

    编译产物本身不带 `testcaseId`（Harness 的 `CaseDefinitionSchema` 里没有这个字段，
    往 case 里塞会被它丢弃），所以追踪关系挂在编译报告上：
    ``automation/compile-report.yaml`` 的 ``testcases[]`` 同时登记了
    ``testcaseId`` 与 ``caseName``——这是权威的 TC↔case 映射来源。
    """
    report = req_dir / "automation" / "compile-report.yaml"
    if not report.is_file():
        return {}
    payload = yaml.safe_load(report.read_text(encoding="utf-8")) or {}
    index: dict[str, str] = {}
    for item in payload.get("testcases") or []:
        if isinstance(item, dict) and item.get("caseName") and item.get("testcaseId"):
            index[str(item["caseName"])] = str(item["testcaseId"])
    return index


def _compiled_cases(req_dir: Path) -> dict[str, dict[str, Any]]:
    """case 名 → 编译产物内容（带上来自编译报告的 TC 追踪）。"""
    trace = _testcase_index(req_dir)
    mapping: dict[str, dict[str, Any]] = {}
    for path in ui_workspace.find_compiled_cases(req_dir):
        payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        if not isinstance(payload, dict) or not payload.get("name"):
            continue
        name = str(payload["name"])
        if name in trace:
            payload = {**payload, "testcaseId": trace[name]}
        mapping[name] = payload
    return mapping


def _cov_target(req_dir: Path) -> Path:
    """覆盖矩阵的落点：已有就沿用（同一次运行覆盖它），否则新建。"""
    existing = sorted((req_dir / COVERAGE_DIRNAME).glob("COV-*.yaml"))
    if existing:
        return existing[0]
    return req_dir / COVERAGE_DIRNAME / "COV-900.yaml"


def _cov_id(path: Path) -> str:
    import re

    match = re.match(r"^(COV-\d+)", path.stem)
    return match.group(1) if match else "COV-900"


INPUTS_FILENAME = "inputs.yaml"
# `<key>Env: VAR_NAME` 形式：密钥只放在环境变量里，需求目录不落明文
ENV_SUFFIX = "Env"


@dataclass
class InputResolution:
    """各 case 的输入值，以及"还缺什么"。"""

    inputs: dict[str, dict[str, str]] = field(default_factory=dict)
    missing: list[dict[str, Any]] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.missing

    def to_dict(self) -> dict[str, Any]:
        return {
            "inputs": self.inputs,
            "missing": list(self.missing),
            "warnings": list(self.warnings),
            "source": str(inputs_path(Path("."))),
        }


def inputs_path(req_dir: Path | str) -> Path:
    """输入文件的位置：``<REQ_DIR>/ui-automation/inputs.yaml``。

    放在工作区里而不是需求根：它属于"怎么跑这一次"，与资产无关；
    而且 ``ui-automation/`` 已被 gitignore，天然不入库。
    """
    return Path(req_dir) / ui_workspace.WORKSPACE_DIRNAME / INPUTS_FILENAME


def _split_overrides(overrides: list[str] | None) -> tuple[dict[str, str], dict[str, dict[str, str]]]:
    """拆解 CLI 覆盖：``key=value`` 作用于所有 case；``case.key=value`` 只作用于该 case。"""
    shared: dict[str, str] = {}
    per_case: dict[str, dict[str, str]] = {}
    for item in overrides or []:
        if "=" not in item:
            raise WorkflowError(
                "INVALID_ARGUMENT",
                f"--input 需要 KEY=VALUE 形式，收到 {item!r}",
                suggested_actions=["--input phone=13800000000", "--input tc-9001.phone=13800000000"],
            )
        key, _, value = item.partition("=")
        key = key.strip()
        if "." in key:
            case_name, _, field_name = key.partition(".")
            per_case.setdefault(case_name.strip(), {})[field_name.strip()] = value
        else:
            shared[key] = value
    return shared, per_case


def _resolve_env_indirection(values: dict[str, Any], environ: Mapping[str, str], warnings: list[str]) -> dict[str, str]:
    """把 ``passwordEnv: MY_VAR`` 解析成 ``password=<环境变量的值>``。

    密钥不写进文件——文件可能被误提交，而环境变量不会。
    """
    resolved: dict[str, str] = {}
    for key, value in values.items():
        if key.endswith(ENV_SUFFIX) and len(key) > len(ENV_SUFFIX):
            field_name = key[: -len(ENV_SUFFIX)]
            var = str(value or "").strip()
            actual = environ.get(var) if var else None
            if actual:
                resolved[field_name] = actual
            else:
                warnings.append(f"环境变量 {var or '(未指定)'} 未设置，{field_name} 未解析")
            continue
        resolved[key] = str(value)
    return resolved


def resolve_inputs(
    req_dir: Path | str,
    *,
    case_names: list[str],
    required: dict[str, list[str]] | None = None,
    overrides: list[str] | None = None,
    environ: Mapping[str, str] | None = None,
) -> InputResolution:
    """按「文件默认值 → 文件按 case → CLI 覆盖」的顺序合并输入，并报告仍缺什么。

    缺输入**不补默认值**：用错的账号跑出来的"通过"毫无意义，必须停下来问。
    """
    req_dir = Path(req_dir)
    environ = environ if environ is not None else os.environ
    warnings: list[str] = []
    file_path = inputs_path(req_dir)
    payload: dict[str, Any] = {}
    if file_path.is_file():
        try:
            payload = yaml.safe_load(file_path.read_text(encoding="utf-8")) or {}
        except yaml.YAMLError as exc:
            raise WorkflowError(
                "INVALID_ARGUMENT",
                f"输入文件解析失败：{file_path}",
                details={"path": str(file_path), "error": str(exc)},
            ) from exc
    if not isinstance(payload, dict):
        payload = {}

    shared_defaults = _resolve_env_indirection(
        payload.get("defaults") or {}, environ, warnings
    )
    per_case_file = payload.get("cases") if isinstance(payload.get("cases"), dict) else {}

    shared_cli, per_case_cli = _split_overrides(overrides)

    inputs: dict[str, dict[str, str]] = {}
    for name in case_names:
        values: dict[str, str] = dict(shared_defaults)
        case_file = per_case_file.get(name)
        if isinstance(case_file, dict):
            values.update(_resolve_env_indirection(case_file, environ, warnings))
        values.update(shared_cli)
        values.update(per_case_cli.get(name, {}))
        inputs[name] = values

    missing: list[dict[str, Any]] = []
    for name in case_names:
        needed = [item for item in (required or {}).get(name, []) if item not in inputs[name]]
        if needed:
            missing.append({"caseName": name, "requiredInputs": needed})

    return InputResolution(inputs=inputs, missing=missing, warnings=warnings)


def ui_agent_settings(
    repo_root: Path | str | None = None,
    config_path: Path | str | None = None,
) -> dict[str, Any]:
    """读 ``config.yaml`` 的 ``uiAutoAgent`` 接入点。"""
    from . import doctor

    root = Path(repo_root) if repo_root is not None else _repo_root()
    path = Path(config_path) if config_path is not None else root / "config.yaml"
    ok, data, error = doctor._load_config(path)
    internal = (data or {}).get("uiAutomation") if ok and isinstance(data, dict) else None
    if isinstance(internal, dict) and internal.get("mode") == "internal":
        entry = root / "app" / "ui_automation" / "packages" / "mcp-server" / "dist" / "src" / "index.js"
        return {
            "configured": entry.is_file(),
            "mode": "internal",
            "command": "node",
            "args": [str(entry)],
            "env": {},
            "workspaceRoot": None,
            "configPath": str(path),
            "error": error if not ok else None,
        }

    section = (data or {}).get("uiAutoAgent") if ok and isinstance(data, dict) else None
    section = section if isinstance(section, dict) else {}
    mcp = section.get("mcp") if isinstance(section.get("mcp"), dict) else {}

    args = [str(item) for item in (mcp.get("args") or [])]
    env = {str(key): str(value) for key, value in (mcp.get("env") or {}).items()}
    return {
        "configured": bool(args),
        "mode": section.get("mode"),
        "command": str(mcp.get("command") or "node"),
        "args": args,
        "env": env,
        "workspaceRoot": section.get("workspaceRoot"),
        "configPath": str(path),
        "error": error if not ok else None,
    }


def _repo_root() -> Path:
    from . import ROOT

    return ROOT


def compiled_case_inputs(req_dir: Path | str) -> tuple[list[str], dict[str, list[str]]]:
    """编译产物清单，以及每个 case 声明的必需输入。

    供编排器在真正执行前判断"输入够不够"——缺输入要停在**起浏览器之前**，
    不是跑到一半才发现。
    """
    compiled = _compiled_cases(Path(req_dir))
    names = sorted(compiled)
    required = {
        name: [str(item.get("name")) for item in (payload.get("requiredInputs") or []) if isinstance(item, dict) and item.get("name")]
        for name, payload in compiled.items()
    }
    return names, required


def run_ui_automation(
    req_dir: Path | str,
    *,
    ui_agent_home: Path | str | None = None,
    mcp_command: str = "node",
    mcp_args: list[str] | None = None,
    mcp_env: dict[str, str] | None = None,
    inputs: dict[str, dict[str, str]] | None = None,
    timeout_s: float = 600.0,
    event_sink: Any | None = None,
) -> UiRunResult:
    """执行本需求全部编译产物，并把结果写成覆盖矩阵。

    ``inputs`` 按 case 名提供输入（如登录手机号）。缺输入不会伪造一个默认值——
    直接报错，因为用错的账号跑出来的"通过"毫无意义。
    """
    req_dir = Path(req_dir)
    if mcp_args is None:
        raise WorkflowError(
            "UI_AUTO_AGENT_NOT_CONFIGURED",
            "未提供 ui-auto-agent MCP server 启动参数（config.yaml 的 uiAutoAgent.mcp.args）",
        )

    workspace = ui_workspace.build_workspace(req_dir, ui_agent_home=ui_agent_home)
    if not workspace.caseNames:
        return UiRunResult(
            ok=False,
            stageStatus="blocked",
            workspace=workspace,
            errorCode="AGENT_STAGE_REQUIRED",
            message="没有可执行的编译产物（automation/case-*.yaml）；请先运行 workflow compile",
        )

    compiled = _compiled_cases(req_dir)
    # TC 映射先全部解析好：缺一个就直接失败，不要跑到一半才发现记录写不出来
    tc_ids = {name: testcase_id_for(name, compiled.get(name, {})) for name in workspace.caseNames}

    env = dict(workspace.env)
    env.update(mcp_env or {})

    session = ui_agent.McpSession(
        command=mcp_command,
        args=list(mcp_args),
        env=env,
        timeout_s=timeout_s,
        event_sink=event_sink,
    )
    outcomes: list[CaseOutcome] = []
    visual_pending: list[str] = []

    with session:
        if session.call("get_capabilities").ok is False:
            # 能力探测失败不阻断：它只说明后端能力未就绪，真正执行时会给出准确错误
            pass

        for name in workspace.caseNames:
            case_inputs = (inputs or {}).get(name)
            if case_inputs is None:
                required = [item.get("name") for item in (compiled.get(name, {}).get("requiredInputs") or [])]
                if required:
                    return UiRunResult(
                        ok=False,
                        stageStatus="blocked",
                        workspace=workspace,
                        outcomes=outcomes,
                        errorCode="INVALID_ARGUMENT",
                        message=f"case {name} 需要输入 {required}，未提供；用错账号跑出来的通过没有意义",
                        details={"caseName": name, "requiredInputs": required},
                    )
                case_inputs = {}

            precheck = session.call("dry_run_flow", {"case_name": name, "source": "case"})
            if not precheck.ok:
                outcomes.append(
                    CaseOutcome(caseName=name, testcaseId=tc_ids[name], status="blocked", attribution="locator")
                )
                return UiRunResult(
                    ok=False,
                    stageStatus="failed",
                    outcomes=outcomes,
                    workspace=workspace,
                    errorCode="CASE_COMPILE_FAILED",
                    message=f"case {name} 预检未通过：{precheck.error_message}",
                )

            result = session.call("start_flow", {"case_name": name, "source": "case", "inputs": case_inputs})
            if not result.ok:
                return UiRunResult(
                    ok=False,
                    stageStatus="blocked",
                    outcomes=outcomes,
                    workspace=workspace,
                    errorCode="MCP_CALL_FAILED",
                    message=f"case {name} 执行调用失败：{result.error_message}",
                )

            report = result.payload if isinstance(result.payload, dict) else {}
            outcomes.append(_outcome_from_report(name, tc_ids[name], report))
            if report.get("status") == STATUS_VISUAL_REQUIRED:
                visual_pending.append(name)

    coverage_path = _write_coverage(req_dir, outcomes, workspace)
    stage_status = _stage_status(outcomes, visual_pending)

    return UiRunResult(
        ok=stage_status == STATUS_PASSED,
        stageStatus=stage_status,
        outcomes=outcomes,
        coveragePath=coverage_path,
        visualPending=visual_pending,
        workspace=workspace,
        errorCode=None if stage_status == STATUS_PASSED else "UI_RUN_FAILED",
        message="" if stage_status == STATUS_PASSED else _failure_message(outcomes, visual_pending),
        details={"coveragePath": str(coverage_path)},
    )


def _outcome_from_report(case_name: str, testcase_id: str, report: dict[str, Any]) -> CaseOutcome:
    status = str(report.get("status") or "failed")
    failure = report.get("failureSummary") if isinstance(report.get("failureSummary"), dict) else {}
    decision = attribution_module.attribute(provided=failure.get("attribution"), code=failure.get("code"))
    return CaseOutcome(
        caseName=case_name,
        testcaseId=testcase_id,
        status=status,
        flowRunId=report.get("flowRunId"),
        attribution=decision.attribution if status != STATUS_PASSED else None,
        failedStep={"id": failure.get("stepId"), "title": failure.get("title"), "code": failure.get("code")}
        if failure
        else None,
        reportPath=f"reports/{report.get('flowRunId')}" if report.get("flowRunId") else None,
        rawReport=report,
    )


def _stage_status(outcomes: list[CaseOutcome], visual_pending: list[str]) -> str:
    if visual_pending:
        # 等人工确认不是失败，也不是通过——必须单独一档，否则会被误读
        return "blocked"
    if outcomes and all(item.status == STATUS_PASSED for item in outcomes):
        return STATUS_PASSED
    if any(item.status == STATUS_CANCELLED for item in outcomes):
        return "blocked"
    return "failed"


def _failure_message(outcomes: list[CaseOutcome], visual_pending: list[str]) -> str:
    if visual_pending:
        return (
            "有 case 停在视觉定位待确认（visual_required）：Harness 在等人工确认候选，"
            "本编排器**不会**自动提交候选。请用 get_visual_request 查看待确认信息，"
            "人工确认后调 resume_flow 继续"
        )
    failed = [item for item in outcomes if item.status != STATUS_PASSED]
    summary = "、".join(f"{item.testcaseId}({item.attribution or 'unknown'})" for item in failed)
    return f"{len(failed)} 个用例未通过：{summary}；归因与证据见覆盖矩阵"


def _write_coverage(req_dir: Path, outcomes: list[CaseOutcome], workspace: ui_workspace.UiWorkspace) -> Path:
    """把执行结果写成 COV。

    条目一律由 :func:`attribution.build_result_entry` 生成：归因镜像、重试记录、
    证据引用与**脱敏**都在那一个函数里，且已在真实归档上验证过。
    这里手搓映射就等于造出第二套口径——同一份失败会被两个报告说成两件事。
    """
    target = _cov_target(req_dir)
    results = [
        attribution_module.build_result_entry(
            testcase_id=item.testcaseId,
            case_name=item.caseName,
            run_id=item.flowRunId or "unknown",
            status="passed" if item.status == STATUS_PASSED else ("skipped" if item.status == "skipped" else "failed"),
            report=item.rawReport,
        )
        for item in outcomes
    ]

    payload = {"schemaVersion": "testassets.v1", "id": _cov_id(target), "results": results}
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return target


__all__ = [
    "COVERAGE_DIRNAME",
    "INPUTS_FILENAME",
    "CaseOutcome",
    "InputResolution",
    "UiRunResult",
    "STATUS_VISUAL_REQUIRED",
    "compiled_case_inputs",
    "inputs_path",
    "resolve_inputs",
    "run_ui_automation",
    "testcase_id_for",
    "ui_agent_settings",
]
