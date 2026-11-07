"""命令转发层。

CLI 解析完参数后统一走 :func:`dispatch`；本模块负责把命令映射到具体实现，
并保证任何路径上的失败都以 :class:`~workflow.errors.WorkflowError` 抛出，
由 CLI 统一转成退出码 + 结构化错误。

已实现的命令在本文件登记；尚未实现的命令显式抛出 ``NOT_IMPLEMENTED``，
不做“假装成功”的返回。
"""

from __future__ import annotations

import importlib.util
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from . import ROOT
from . import approval as approval_module
from . import compiler_bridge
from . import demo as demo_module
from . import doctor as doctor_module
from . import fingerprints
from . import orchestrator as orchestrator_module
from . import report as report_module
from . import run_store as run_store_module
from . import stages as stages_module
from .errors import EXIT_BLOCKED, EXIT_FAILED, EXIT_OK, WorkflowError
from .manifest_store import ManifestStore
from .output import Reporter


def _redact_cli_arguments(arguments: dict[str, Any]) -> dict[str, Any]:
    """保留 CLI 参数形状但不把 KEY=VALUE 中的值写入需求目录。"""
    sensitive_keys = {"password", "token", "secret", "apikey", "api_key", "authorization", "input"}
    result: dict[str, Any] = {}
    for key, value in arguments.items():
        if key.lower() in sensitive_keys:
            if isinstance(value, list):
                result[key] = [str(item).split("=", 1)[0] + "=[REDACTED]" for item in value]
            else:
                result[key] = "[REDACTED]"
        else:
            result[key] = value
    return result


@dataclass
class CommandContext:
    """命令执行上下文：只带参数、输出器和可选的依赖注入点。"""

    command: str
    args: Any
    reporter: Reporter
    repo_root: Path = ROOT


def _load_root_validate():
    """加载根级 validate.py（与 1-prd-analysis/tests 的加载方式保持一致）。"""
    path = ROOT / "validate.py"
    spec = importlib.util.spec_from_file_location("workflow_root_validate", path)
    if spec is None or spec.loader is None:
        raise WorkflowError(
            "PYTHON_DEPENDENCY_MISSING",
            "无法加载根级 validate.py，schema 校验不可用。",
            details={"path": str(path)},
        )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def require_req_dir(raw: str) -> Path:
    """校验需求目录存在；不存在时给出可执行的下一步，而不是裸 FileNotFoundError。"""
    if not raw:
        raise WorkflowError("REQ_DIR_NOT_FOUND", "未提供需求目录。")
    path = Path(raw)
    if not path.is_absolute():
        path = ROOT / path
    if not path.is_dir():
        raise WorkflowError(
            "REQ_DIR_NOT_FOUND",
            f"需求目录不存在：{raw}",
            suggested_actions=[
                "确认 REQ_DIR 拼写（可省略仓库根路径）",
                "workflow status requirements/<REQ-xxx>",
            ],
            details={"reqDir": str(path)},
        )
    return path


# ── 命令实现 ──────────────────────────────────────────────────────────────────


def run_validate(ctx: CommandContext) -> int:
    """schema 校验 + 交付质量硬门禁，与 ``python validate.py --req-dir`` 同源。"""
    req_dir = require_req_dir(ctx.args.req_dir)
    validator = _load_root_validate()
    result = validator.validate_requirement_dir_result(
        req_dir, ascii_mode=ctx.reporter.ascii_mode
    )

    for line in result["lines"]:
        ctx.reporter.line(line)

    if ctx.reporter.json_mode:
        ctx.reporter.json_out(
            {
                "ok": result["ok"],
                "command": "validate",
                "reqDir": result["reqDir"],
                "schema": result["schema"],
                "gate": result["gate"],
            }
        )

    return 0 if result["ok"] else 1


