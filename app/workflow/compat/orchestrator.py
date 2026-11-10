"""最小编排器：状态查询 + 可执行阶段推进 + 审核门禁 + 恢复/局部重跑。

四条硬规则（都来自实测，不是推测）：

1. **只执行有确定性实现的阶段**：``source_check`` 与 ``compile``。
   ``prd_analysis`` / ``testcase_generation`` 是纯 SKILL（对应工具目录 0 个 .py），
   编排器**只观测**产物与门禁结论，绝不假装执行过。
2. **不伪造成功**：``ui_automation`` / ``coverage`` 需要 MCP/Harness。
   离线模式记为 ``skipped(offline_mode)``；非离线且能力缺失记为
   ``blocked(UI_AUTO_AGENT_NOT_CONFIGURED)``。**两者都不写 ``passed``**。
3. **审核门禁绑定版本**：``prd_analysis`` / ``testcase_generation`` 走完必须停下（退出码 4），
   ``approve`` 必须携带当时的产物指纹；指纹对不上即视为失效。
4. **status 只读**：``status()`` 不写任何文件；旧 manifest 没有 ``run`` 时返回 ``not_started``。
"""

from __future__ import annotations

import importlib.util
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

from . import ROOT
from . import approval as approval_module
from . import compiler_bridge
from . import ui_execution, fingerprints, stages as stages_module
from . import run_store as run_store_module
from .errors import (
    EXIT_AWAITING_REVIEW,
    EXIT_BLOCKED,
    EXIT_FAILED,
    EXIT_OK,
    WorkflowError,
)
from .manifest_store import (
    OUTCOME_REUSED,
    OUTCOME_WORKED,
    REUSABLE,
    STAGE_BLOCKED,
    STAGE_FAILED,
    STAGE_NOT_STARTED,
    STAGE_PASSED,
    STAGE_RUNNING,
    STAGE_SKIPPED,
    ManifestStore,
    affected_stages,
    evaluate_reuse,
)

# ── run 级状态（比阶段状态多了 completed / not_started）────────────────────────
RUN_NOT_STARTED = "not_started"
RUN_RUNNING = "running"
RUN_AWAITING_REVIEW = "awaiting_review"
RUN_BLOCKED = "blocked"
RUN_FAILED = "failed"
RUN_PARTIAL = "partial"
RUN_COMPLETED = "completed"

# 需要外部能力的阶段在离线模式下的跳过原因
SKIP_OFFLINE = "offline_mode"
SKIP_OPTIONAL = "optional_not_requested"

# 资产前缀 → 拥有它的阶段（供 rerun --asset 定位）
ASSET_STAGE = {
    "REQ-": "prd_analysis",
    "UI-": "prd_analysis",
    "TC-": "testcase_generation",
    "IMP-": "code_review",
    "REV-": "completeness_review",
    "COV-": "coverage",
}

# 各阶段输入指纹里要参与的 Skill/Prompt 版本标记
SKILL_MARKERS: dict[str, str] = {
    "prd_analysis": "agent/skills/prd-analysis/SKILL.md",
    "testcase_generation": "agent/skills/testcase-generation/SKILL.md",
    "code_review": "agent/skills/code-review/SKILL.md",
    "completeness_review": "agent/skills/completeness-review/SKILL.md",
    "ui_automation": "agent/skills/ui-automation/SKILL.md",
    "coverage": "agent/skills/ui-automation/SKILL.md",
}


def new_run_id() -> str:
    """生成 runId。

    秒级时间戳**不够**：同秒内连续发起两次 `run` 会得到同一个 ID，runId 就失去
    "区分不同轮次"的意义（实测踩到过）。加一小段随机后缀，可读性与唯一性兼顾。
    """
    stamp = datetime.now(timezone(timedelta(hours=8))).strftime("%Y%m%d-%H%M%S")
    return f"RUN-{stamp}-{secrets.token_hex(2)}"


# ── 只读状态 ──────────────────────────────────────────────────────────────────


