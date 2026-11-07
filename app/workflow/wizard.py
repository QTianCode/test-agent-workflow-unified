from __future__ import annotations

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


def run_wizard() -> int:
    print(render_menu())
    print("请选择工具命令，或直接使用 `python -m workflow <command>`。")
    return 0
