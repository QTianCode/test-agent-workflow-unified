from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import yaml

from .service import ToolRequest, UnifiedWorkflowService


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="workflow")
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
        command.add_argument("--requirement-id")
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
    args = build_parser().parse_args(argv)
    payload = _load_input(args.input) if getattr(args, "input", None) else {}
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