def next_action(
    *, run_status: str, current_stage: str | None, req_dir: str
) -> dict[str, str]:
    """给出下一条可执行命令。**统一为对象 ``{command, reason}``**。

    原返工计划里 Task 2 写成字符串、Task 3 断言 ``["command"]``，两处自相矛盾；
    这里统一成对象，理由也顺带带上——只给命令不说明为什么，用户仍不知道该不该执行。
    """
    if run_status == RUN_NOT_STARTED:
        return {"command": f"workflow run {req_dir}", "reason": "该需求尚未开始编排"}
    if run_status == RUN_RUNNING:
        return {"command": f"workflow resume {req_dir}", "reason": "上次运行未结束（可能被中断）"}
    if run_status == RUN_AWAITING_REVIEW:
        stage = current_stage or "<STAGE>"
        return {
            "command": f"workflow approve {req_dir} --stage {stage}",
            "reason": f"阶段 {stage} 已产出，等待人工审核（也可用 reject 说明问题）",
        }
    if run_status == RUN_FAILED:
        return {"command": f"workflow resume {req_dir}", "reason": "存在失败阶段，需修复后恢复"}
    if run_status == RUN_BLOCKED:
        return {
            "command": "workflow doctor",
            "reason": "存在环境/配置阻断（如未配置 ui-auto-agent），先看 doctor 结论",
        }
    return {"command": f"workflow report {req_dir}", "reason": "本地产物已就绪，可生成总报告"}


def current_output_hash(req_dir: Path | str, stage_name: str) -> str | None:
    """该阶段**当前**产物的指纹；没有产物时返回 None。"""
    outputs = stage_outputs(stage_name, req_dir)
    return fingerprints.output_fingerprint(outputs) if outputs else None


def empty_status(req_dir_label: str = ".") -> dict[str, Any]:
    """没有任何运行状态时的 status 骨架。

    单独抽出来是为了让"离线的 Demo 生成器"和"真实目录的 status"共用同一种形状——
    否则两个生产者渲染同一份 DELIVERY.md 时会逐渐分叉。
    """
    return {
        "command": "status",
        "reqDir": req_dir_label.replace("\\", "/"),
        "run": {
            "status": RUN_NOT_STARTED,
            "runId": None,
            "currentStage": None,
            "startedAt": None,
            "updatedAt": None,
        },
        "stages": {},
        "approvals": [],
        "failures": [],
        "needsReapproval": {},
        "nextAction": next_action(run_status=RUN_NOT_STARTED, current_stage=None, req_dir=req_dir_label),
        "ok": True,
    }


def status(req_dir: Path | str) -> dict[str, Any]:
    """只读地汇报当前状态；**不修改任何文件**。"""
    req_dir = Path(req_dir)
    store = ManifestStore(req_dir)
    run = store.run()
    run_status = str(run.get("status") or RUN_NOT_STARTED)
    current = run.get("currentStage")
    current_stage = current if isinstance(current, str) else None

    # 必须带上当前产物指纹：否则每条审核记录都会被判成 unverified，
    # "已批准且产物未变"也会被误报成待重新审核。
    hashes = {name: current_output_hash(req_dir, name) for name in stages_module.BY_NAME}

    label = str(req_dir).replace("\\", "/")
    return {
        "command": "status",
        "reqDir": label,
        "run": {
            "status": run_status,
            "runId": run.get("runId"),
            "currentStage": current_stage,
            "startedAt": run.get("startedAt"),
            "updatedAt": run.get("updatedAt"),
        },
        "stages": store.stages(),
        "approvals": store.approvals(),
        "failures": store.failures(),
        "needsReapproval": approval_module.needs_reapproval(store, current_output_hashes=hashes),
        "nextAction": next_action(run_status=run_status, current_stage=current_stage, req_dir=label),
        "ok": run_status not in (RUN_FAILED, RUN_BLOCKED),
    }


# ── 产物指纹与观测 ────────────────────────────────────────────────────────────


def _glob(req_dir: Path, patterns: Iterable[str]) -> list[Path]:
    found: list[Path] = []
    for pattern in patterns:
        found.extend(sorted(path for path in req_dir.glob(pattern) if path.is_file() or path.is_dir()))
    return found


def _skill_hash(marker: str | None) -> str | None:
    if not marker:
        return None
    return fingerprints.file_sha256(ROOT / marker)


def _tree_sha256_any(
    req_dir: Path,
    dirnames: tuple[str, ...],
    *,
    includes: tuple[str, ...],
) -> str:
    """对同名多目录（新/旧约定）求指纹：存在的目录全部参与，都不存在时按首个目录记缺失。"""
    found = [name for name in dirnames if (req_dir / name).exists()]
    if not found:
        return fingerprints.tree_sha256(req_dir / dirnames[0], includes=includes)
    return "|".join(
        fingerprints.tree_sha256(req_dir / name, includes=includes) for name in found
    )


