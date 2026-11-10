from __future__ import annotations

import sys

MENU = """Unified Test Agent Workflow

1. analyze-prd
2. generate-testcases
3. review-code
4. review-completeness
5. automate-ui

每个工具都可以独立调用，也可以在后续组合成流程。
"""


def render_menu() -> str:
    return MENU


def _configure_output() -> None:
    """向导输出中文：与 CLI 一致，尽量把 stdout/stderr 切到 UTF-8，失败则保持原样。"""
    try:
        from .compat.output import configure_utf8_output
    except Exception:  # noqa: BLE001 - 兼容层不可用时保持控制台原样
        return
    configure_utf8_output()


def run_wizard(stream=None) -> int:
    _configure_output()
    target = stream if stream is not None else sys.stdout
    print(render_menu(), file=target)
    print("请选择工具命令，或直接使用 `python -m workflow <command>`。", file=target)
    return 0