def run_doctor(ctx: CommandContext) -> int:
    """环境自检：区分必需依赖与可选能力，明确报告可用/不可用模式。

    必需项缺失返回 3（阻断）；可选能力缺失不影响 ``ok``，只影响能力可用性。
    """
    env = doctor_module.default_env()
    fixes: list[dict[str, str]] = []
    if getattr(ctx.args, "fix", False):
        fixes = doctor_module.apply_fixes(env)
    # 修复后重新求值，让用户立刻看到修复是否奏效。
    report = doctor_module.evaluate(env)
    if fixes:
        report["fixes"] = fixes

    if ctx.reporter.json_mode:
        ctx.reporter.json_out({"command": "doctor", **report})
    else:
        for line in doctor_module.format_report(report, ascii_mode=ctx.reporter.ascii_mode):
            ctx.reporter.line(line)
        if fixes:
            ctx.reporter.blank()
            ctx.reporter.line("── 已执行的修复（低风险）──")
            for item in fixes:
                ctx.reporter.line(f"  - {item['action']}: {item['path']}")

    return EXIT_OK if report["ok"] else EXIT_BLOCKED


def run_init(ctx: CommandContext) -> int:
    """生成/检查本地 config.yaml；已存在时只报告差异，绝不覆盖。"""
    raw = getattr(ctx.args, "config", None)
    target = Path(raw) if raw else (ROOT / "config.yaml")

    interactive = (
        not getattr(ctx.args, "non_interactive", False)
        and sys.stdin is not None
        and bool(getattr(sys.stdin, "isatty", lambda: False)())
    )

    result = doctor_module.init_config(
        target,
        repo_root=ROOT,
        interactive=interactive,
        prompt=(lambda question: input(f"{question}: ")) if interactive else None,
    )

    if ctx.reporter.json_mode:
        ctx.reporter.json_out({"command": "init", **result})
    else:
        if result["action"] == "created":
            ctx.reporter.pass_(f"已生成 {result['path']}")
            ctx.reporter.info(result["message"])
            for key, value in (result.get("overrides") or {}).items():
                ctx.reporter.info(f"  已填写 {key} = {value}")
            for key in result.get("skippedOverrides") or []:
                ctx.reporter.warn(f"  未能自动填写 {key}（模板锚点变化），请手工确认")
        else:
            ctx.reporter.pass_(f"{result['path']} 已存在，未做修改")
            if result.get("missingKeys"):
                ctx.reporter.warn("模板新增了这些顶级配置项，可按需补充：" + "、".join(result["missingKeys"]))
            if result.get("error"):
                ctx.reporter.warn(f"当前配置解析异常：{result['error']}")

    return EXIT_OK if result["ok"] else EXIT_BLOCKED


def run_demo(ctx: CommandContext) -> int:
    """跑一遍内置离线示例：不联网、不启动浏览器、不碰真实需求资产。"""
    raw_output = getattr(ctx.args, "output", None)
    target = Path(raw_output) if raw_output else (ROOT / "demo")
    mode = "offline" if getattr(ctx.args, "offline", False) else "simulated"

    result = demo_module.materialize_demo(target, mode=mode)

    if ctx.reporter.json_mode:
        ctx.reporter.json_out({"command": "demo", **result.to_dict()})
        return EXIT_OK

    ctx.reporter.pass_(f"离线 Demo 完成（mode={result.mode}，runId={result.runId}）")
    ctx.reporter.line(f"  输出目录：{result.outputDir}")
    ctx.reporter.blank()
    ctx.reporter.line("── 产物 ──")
    for kind, items in result.assets.items():
        ctx.reporter.line(f"  {kind}：")
        for item in items:
            ctx.reporter.line(f"    - {item}")
    ctx.reporter.blank()
    ctx.reporter.line("── 执行结果（模拟）──")
    for item in result.execute["results"]:
        ctx.reporter.pass_(f"{item['testcaseId']} {item['status']}（{(item.get('evidence') or {}).get('note', '')}）")
    ctx.reporter.blank()
    ctx.reporter.info("下一步：python validate.py --req-dir " + result.outputDir)

    return EXIT_OK