def stage_input_hash(
    stage_name: str,
    req_dir: Path,
    *,
    config: dict[str, Any] | None = None,
    compiler_version: str | None = None,
) -> str:
    """阶段输入指纹：源文件 / 上游产物 / Skill 版本 / 编译器版本 / 配置（去密钥）。"""
    req_dir = Path(req_dir)
    parts: dict[str, str | None] = {}

    if stage_name == "source_check":
        parts["source"] = fingerprints.tree_sha256(req_dir / "source")
    elif stage_name == "prd_analysis":
        parts["source"] = fingerprints.tree_sha256(req_dir / "source")
    elif stage_name == "testcase_generation":
        parts["requirement"] = fingerprints.tree_sha256(
            req_dir / "requirement", includes=("*.yaml", "*.md")
        )
    elif stage_name == "compile":
        parts["testcases"] = _tree_sha256_any(
            req_dir, ("testcases", "testcase"), includes=("*.yaml", "*.md")
        )
        parts["compilerVersion"] = compiler_version
    elif stage_name in ("ui_automation", "coverage"):
        parts["automation"] = fingerprints.tree_sha256(
            req_dir / "automation",
            includes=("case-*.yaml", "cases/case-*.yaml", "cases/*.yaml"),
        )
        parts["config"] = fingerprints.config_fingerprint(config)
    elif stage_name in ("code_review", "completeness_review"):
        parts["testcases"] = _tree_sha256_any(
            req_dir, ("testcases", "testcase"), includes=("*.yaml", "*.md")
        )

    parts["skill"] = _skill_hash(SKILL_MARKERS.get(stage_name))
    return fingerprints.input_fingerprint(parts)["hash"]


def stage_outputs(stage_name: str, req_dir: Path) -> list[Path]:
    stage = stages_module.BY_NAME.get(stage_name)
    if stage is None:
        return []
    return _glob(Path(req_dir), stage.outputs)


def artifact_state(stage_name: str, req_dir: Path) -> dict[str, Any]:
    """观测阶段产物是否齐备。用于 ``agent`` 阶段（编排器不执行它们）。"""
    req_dir = Path(req_dir)
    outputs = stage_outputs(stage_name, req_dir)
    detail: dict[str, Any] = {"outputs": [path.name for path in outputs]}

    if stage_name == "prd_analysis":
        # 需求分析的"通过"不看文件数量，看质量门禁结论——产物齐备但门禁 blocking 仍然不算完成。
        gate = _evaluate_prd_gate(req_dir)
        detail["gate"] = gate
        if gate is not None:
            return {"present": bool(outputs) and gate.get("status") == "ready", "detail": detail}
        return {"present": bool(outputs), "detail": detail}

    return {"present": bool(outputs), "detail": detail}


_prd_gate_cache: Any = None


def _load_prd_gate() -> Any:
    global _prd_gate_cache
    if _prd_gate_cache is not None:
        return _prd_gate_cache
    path = ROOT / "app" / "prd_analysis" / "prd_gate.py"
    if not path.exists():
        return None
    spec = importlib.util.spec_from_file_location("workflow_prd_gate", path)
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
    except Exception:  # noqa: BLE001 - 门禁不可用时降级为"仅看产物"
        return None
    _prd_gate_cache = module
    return module


def _evaluate_prd_gate(req_dir: Path) -> dict[str, Any] | None:
    gate = _load_prd_gate()
    if gate is None:
        return None
    try:
        result = gate.evaluate_requirement_dir(req_dir)
    except Exception:  # noqa: BLE001
        return None
    return {
        "status": result.get("status"),
        "blocking": result.get("blocking"),
        "issues": [issue.get("kind") for issue in (result.get("issues") or [])],
        "metrics": result.get("metrics"),
    }


def _load_config_safe() -> dict[str, Any]:
    """读取 config.yaml（只用于指纹，密钥会被剔除）。缺失或损坏时返回空。"""
    import yaml

    path = ROOT / "config.yaml"
    if not path.exists():
        return {}
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}
    return payload if isinstance(payload, dict) else {}


