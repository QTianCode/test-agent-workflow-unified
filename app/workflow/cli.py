from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import yaml

from .service import ToolRequest, UnifiedWorkflowService

LEGACY_COMMANDS = (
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
            command.add_argument("--repo", required=True)
            command.add_argument("--base", default="main")
            command.add_argument("--head", default="HEAD")
        if tool == "ui":
            command.add_argument("--execute", action="store_true")

    return parser


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "migrate":
        parser = argparse.ArgumentParser(prog="workflow migrate")
        parser.add_argument("req_dir")
        args = parser.parse_args(argv[1:])
        from app.assets.migration import migrate_requirement

        result = migrate_requirement(args.req_dir)
        print(json.dumps({"command": "migrate", **result}, ensure_ascii=False, indent=2))
        return 0
    if argv and argv[0] in LEGACY_COMMANDS:
        from .compat.cli import main as legacy_main

        try:
            return legacy_main(argv)
        except SystemExit as exc:
            return int(exc.code or 0)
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


def _load_input(path: Path) -> dict[str, Any]:
    payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if not isinstance(payload, dict):
        raise ValueError(f"input must be a YAML mapping: {path}")
    return payload