def run_compile(ctx: CommandContext) -> int:
    """把需求目录下的 TC 批量编译为 case.v1，写入 ``automation/``。

    单条用例编译失败不影响其余用例；退出码反映"是否有编译失败"，
    ``needs_review`` 不算失败（case 已生成且 schema 合法，只是验证被削弱）。
    """
    req_dir = require_req_dir(ctx.args.req_dir)
    compiler = compiler_bridge.load_compiler()
    report = compiler.compile.compile_directory(
        req_dir, base_url=getattr(ctx.args, "base_url", None)
    )

    if ctx.reporter.json_mode:
        ctx.reporter.json_out({"command": "compile", **report})
    else:
        ctx.reporter.line(f"=== TC → case.v1 编译（{report['compilerVersion']}）===")
        ctx.reporter.line(f"  输入：{report['reqDir']}/testcases")
        ctx.reporter.line(f"  输出：{report['outputDir']}")
        ctx.reporter.line(
            f"  共 {report['total']} 条：成功 {report['compiled']}，失败 {len(report['failed'])}"
        )
        if report["needsReview"]:
            ctx.reporter.warn("需人工确认（case 已生成，但验证被削弱）：" + "、".join(report["needsReview"]))
        for failure in report["failed"]:
            for issue in failure["issues"]:
                prefix = f"{issue['testcaseId']} " if issue.get("testcaseId") else ""
                ctx.reporter.fail(f"{prefix}{issue['message']}")
        for written in report["written"]:
            ctx.reporter.pass_(written)

    return EXIT_OK if report["ok"] else EXIT_FAILED


def _tool_store_and_container(ctx: CommandContext) -> tuple[run_store_module.RunStore, Path]:
    raw = getattr(ctx.args, "req_dir", None)
    if raw:
        req_dir = require_req_dir(raw)
        # The parent of a request directory is the configured generation root;
        # this also keeps temporary/custom requirements workspaces self-contained.
        root = req_dir.parent
        return run_store_module.RunStore(root), req_dir
    store = run_store_module.RunStore(ROOT / "requirements")
    return store, store.create_standalone_container(getattr(ctx.args, "tool_name", "tool"))


def _tool_payload(run: run_store_module.ToolRun, report_path: Path) -> dict[str, Any]:
    return {
        "ok": run.data.get("status") in {"passed", "partial", "awaiting_review"},
        "toolRunId": run.run_id,
        "tool": run.tool,
        "status": run.data.get("status"),
        "runDir": str(run.root.relative_to(run.container)).replace("\\", "/"),
        "report": str(report_path.relative_to(run.container)).replace("\\", "/"),
        "outputIndex": str((run.root / "output-index.json").relative_to(run.container)).replace("\\", "/"),
    }