def ui_capability_available() -> tuple[bool, dict[str, Any]]:
    """复用 doctor 的判断，而不是另写一套能力检测（两套迟早分叉）。"""
    from . import doctor as doctor_module

    report = doctor_module.evaluate(doctor_module.default_env())
    available = "ui_automation" in (report.get("availableCapabilities") or [])
    return available, report


# ── 阶段执行器 ────────────────────────────────────────────────────────────────


def _run_source_check(req_dir: Path) -> dict[str, Any]:
    source_dir = req_dir / "source"
    files = [path for path in source_dir.rglob("*") if path.is_file()] if source_dir.is_dir() else []
    if not files:
        return {
            "status": STAGE_BLOCKED,
            "error": {
                "code": "SOURCE_MISSING",
                "message": f"source/ 下没有任何源文件：{source_dir}",
            },
            "details": {"sourceDir": str(source_dir)},
        }
    return {"status": STAGE_PASSED, "details": {"fileCount": len(files)}}


def _run_compile(req_dir: Path, *, base_url: str | None) -> dict[str, Any]:
    compiler = compiler_bridge.load_compiler()
    report = compiler.compile.compile_directory(req_dir, base_url=base_url, write=True)
    if report["failed"]:
        return {
            "status": STAGE_FAILED,
            "error": {
                "code": "CASE_COMPILE_FAILED",
                "message": f"{len(report['failed'])} 条用例编译失败",
            },
            "warnings": report["needsReview"],
            "details": report,
        }
    status = STAGE_PASSED
    return {"status": status, "warnings": report["needsReview"], "details": report}


EXECUTORS: dict[str, Callable[..., dict[str, Any]]] = {
    "source_check": lambda req_dir, **_: _run_source_check(req_dir),
    "compile": lambda req_dir, *, base_url=None, **_: _run_compile(req_dir, base_url=base_url),
}


def _block_stage(store: ManifestStore, name: str, input_hash: str, *, code: str, message: str) -> None:
    """把阶段标记为阻断并留痕。阻断 ≠ 失败，但同样**不写 passed**。"""
    store.set_stage(
        name,
        status=STAGE_BLOCKED,
        inputHash=input_hash,
        error={"code": code, "message": message},
    )
    store.record_failure(stage=name, code=code, message=message)


# ── 主推进引擎 ────────────────────────────────────────────────────────────────


@dataclass
class AdvanceOptions:
    offline: bool = False
    auto_approve: bool = False
    base_url: str | None = None
    resume: bool = False
    only_stages: tuple[str, ...] | None = None
    # CLI 输入覆盖（`key=value` 或 `case.key=value`）；文件默认值在 ui_execution 里合并
    inputs: tuple[str, ...] | None = None
    # 回填到结果里的命令名：结果对象是 status 的骨架，command 必须反映真实调用
    command: str = "run"


def _execute_external_stage(
    req_dir: Path | str,
    name: str,
    options: "AdvanceOptions",
    *,
    event_sink: Any | None = None,
) -> tuple[str, str | None, str, dict[str, Any]] | None:
    """执行 ``ui_automation`` 阶段；返回 ``None`` 表示该阶段不由这里负责执行。

    返回 ``(阶段状态, 错误码, 说明, 附加字段)``。执行与记录都交给
    :mod:`workflow.ui_execution`——编排器**不重复实现归因或 COV 落盘**，
    否则同一条失败会有两套口径。
    """
    if name != "ui_automation":
        return None

    settings = ui_execution.ui_agent_settings()
    if not settings["configured"]:
        return (
            STAGE_BLOCKED,
            "UI_AUTO_AGENT_NOT_CONFIGURED",
            f"config.yaml 的 uiAutoAgent.mcp.args 为空（{settings['configPath']}）",
            {},
        )

    case_names, required = ui_execution.compiled_case_inputs(req_dir)
    resolution = ui_execution.resolve_inputs(
        req_dir,
        case_names=case_names,
        required=required,
        overrides=list(options.inputs) if options.inputs else None,
    )
    if not resolution.ok:
        missing = "、".join(f"{item['caseName']}: {','.join(item['requiredInputs'])}" for item in resolution.missing)
        return (
            STAGE_BLOCKED,
            "INVALID_ARGUMENT",
            f"缺少 case 输入（{missing}）；用错账号跑出来的通过没有意义，请先用 --input 或 "
            f"{ui_execution.inputs_path(req_dir)} 提供",
            {"missingInputs": resolution.missing},
        )

    outcome = ui_execution.run_ui_automation(
        req_dir,
        ui_agent_home=settings["workspaceRoot"],
        mcp_command=settings["command"],
        mcp_args=settings["args"],
        mcp_env=settings["env"],
        inputs=resolution.inputs,
        event_sink=event_sink,
    )
    details: dict[str, Any] = {
        "caseOutcomes": [item.to_dict() for item in outcome.outcomes],
    }
    if outcome.coveragePath:
        details["coveragePath"] = str(outcome.coveragePath).replace("\\", "/")
    if resolution.warnings:
        details["inputWarnings"] = list(resolution.warnings)

    if outcome.stageStatus == STAGE_PASSED:
        return (STAGE_PASSED, None, "", details)
    if outcome.visualPending:
        # 等人工确认：既不是失败也不是通过，必须单独一档
        return (
            STAGE_BLOCKED,
            "UI_VISUAL_CONFIRMATION_REQUIRED",
            outcome.message,
            {**details, "visualPending": list(outcome.visualPending)},
        )
    if outcome.stageStatus == "blocked":
        return (STAGE_BLOCKED, outcome.errorCode or "UI_RUN_FAILED", outcome.message, details)
    return (STAGE_FAILED, outcome.errorCode or "UI_RUN_FAILED", outcome.message, details)


