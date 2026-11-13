from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import yaml

from .service import ToolRequest, UnifiedWorkflowService

LEGACY_COMMANDS = (
    "tool",
    "doctor",
    "init",
    "demo",
    "validate",
    "compile",
    "status",
    "run",
    "approve",
    "reject",
    "resume",
    "rerun",
    "report",
    "migrate",
)

# 旧 CLI 的全局参数：命令前出现时同样必须转交给 compat.cli，否则会被 argparse 当成未知命令。
LEGACY_GLOBAL_FLAGS = ("--json", "--ascii", "--version")


def _legacy_target(argv: list[str]) -> str | None:
    """判断这次调用是否属于旧 CLI；是则返回被请求的命令名（`--version` 视为一个命令）。"""
    if "--version" in argv:
        return "--version"
    for token in argv:
        if token.startswith("-"):
            continue
        return token if token in LEGACY_COMMANDS else None
    return None


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="workflow")
    parser.epilog = "兼容命令：" + ", ".join(LEGACY_COMMANDS)
    sub = parser.add_subparsers(dest="command", required=True)

    for name, tool in (
        ("analyze-prd", "prd"),
        ("generate-testcases", "testcase"),
        ("review-code", "code"),
        ("review-completeness", "completeness"),
        ("automate-ui", "ui"),
    ):
        command = sub.add_parser(name)
        command.add_argument("--requirements-root", default="requirements")
        command.add_argument(
            "--requirement-id",
            help="需求名称 suffix；工具一新建时生成 REQ-YYYYMMDD-名称",
        )
        command.add_argument("--title", default="")
        command.add_argument("--input", type=Path)
        if tool == "code":
            command.add_argument(
                "--repo",
                required=True,
                help="本地仓库路径，或 Git URL（URL 会克隆/更新到 ~/.cache/dsh-review 的 blobless 缓存）",
            )
            command.add_argument(
                "--base",
                default="auto",
                help="基准分支，默认 auto：按 dev/develop/master/main 探测",
            )
            command.add_argument("--head", default="HEAD")
            command.add_argument(
                "--fetch",
                action="store_true",
                default=True,
                help="分析前同步远端（默认开）",
            )
            command.add_argument("--no-fetch", dest="fetch", action="store_false")
            command.add_argument(
                "--full",
                action="store_true",
                help="强制全量克隆（拿调用链证据）；默认按仓库体积自适应",
            )
            command.add_argument("--cache-dir", default=None, help="Git URL 的缓存目录")
            command.add_argument(
                "--size-threshold-mb",
                type=int,
                default=150,
                help="blobless 缓存小于该体积时自动升格全量（默认 150MB）",
            )
        if tool == "ui":
            command.add_argument("--execute", action="store_true")

    return parser


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    _configure_output()
    if argv and argv[0] == "migrate":
        parser = argparse.ArgumentParser(prog="workflow migrate")
        parser.add_argument("req_dir")
        args = parser.parse_args(argv[1:])
        from app.assets.migration import migrate_requirement

        result = migrate_requirement(args.req_dir)
        print(json.dumps({"command": "migrate", **result}, ensure_ascii=False, indent=2))
        return 0
    if _legacy_target(argv) is not None:
        from .compat.cli import main as legacy_main

        try:
            return legacy_main(argv)
        except SystemExit as exc:
            return int(exc.code or 0)
    # 新子命令始终输出 JSON；旧 CLI 的 --json/--ascii 在这里是无害的兼容参数。
    argv = [token for token in argv if token not in LEGACY_GLOBAL_FLAGS]
    args = build_parser().parse_args(argv)
    payload = _load_input(args.input) if getattr(args, "input", None) and args.command != "analyze-prd" else {}
    if args.command == "analyze-prd" and getattr(args, "input", None):
        if args.input.suffix.lower() in {".html", ".htm", ".md"}:
            payload["sourcePath"] = str(args.input)
        else:
            payload = _load_input(args.input)
    if args.title:
        payload["title"] = args.title

    if args.command == "review-code":
        payload.update(
            {
                "repo": args.repo,
                "baseBranch": args.base,
                "changeBranch": args.head,
                "fetch": args.fetch,
                "full": args.full,
                "cacheDir": args.cache_dir,
                "sizeThresholdMb": args.size_threshold_mb,
            }
        )
    if args.command == "automate-ui":
        payload["execute"] = args.execute

    service = UnifiedWorkflowService(args.requirements_root)
    request = ToolRequest(requirement_id=args.requirement_id, inputs=payload)
    result = {
        "command": args.command,
        **_dispatch(service, args.command, request),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def _dispatch(service: UnifiedWorkflowService, command: str, request: ToolRequest) -> dict[str, Any]:
    methods = {
        "analyze-prd": service.run_prd_analysis,
        "generate-testcases": service.run_testcase_generation,
        "review-code": service.run_code_review,
        "review-completeness": service.run_completeness_review,
        "automate-ui": service.run_ui_automation,
    }
    result = methods[command](request)
    return {
        "status": result.status,
        "assetId": result.asset_id,
        "assetPath": str(result.asset_path),
        "toolRunId": result.tool_run.tool_run_id,
        "reportPath": str(result.tool_run.report_path),
        "message": result.message,
    }


def _configure_output() -> None:
    """新子命令同样输出中文与符号：与 compat 保持一致，尽量把 stdout/stderr 切到 UTF-8。"""
    try:
        from .compat.output import configure_utf8_output
    except Exception:  # noqa: BLE001 - 兼容层不可用时保持控制台原样
        return
    configure_utf8_output()


def _load_input(path: Path) -> dict[str, Any]:
    payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if not isinstance(payload, dict):
        raise ValueError(f"input must be a YAML mapping: {path}")
    return payload