def _finish_tool(run: run_store_module.ToolRun, *, status: str, outputs: list[str] | None = None, summary: str = "", errors: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return _tool_payload(run, run.finalize(status=status, outputs=outputs, summary=summary, errors=errors))


def _validate_tool_outputs(container: Path, outputs: list[str]) -> None:
    """只允许把承接目录内真实存在的文件登记为工具输出。"""
    for raw in outputs:
        path = Path(raw)
        if path.is_absolute():
            resolved = path.resolve()
        else:
            resolved = (container / path).resolve()
        try:
            resolved.relative_to(container.resolve())
        except ValueError as exc:
            raise WorkflowError(
                "OUTPUT_NOT_FOUND",
                f"工具输出必须位于承接目录内：{raw}",
                details={"output": raw},
            ) from exc
        if not resolved.is_file():
            raise WorkflowError(
                "OUTPUT_NOT_FOUND",
                f"工具输出不存在：{raw}",
                details={"output": raw, "container": str(container)},
            )


def run_tool_start(ctx: CommandContext) -> int:
    store, container = _tool_store_and_container(ctx)
    run = store.start_tool_run(container, tool=ctx.args.tool_name)
    payload = {"ok": True, "toolRunId": run.run_id, "tool": run.tool, "status": "running", "runDir": str(run.root.relative_to(container)).replace("\\", "/"), "container": str(container).replace("\\", "/")}
    if ctx.reporter.json_mode:
        ctx.reporter.json_out(payload)
    else:
        ctx.reporter.pass_(f"已创建工具运行 {run.run_id}")
        ctx.reporter.line(f"  运行目录：{run.root}")
    return EXIT_OK


def run_tool_finish(ctx: CommandContext) -> int:
    run_dir = Path(ctx.args.run_dir)
    if not run_dir.is_absolute():
        run_dir = ROOT / run_dir
    container = run_dir.parents[3]
    run = run_store_module.RunStore(container.parent).load_tool_run(run_dir)
    errors = []
    if ctx.args.error_code or ctx.args.error_message:
        errors.append({"code": ctx.args.error_code or "TOOL_FAILED", "message": ctx.args.error_message or ""})
    outputs = list(ctx.args.output)
    _validate_tool_outputs(container, outputs)
    payload = _finish_tool(run, status=ctx.args.status, outputs=outputs, summary=ctx.args.summary, errors=errors)
    if ctx.reporter.json_mode:
        ctx.reporter.json_out(payload)
    else:
        ctx.reporter.pass_(f"已关闭工具运行 {run.run_id}：{ctx.args.status}")
        ctx.reporter.line(f"  报告：{payload['report']}")
    return EXIT_OK if payload["ok"] else EXIT_FAILED


def _recover_failed_tool_run(ctx: CommandContext, container: Path, exc: Exception) -> dict[str, Any] | None:
    """将工具实现抛出的普通异常收口为失败 ToolRun，避免永久 running。"""
    try:
        manifest = ManifestStore(container).load()
        records = ((manifest.get("runs") or {}).get("tools") or [])
        running = [item for item in records if isinstance(item, dict) and item.get("status") == "running"]
        if not running:
            return None
        record = running[-1]
        execution = container / str(record.get("execution") or "")
        run = run_store_module.RunStore(container.parent).load_tool_run(execution.parent)
        error = {
            "code": exc.code if isinstance(exc, WorkflowError) else "TOOL_UNHANDLED_EXCEPTION",
            "message": exc.message if isinstance(exc, WorkflowError) else str(exc),
        }
        return _finish_tool(run, status="failed", summary="工具执行出现未处理异常，已收口归档", errors=[error])
    except Exception:
        return None


def _run_tool_run_impl(ctx: CommandContext) -> int:
    store, container = _tool_store_and_container(ctx)
    run = store.start_tool_run(container, tool=ctx.args.tool_name)
    run.record_input({"command": "tool run", "tool": ctx.args.tool_name, "arguments": _redact_cli_arguments(vars(ctx.args))})
    if ctx.args.tool_name == "compile":
        compiler = compiler_bridge.load_compiler()
        result = compiler.compile.compile_directory(container, base_url=getattr(ctx.args, "base_url", None))
        errors = [{"code": "CASE_COMPILE_FAILED", "message": issue.get("message", "")} for failure in result.get("failed", []) for issue in failure.get("issues", [])]
        outputs = list(result.get("written", [])) + (["automation/compile-report.yaml"] if result.get("total") else [])
        payload = _finish_tool(run, status="passed" if result.get("ok") else "failed", outputs=outputs, summary=f"共 {result.get('total', 0)} 条，成功 {result.get('compiled', 0)}，失败 {len(result.get('failed', []))}", errors=errors)
    elif ctx.args.tool_name == "validate":
        result = _load_root_validate().validate_requirement_dir_result(container, ascii_mode=True)
        payload = _finish_tool(run, status="passed" if result["ok"] else "failed", summary="schema 与交付质量门禁校验完成", errors=[] if result["ok"] else [{"code": "ASSET_SCHEMA_INVALID", "message": "；".join(result["lines"])}])
    elif ctx.args.tool_name == "ui_automation":
        from . import ui_execution

        settings = ui_execution.ui_agent_settings()
        if not settings["configured"]:
            payload = _finish_tool(
                run,
                status="blocked",
                summary="ui-auto-agent MCP 未配置",
                errors=[{"code": "UI_AUTO_AGENT_NOT_CONFIGURED", "message": "config.yaml 未提供 MCP 参数"}],
            )
        else:
            case_names, required = ui_execution.compiled_case_inputs(container)
            resolution = ui_execution.resolve_inputs(
                container,
                case_names=case_names,
                required=required,
                overrides=list(getattr(ctx.args, "inputs", []) or []),
            )
            if not resolution.ok:
                payload = _finish_tool(
                    run,
                    status="blocked",
                    summary="缺少 UI 用例必需输入",
                    errors=[{"code": "INVALID_ARGUMENT", "message": str(resolution.missing)}],
                )
            else:
                result = ui_execution.run_ui_automation(
                    container,
                    mcp_command=settings["command"],
                    mcp_args=settings["args"],
                    mcp_env=settings["env"],
                    inputs=resolution.inputs,
                    event_sink=run.append_mcp_call,
                )
                outputs = [str(result.coveragePath.relative_to(container)).replace("\\", "/")] if result.coveragePath else []
                payload = _finish_tool(
                    run,
                    status=result.stageStatus,
                    outputs=outputs,
                    summary=result.message or "UI 自动化执行完成",
                    errors=[{"code": result.errorCode, "message": result.message}] if result.errorCode else [],
                )
    else:
        payload = _finish_tool(run, status="blocked", summary="该工具需要 Agent/人工执行；请使用 tool start 后回填结果", errors=[{"code": "AGENT_STAGE_REQUIRED", "message": "没有确定性执行器，未伪造自动完成"}])
    if ctx.reporter.json_mode:
        ctx.reporter.json_out(payload)
    else:
        ctx.reporter.pass_(f"工具 {ctx.args.tool_name}：{payload['status']}")
        ctx.reporter.line(f"  报告：{payload['report']}")
    return EXIT_OK if payload["ok"] else EXIT_FAILED


def run_tool_run(ctx: CommandContext) -> int:
    """执行工具并保证异常也有失败运行记录与报告。"""
    try:
        return _run_tool_run_impl(ctx)
    except WorkflowError as exc:
        raw = getattr(ctx.args, "req_dir", None)
        container = require_req_dir(raw) if raw else None
        recovered = _recover_failed_tool_run(ctx, container, exc) if container else None
        if recovered is None:
            raise
        if ctx.reporter.json_mode:
            ctx.reporter.json_out({**recovered, "ok": False})
        else:
            ctx.reporter.fail(f"工具 {ctx.args.tool_name}：failed")
            ctx.reporter.line(f"  报告：{recovered['report']}")
        return exc.exit_code
    except Exception as exc:
        raw = getattr(ctx.args, "req_dir", None)
        container = require_req_dir(raw) if raw else None
        recovered = _recover_failed_tool_run(ctx, container, exc) if container else None
        if recovered is None:
            raise
        if ctx.reporter.json_mode:
            ctx.reporter.json_out({**recovered, "ok": False})
        else:
            ctx.reporter.fail(f"工具 {ctx.args.tool_name}：failed")
            ctx.reporter.line(f"  报告：{recovered['report']}")
        return EXIT_FAILED


def run_tool(ctx: CommandContext) -> int:
    handlers = {"run": run_tool_run, "start": run_tool_start, "finish": run_tool_finish}
    handler = handlers.get(getattr(ctx.args, "tool_command", None))
    if handler is None:
        raise WorkflowError("INVALID_ARGUMENT", "tool 需要 run、start 或 finish 子命令")
    return handler(ctx)


def _print_advance(payload: dict[str, Any], reporter: Reporter) -> None:
    """推进类命令的统一人读输出（run / resume / rerun）。"""
    run = payload.get("run") or {}
    reporter.line(f"=== {payload.get('command', 'run')} ===")
    reporter.line(f"  需求目录：{payload['reqDir']}")
    reporter.line(f"  运行状态：{run.get('status')}　当前阶段：{run.get('currentStage') or '—'}")

    for label, key in (("已执行", "executed"), ("已复用", "reused"), ("已跳过", "skipped")):
        items = payload.get(key) or []
        if items:
            reporter.line(f"  {label}：{('、'.join(items))}")

    for name in payload.get("approvalsNeeded") or []:
        reporter.warn(f"等待人工审核：{name}")

    for name in payload.get("failures") or []:
        stage = (payload.get("stages") or {}).get(name) or {}
        error = stage.get("error") or {}
        reporter.fail(f"{name}: {error.get('code', 'STAGE_FAILED')} {error.get('message', '')}".rstrip())

    for name, state in (payload.get("stages") or {}).items():
        if isinstance(state, dict) and state.get("status") == "skipped":
            reporter.info(f"{name} 跳过：{state.get('skipReason')}（{state.get('note', '')}）")

    # 固定显示四行结论：否则用户看到 exitCode=0 + partial 无法判断成败。
    if run.get("status") in ("partial", "completed", "blocked", "failed"):
        conclusion = report_module.conclusion_for({}, payload.get("stages") or {}, str(run.get("status")))
        reporter.blank()
        for key, label in report_module.CONCLUSION_FIELDS:
            value = conclusion.get(key)
            reporter.line(f"  {label}：{report_module.CONCLUSION_LABELS.get(str(value), value)}（`{value}`）")
        if run.get("status") == "partial":
            reporter.info("  partial 不是失败：本地离线阶段已完成，外部阶段有意跳过（未做真实 UI 验证）")

    action = payload.get("nextAction") or {}
    if action:
        reporter.blank()
        reporter.info(f"下一步：{action.get('command')}　— {action.get('reason')}")


def run_status(ctx: CommandContext) -> int:
    """只读地汇报运行状态；不修改 manifest。"""
    req_dir = require_req_dir(ctx.args.req_dir)
    payload = orchestrator_module.status(req_dir)

    if ctx.reporter.json_mode:
        ctx.reporter.json_out(payload)
        return EXIT_OK

    run = payload["run"]
    ctx.reporter.line("=== 运行状态 ===")
    ctx.reporter.line(f"  需求目录：{payload['reqDir']}")
    ctx.reporter.line(f"  运行状态：{run.get('status')}　当前阶段：{run.get('currentStage') or '—'}")
    if run.get("runId"):
        ctx.reporter.line(f"  runId：{run['runId']}")

    stages = payload.get("stages") or {}
    if stages:
        ctx.reporter.blank()
        ctx.reporter.line("── 阶段 ──")
        for name, state in stages.items():
            if not isinstance(state, dict):
                continue
            title = stages_module.BY_NAME[name].title if name in stages_module.BY_NAME else name
            ctx.reporter.line(
                f"  {title}（{name}）：{state.get('status')}"
                + ("（复用）" if state.get("reused") else "")
                + (f"　跳过原因：{state['skipReason']}" if state.get("skipReason") else "")
            )
    else:
        ctx.reporter.info("尚无阶段记录（旧 manifest 或从未运行）")

    stale = payload.get("needsReapproval") or {}
    if stale:
        ctx.reporter.blank()
        ctx.reporter.warn("以下阶段的审核已不具备放行效力：")
        for name, reason in stale.items():
            ctx.reporter.warn(f"  {name}：{reason}")

    action = payload.get("nextAction") or {}
    if action:
        ctx.reporter.blank()
        ctx.reporter.info(f"下一步：{action.get('command')}　— {action.get('reason')}")

    return EXIT_OK


def _advance_kwargs(ctx: CommandContext) -> dict[str, Any]:
    return {
        "offline": bool(getattr(ctx.args, "offline", False)),
        "auto_approve": bool(getattr(ctx.args, "auto_approve", False)),
        "base_url": getattr(ctx.args, "base_url", None),
        # CLI 输入覆盖：与 <REQ_DIR>/ui-automation/inputs.yaml 的默认值合并
        "inputs": tuple(getattr(ctx.args, "input", None) or ()),
    }


def run_run(ctx: CommandContext) -> int:
    req_dir = require_req_dir(ctx.args.req_dir)
    payload = orchestrator_module.run(req_dir, **_advance_kwargs(ctx))

    if ctx.reporter.json_mode:
        ctx.reporter.json_out(payload)
    else:
        _print_advance(payload, ctx.reporter)

    return int(payload.get("exitCode", EXIT_OK))


def run_resume(ctx: CommandContext) -> int:
    req_dir = require_req_dir(ctx.args.req_dir)
    payload = orchestrator_module.resume(req_dir, **_advance_kwargs(ctx))

    if ctx.reporter.json_mode:
        ctx.reporter.json_out(payload)
    else:
        _print_advance(payload, ctx.reporter)

    return int(payload.get("exitCode", EXIT_OK))


def run_rerun(ctx: CommandContext) -> int:
    req_dir = require_req_dir(ctx.args.req_dir)
    payload = orchestrator_module.rerun(
        req_dir,
        asset=getattr(ctx.args, "asset", None),
        stage=getattr(ctx.args, "stage", None),
        failed=bool(getattr(ctx.args, "failed", False)),
        **_advance_kwargs(ctx),
    )

    if ctx.reporter.json_mode:
        ctx.reporter.json_out(payload)
    else:
        _print_advance(payload, ctx.reporter)

    return int(payload.get("exitCode", EXIT_OK))


def _approval_target_hash(store, stage: str) -> str:
    """给出可绑定的产物指纹；拿不到就说明为什么，而不是生成一条无版本批准。"""
    recorded = store.stage(stage).get("outputHash")
    outputs = orchestrator_module.stage_outputs(stage, store.req_dir)
    current = fingerprints.output_fingerprint(outputs) if outputs else None

    if not recorded:
        raise WorkflowError(
            "INVALID_ARGUMENT",
            f"阶段 {stage} 尚无产物指纹，无法审核——没有指纹的批准无法证明它对应哪一版产物",
            stage=stage,
            suggested_actions=[
                f"先运行该阶段：workflow run <REQ_DIR>（或 workflow resume <REQ_DIR>）",
                "确认阶段名是否正确：workflow status <REQ_DIR>",
            ],
        )
    if current and current != recorded:
        # 这是"当前状态下这个请求没法满足"，不是配置问题——报 CONFIG_INVALID 会把人引向
        # 去翻 config.yaml，而真正该做的是重跑该阶段。
        raise WorkflowError(
            "INVALID_ARGUMENT",
            f"阶段 {stage} 的产物在通过之后发生了变化，对旧版本批准没有意义",
            stage=stage,
            suggested_actions=["workflow resume <REQ_DIR>（会重跑该阶段及其下游）"],
            details={"recordedOutputHash": recorded, "currentOutputHash": current},
        )
    return recorded


def run_approve(ctx: CommandContext) -> int:
    req_dir = require_req_dir(ctx.args.req_dir)
    store = ManifestStore(req_dir)
    stage = ctx.args.stage
    if stage not in stages_module.BY_NAME:
        raise WorkflowError(
            "INVALID_ARGUMENT",
            f"未知阶段：{stage}（可用：{', '.join(stages_module.BY_NAME)}）",
        )

    output_hash = _approval_target_hash(store, stage)
    record = approval_module.approve(
        store,
        stage,
        output_hash=output_hash,
        reviewer="user",
        comment=getattr(ctx.args, "comment", None),
    )

    if ctx.reporter.json_mode:
        ctx.reporter.json_out({"command": "approve", "ok": True, "reqDir": str(req_dir), "approval": record})
    else:
        ctx.reporter.pass_(f"已批准阶段 {stage}（绑定产物指纹 {output_hash[:19]}…）")
        if record.get("comment"):
            ctx.reporter.info(f"  备注：{record['comment']}")

    return EXIT_OK


def run_reject(ctx: CommandContext) -> int:
    req_dir = require_req_dir(ctx.args.req_dir)
    store = ManifestStore(req_dir)
    stage = ctx.args.stage
    if stage not in stages_module.BY_NAME:
        raise WorkflowError(
            "INVALID_ARGUMENT",
            f"未知阶段：{stage}（可用：{', '.join(stages_module.BY_NAME)}）",
        )

    record = approval_module.reject(
        store,
        stage,
        reason=ctx.args.reason,
        reviewer="user",
    )

    if ctx.reporter.json_mode:
        ctx.reporter.json_out({"command": "reject", "ok": True, "reqDir": str(req_dir), "approval": record})
    else:
        ctx.reporter.warn(f"已驳回阶段 {stage}：{record['reason']}")
        ctx.reporter.info("  该阶段已标记为 failed；修复后执行 workflow resume <REQ_DIR>")

    return EXIT_OK


def run_report(ctx: CommandContext) -> int:
    """生成需求目录总报告 `DELIVERY.md`（与 Demo 共用同一个报告渲染器）。"""
    req_dir = require_req_dir(ctx.args.req_dir)
    payload = report_module.report_from_dir(req_dir)
    destination = report_module.write_report(req_dir)
    payload["written"] = str(destination).replace("\\", "/")

    if ctx.reporter.json_mode:
        ctx.reporter.json_out(payload)
        return EXIT_OK

    conclusion = payload["conclusion"]
    ctx.reporter.pass_(f"已生成 {destination}")
    ctx.reporter.blank()
    for key, label in report_module.CONCLUSION_FIELDS:
        value = conclusion.get(key)
        ctx.reporter.line(f"  {label}：{value}（{report_module.CONCLUSION_LABELS.get(str(value), '未知')}）")
    ctx.reporter.blank()
    stages = payload.get("stages") or {}
    if stages:
        ctx.reporter.line("── 阶段 ──")
        for name, state in stages.items():
            if isinstance(state, dict):
                ctx.reporter.line(
                    f"  {name}：{state.get('status')}（执行 {state.get('attempts', 0)} 次，"
                    f"复用 {state.get('reuseCount', 0)} 次）"
                )
    else:
        ctx.reporter.info("尚无阶段记录（还没跑过 workflow run）")

    action = payload.get("nextAction") or {}
    if action.get("command"):
        ctx.reporter.blank()
        ctx.reporter.info(f"下一步：{action['command']}　— {action.get('reason')}")

    return EXIT_OK


def _not_implemented(command: str) -> Callable[[CommandContext], int]:
    """生成尚未实现命令的处理器；里程碑实现后逐个替换。"""

    def handler(ctx: CommandContext) -> int:
        raise WorkflowError(
            "NOT_IMPLEMENTED",
            f"命令 `{command}` 尚未实现，将于后续里程碑交付。",
            stage=None,
            details={"command": command},
        )

    return handler


HANDLERS: dict[str, Callable[[CommandContext], int]] = {
    "doctor": run_doctor,
    "init": run_init,
    "demo": run_demo,
    "status": run_status,
    "validate": run_validate,
    "compile": run_compile,
    "run": run_run,
    "resume": run_resume,
    "approve": run_approve,
    "reject": run_reject,
    "rerun": run_rerun,
    "report": run_report,
    "tool": run_tool,
}

COMMAND_NAMES: tuple[str, ...] = tuple(HANDLERS)


def dispatch(command: str, args: Any, reporter: Reporter) -> int:
    """执行命令并返回退出码；失败一律抛 WorkflowError 由 CLI 统一处理。"""
    handler = HANDLERS.get(command)
    if handler is None:
        raise WorkflowError(
            "UNKNOWN_COMMAND",
            f"未知命令：{command}",
            suggested_actions=["workflow --help"],
            details={"command": command, "available": list(COMMAND_NAMES)},
        )
    return handler(CommandContext(command=command, args=args, reporter=reporter))


__all__ = [
    "CommandContext",
    "COMMAND_NAMES",
    "HANDLERS",
    "dispatch",
    "require_req_dir",
    "run_approve",
    "run_compile",
    "run_demo",
    "run_doctor",
    "run_init",
    "run_reject",
    "run_report",
    "run_rerun",
    "run_resume",
    "run_run",
    "run_status",
    "run_validate",
    "run_tool",
    "run_tool_finish",
    "run_tool_run",
    "run_tool_start",
]