def advance(req_dir: Path | str, options: AdvanceOptions | None = None) -> dict[str, Any]:
    """推进黄金路径，直到：完成 / 遇到审核门禁 / 遇到阻断 / 遇到需要 Agent 的阶段。"""
    options = options or AdvanceOptions()
    req_dir = Path(req_dir)
    store = ManifestStore(req_dir)
    run_store = run_store_module.RunStore(req_dir.parent)
    config = _load_config_safe()
    compiler_version = compiler_bridge.load_compiler().COMPILER_VERSION

    run = store.run()
    run_id = run.get("runId") if options.resume and run.get("runId") else new_run_id()
    workflow_run = run_store.start_workflow_run(
        req_dir,
        command=options.command,
    )
    tool_runs: dict[str, run_store_module.ToolRun] = {}
    store.mark_run(runId=run_id, status=RUN_RUNNING, toolVersion=compiler_version)
    store.append_history({"event": "run-start", "runId": run_id, "resume": options.resume})

    pending: list[str] = list(options.only_stages) if options.only_stages else list(
        stages_module.GOLDEN_PATH
    )

    executed: list[str] = []
    reused: list[str] = []
    skipped: list[str] = []
    approvals_needed: list[str] = []
    failures: list[str] = []
    ui_available: bool | None = None

    result_status = RUN_COMPLETED
    current_stage: str | None = None

    for name in pending:
        stage = stages_module.BY_NAME.get(name)
        if stage is None:
            continue
        current_stage = name
        tool_run = run_store.start_tool_run(
            req_dir,
            tool=name,
            workflow_run_id=workflow_run.run_id,
            invocation_mode="orchestrated",
        )
        tool_runs[name] = tool_run
        tool_run.record_input({"stage": name, "command": options.command, "resume": options.resume})

        # 先读"上一次的状态"再决定要做什么。
        # 绝不能先把状态写成 running 再读——那样 evaluate_reuse 永远看到 running，
        # 阶段就永远不会被复用，"resume 复用未变化阶段"会静默失效。
        state = store.stage(name)

        input_hash = stage_input_hash(
            name, req_dir, config=config, compiler_version=compiler_version
        )
        outputs = stage_outputs(name, req_dir)
        output_hash = fingerprints.output_fingerprint(outputs) if outputs else None

        # 被显式指定为重跑目标时，强制放弃复用
        if options.only_stages and name in options.only_stages:
            state = {**state, "status": STAGE_NOT_STARTED}

        decision = evaluate_reuse(
            state,
            current_input_hash=input_hash,
            current_output_hash=output_hash,
            outputs_present=bool(outputs),
        )

        if decision == REUSABLE:
            tool_run.data.update({"executionMode": "reused", "reusedFrom": state.get("runId")})
            tool_run._write_state()
            store.set_stage(
                name,
                status=STAGE_PASSED,
                outcome=OUTCOME_REUSED,
                inputHash=input_hash,
                outputHash=output_hash,
                reused=True,
            )
            reused.append(name)
        else:
            tool_run.data.update({"executionMode": "executed"})
            tool_run._write_state()
            store.set_stage(name, status=STAGE_RUNNING)
            # ── 外部能力阶段：离线跳过 / 未配置阻断 / 未接入执行链路，三种都不写 passed ──
            if stage.kind == stages_module.KIND_EXTERNAL:
                if options.offline:
                    store.set_stage(
                        name,
                        status=STAGE_SKIPPED,
                        inputHash=input_hash,
                        skipReason=SKIP_OFFLINE,
                        note="离线模式不调用外部能力；需要 ui-auto-agent MCP 才能真实执行",
                    )
                    skipped.append(name)
                    continue

                if ui_available is None:
                    ui_available, _report = ui_capability_available()

                if not ui_available:
                    _block_stage(
                        store,
                        name,
                        input_hash,
                        code="UI_AUTO_AGENT_NOT_CONFIGURED",
                        message="未配置 ui-auto-agent，无法执行 UI 自动化；不得把模拟结果当作真实执行",
                    )
                    failures.append(name)
                    result_status = RUN_BLOCKED
                    break

                # 能力可用：走真实执行链路。执行细节与记录由 ui_execution 负责，
                # 这里只决定阶段状态——编排器不重复实现归因或 COV 落盘。
                decision = _execute_external_stage(
                    req_dir,
                    name,
                    options,
                    event_sink=tool_run.append_mcp_call,
                )
                if decision is None:
                    # coverage：观测 ui_automation 写出的覆盖矩阵，不重复执行
                    if stage_outputs(name, req_dir):
                        store.set_stage(
                            name,
                            status=STAGE_PASSED,
                            outcome=OUTCOME_WORKED,
                            inputHash=input_hash,
                            outputHash=current_output_hash(req_dir, name),
                            observedFrom="ui_automation",
                        )
                        executed.append(name)
                    else:
                        _block_stage(
                            store,
                            name,
                            input_hash,
                            code="UI_RUN_FAILED",
                            message="覆盖矩阵尚未生成：请先让 ui_automation 阶段完成真实执行",
                        )
                        failures.append(name)
                        result_status = RUN_BLOCKED
                        break
                    continue

                decided_status, decided_code, decided_message, decided_fields = decision
                if decided_status == STAGE_PASSED:
                    store.set_stage(
                        name,
                        status=STAGE_PASSED,
                        outcome=OUTCOME_WORKED,
                        inputHash=input_hash,
                        outputHash=current_output_hash(req_dir, name),
                        executed=True,
                        **decided_fields,
                    )
                    executed.append(name)
                    continue

                if decided_status == STAGE_BLOCKED:
                    _block_stage(
                        store,
                        name,
                        input_hash,
                        code=decided_code or "UI_RUN_FAILED",
                        message=decided_message,
                    )
                    if decided_fields:
                        store.set_stage(name, **decided_fields)
                    failures.append(name)
                    result_status = RUN_BLOCKED
                    break

                # 真实执行跑过但用例没过：阶段失败，结果已落进覆盖矩阵
                store.set_stage(
                    name,
                    status=STAGE_FAILED,
                    outcome=OUTCOME_WORKED,
                    inputHash=input_hash,
                    outputHash=current_output_hash(req_dir, name),
                    error={"code": decided_code or "UI_RUN_FAILED", "message": decided_message},
                    **decided_fields,
                )
                store.record_failure(stage=name, code=decided_code or "UI_RUN_FAILED", message=decided_message)
                failures.append(name)
                result_status = RUN_FAILED
                break

            # ── 可执行阶段：真执行 ──
            if stage.kind == stages_module.KIND_EXECUTABLE:
                outcome = EXECUTORS[name](req_dir, base_url=options.base_url)
            else:
                # ── agent 阶段：只观测，不执行 ──
                observed = artifact_state(name, req_dir)
                if observed["present"]:
                    outcome = {"status": STAGE_PASSED, "observed": True, "details": observed["detail"]}
                else:
                    store.set_stage(
                        name,
                        status=STAGE_BLOCKED,
                        outcome=OUTCOME_WORKED,  # 观测本身是编排器做的工作，算一次尝试
                        inputHash=input_hash,
                        error={
                            "code": "AGENT_STAGE_REQUIRED",
                            "message": f"阶段 {name}（{stage.title}）没有确定性实现，需由 Agent/人工按 SKILL 完成",
                        },
                        guidance=stage.guidance,
                    )
                    store.record_failure(
                        stage=name,
                        code="AGENT_STAGE_REQUIRED",
                        message=f"{stage.title} 需由 Agent/人工完成",
                        details={"guidance": stage.guidance},
                    )
                    failures.append(name)
                    result_status = RUN_BLOCKED
                    break

            if outcome["status"] != STAGE_PASSED:
                store.set_stage(
                    name,
                    status=outcome["status"],
                    outcome=OUTCOME_WORKED,  # 真的执行过了（哪怕失败），如实计数
                    inputHash=input_hash,
                    error=outcome.get("error"),
                )
                store.record_failure(
                    stage=name,
                    code=(outcome.get("error") or {}).get("code", "STAGE_FAILED"),
                    message=(outcome.get("error") or {}).get("message", f"{name} 执行失败"),
                )
                failures.append(name)
                # blocked 与 failed 是两回事：前者是"条件不具备"，后者是"做了但没做成"。
                # 混为一谈会让退出码从 3 变成 1，用户按错误的线索去排障。
                result_status = RUN_BLOCKED if outcome["status"] == STAGE_BLOCKED else RUN_FAILED
                break

            new_outputs = stage_outputs(name, req_dir)
            new_hash = fingerprints.output_fingerprint(new_outputs) if new_outputs else None
            store.set_stage(
                name,
                status=STAGE_PASSED,
                outcome=OUTCOME_WORKED,
                inputHash=input_hash,
                outputHash=new_hash,
                reused=False,
            )
            if outcome.get("observed"):
                store.append_history({"event": "stage-observed", "stage": name})
            executed.append(name)

            if outcome.get("warnings"):
                store.set_stage(name, warnings=list(outcome["warnings"]))

        # ── 审核门禁 ──
        if name in stages_module.APPROVAL_GATES:
            current_output_hash = store.stage(name).get("outputHash")
            if options.auto_approve:
                approval_module.approve(
                    store,
                    name,
                    output_hash=current_output_hash,
                    reviewer="auto",
                    comment="--auto-approve 显式启用",
                    source=approval_module.SOURCE_AUTO,
                )
            elif not approval_module.is_approved(
                store, name, current_output_hash=current_output_hash
            ):
                store.set_stage(name, status=STAGE_PASSED)
                store.mark_run(runId=run_id, status=RUN_AWAITING_REVIEW, currentStage=name)
                store.append_history({"event": "awaiting-review", "stage": name})
                store.save()
                for stage_name, stage_run in tool_runs.items():
                    state = store.stage(stage_name)
                    tool_status = str(state.get("status") or "failed")
                    if tool_status == "awaiting_review":
                        tool_status = "awaiting_review"
                    elif tool_status not in run_store_module.TOOL_STATUSES:
                        tool_status = "failed"
                    stage_run.finalize(status=tool_status, outputs=[str(path.relative_to(req_dir)).replace("\\", "/") for path in stage_outputs(stage_name, req_dir)])
                    workflow_run.attach_tool_run(stage=stage_name, tool_run=stage_run)
                workflow_run.finalize(status="awaiting_review")
                payload = status(req_dir)
                payload["command"] = options.command
                payload.update(
                    {
                        "runId": run_id,
                        "executed": executed,
                        "reused": reused,
                        "skipped": skipped,
                        "approvalsNeeded": [name],
                        "failures": failures,
                        "exitCode": EXIT_AWAITING_REVIEW,
                    }
                )
                return payload

    final_status = result_status
    if failures:
        final_status = RUN_BLOCKED if result_status == RUN_BLOCKED else RUN_FAILED
    elif skipped:
        final_status = RUN_PARTIAL

    store.mark_run(runId=run_id, status=final_status, currentStage=current_stage)
    store.append_history({"event": "run-finish", "runId": run_id, "status": final_status})
    store.save()

    for stage_name, stage_run in tool_runs.items():
        state = store.stage(stage_name)
        tool_status = str(state.get("status") or "failed")
        if tool_status not in run_store_module.TOOL_STATUSES - {"running"}:
            tool_status = "failed"
        stage_run.finalize(
            status=tool_status,
            outputs=[str(path.relative_to(req_dir)).replace("\\", "/") for path in stage_outputs(stage_name, req_dir)],
            errors=[state["error"]] if state.get("error") else [],
            warnings=state.get("warnings") or [],
        )
        workflow_run.attach_tool_run(stage=stage_name, tool_run=stage_run)
    workflow_status = "completed" if final_status == RUN_COMPLETED else final_status
    if workflow_status not in run_store_module.WORKFLOW_STATUSES - {"running"}:
        workflow_status = "failed"
    workflow_run.finalize(status=workflow_status)

    payload = status(req_dir)
    payload["command"] = options.command
    payload.update(
        {
            "runId": run_id,
            "executed": executed,
            "reused": reused,
            "skipped": skipped,
            "approvalsNeeded": approvals_needed,
            "failures": failures,
            "exitCode": EXIT_OK if not failures else (EXIT_BLOCKED if final_status == RUN_BLOCKED else EXIT_FAILED),
        }
    )
    return payload


def run(req_dir: Path | str, **kwargs: Any) -> dict[str, Any]:
    return advance(req_dir, AdvanceOptions(resume=False, command="run", **kwargs))


def resume(req_dir: Path | str, **kwargs: Any) -> dict[str, Any]:
    return advance(req_dir, AdvanceOptions(resume=True, command="resume", **kwargs))


def rerun(
    req_dir: Path | str,
    *,
    asset: str | None = None,
    stage: str | None = None,
    failed: bool = False,
    offline: bool = False,
    auto_approve: bool = False,
    base_url: str | None = None,
    inputs: tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """只重跑受影响的范围，其余阶段继续复用。"""
    req_dir = Path(req_dir)
    store = ManifestStore(req_dir)

    provided = [item for item in (asset, stage) if item] + (["failed"] if failed else [])
    if len(provided) != 1:
        raise WorkflowError(
            "INVALID_ARGUMENT",
            "rerun 需要且只需要一个范围：--asset <ID> / --stage <STAGE> / --failed",
            details={"provided": provided},
        )

    if asset:
        prefix = next((item for item in ASSET_STAGE if asset.startswith(item)), None)
        if prefix is None:
            raise WorkflowError(
                "INVALID_ARGUMENT",
                f"无法由资产 ID 判断所属阶段：{asset}（支持前缀：{', '.join(ASSET_STAGE)}）",
            )
        origin = ASSET_STAGE[prefix]
    elif stage:
        if stage not in stages_module.BY_NAME:
            raise WorkflowError(
                "INVALID_ARGUMENT",
                f"未知阶段：{stage}（可用：{', '.join(stages_module.BY_NAME)}）",
            )
        origin = stage
    else:
        failed_stages = [
            name
            for name, state in store.stages().items()
            if isinstance(state, dict) and state.get("status") in (STAGE_FAILED, STAGE_BLOCKED)
        ]
        if not failed_stages:
            raise WorkflowError(
                "INVALID_ARGUMENT",
                "没有失败或阻断的阶段可重跑",
                suggested_actions=["workflow status <REQ_DIR>"],
            )
        origin = failed_stages[0]

    targets = affected_stages(origin, stages_module.DEPENDENCIES)
    targets = [name for name in stages_module.GOLDEN_PATH if name in targets]

    # 只把目标阶段复位；未受影响的阶段继续复用（这正是"局部重跑"的意义）
    for name in targets:
        store.set_stage(name, status=STAGE_NOT_STARTED, rerunRequested=True)
    store.append_history({"event": "rerun", "origin": origin, "targets": targets})
    store.save()

    payload = advance(
        req_dir,
        AdvanceOptions(
            offline=offline,
            auto_approve=auto_approve,
            base_url=base_url,
            inputs=inputs,
            resume=True,
            only_stages=tuple(targets),
            command="rerun",
        ),
    )
    payload["rerun"] = {"origin": origin, "targets": targets}
    return payload


__all__ = [
    "ASSET_STAGE",
    "AdvanceOptions",
    "RUN_AWAITING_REVIEW",
    "RUN_BLOCKED",
    "RUN_COMPLETED",
    "RUN_FAILED",
    "RUN_NOT_STARTED",
    "RUN_PARTIAL",
    "RUN_RUNNING",
    "SKIP_OFFLINE",
    "advance",
    "artifact_state",
    "current_output_hash",
    "empty_status",
    "new_run_id",
    "next_action",
    "rerun",
    "resume",
    "run",
    "stage_input_hash",
    "stage_outputs",
    "status",
    "ui_capability_available",
]
