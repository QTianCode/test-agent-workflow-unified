"""workflow CLI：参数解析、输出模式选择与命令转发。

本层只做三件事：解析参数、决定输出模式、把命令交给 ``commands.dispatch``。
业务逻辑不写在这里，也不在这里直接读写产物。
"""

from __future__ import annotations

import argparse
import sys
from typing import Sequence

from . import __version__
from .commands import dispatch
from .errors import WorkflowError
from .output import Reporter, configure_safe_output, configure_utf8_output


class _Parser(argparse.ArgumentParser):
    """把 argparse 的用法错误统一转成 WorkflowError（退出码 2）。

    默认的 ``parser.error`` 会直接 ``sys.exit(2)`` 并打印一段纯文本，
    既拿不到结构化错误，也无法在测试里断言；这里改为抛异常。
    """

    def error(self, message: str):  # type: ignore[override]
        raise WorkflowError(
            "INVALID_ARGUMENT",
            message,
            details={"usage": self.format_usage().strip()},
        )


def _add_common_flags(parser: argparse.ArgumentParser) -> None:
    """全局开关。

    ``default=SUPPRESS`` 让未显式传入时不留属性，这样同一开关写在子命令之前或
    之后都能生效（``workflow --json validate X`` 与 ``workflow validate X --json`` 等价）。
    """
    parser.add_argument(
        "--json",
        action="store_true",
        default=argparse.SUPPRESS,
        help="机器可读 JSON 输出（stdout 仅 JSON，诊断信息走 stderr）",
    )
    parser.add_argument(
        "--ascii",
        action="store_true",
        default=argparse.SUPPRESS,
        help="使用 ASCII 符号（[PASS]/[WARN]/[FAIL]/[SKIP]），兼容 GBK 控制台",
    )


def _add_input_flag(parser: argparse.ArgumentParser) -> None:
    """case 输入覆盖。

    默认值放 ``<REQ_DIR>/ui-automation/inputs.yaml``（该目录已被 gitignore），
    密钥在该文件里只写 ``passwordEnv: VAR_NAME`` 走环境变量——需求目录不落明文；
    这里的 ``--input`` 用于临时覆盖。
    """
    parser.add_argument(
        "--input",
        action="append",
        metavar="KEY=VALUE",
        default=None,
        help="覆盖 case 输入：KEY=VALUE 作用于全部 case，case.KEY=VALUE 只作用于该 case（可多次）",
    )


def _build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    _add_common_flags(common)

    parser = _Parser(
        prog="workflow",
        description="五工具之上的运行层：阶段编排、状态跟踪与统一契约",
        parents=[common],
    )
    parser.add_argument("--version", action="version", version=f"workflow {__version__}")

    sub = parser.add_subparsers(dest="command", metavar="COMMAND")

    def add(name: str, help_text: str) -> argparse.ArgumentParser:
        return sub.add_parser(name, help=help_text, parents=[common])

    p = add("doctor", "检查运行环境，区分必需依赖与可选能力")
    p.add_argument("--fix", action="store_true", help="执行低风险修复（只创建模板/目录）")

    p = add("init", "初始化本地配置（config.yaml）")
    p.add_argument(
        "--config", metavar="PATH", default=None, help="配置输出路径，默认仓库根 config.yaml"
    )
    p.add_argument(
        "--non-interactive",
        action="store_true",
        help="不逐项询问，直接使用安全默认值（模板原样）",
    )

    p = add("demo", "跑一遍内置离线示例，验证安装是否可用")
    p.add_argument("--offline", action="store_true", help="离线模式：不发起任何网络请求")
    p.add_argument("--output", metavar="DIR", default=None, help="演示产物输出目录")

    add("status", "查看需求当前运行状态与下一步").add_argument("req_dir", metavar="REQ_DIR")
    add("validate", "schema 校验 + 交付质量硬门禁").add_argument("req_dir", metavar="REQ_DIR")
    p = add("compile", "把 TC 编译为 case.v1 并写入 automation/")
    p.add_argument("req_dir", metavar="REQ_DIR")
    p.add_argument(
        "--base-url",
        metavar="URL",
        default=None,
        help="用例里导航地址为相对路径时的基准地址（如 http://localhost:8080/）",
    )
    add("report", "生成需求目录总报告 DELIVERY.md").add_argument("req_dir", metavar="REQ_DIR")

    p = add("run", "按黄金路径执行需求")
    p.add_argument("req_dir", metavar="REQ_DIR")
    p.add_argument(
        "--non-interactive",
        action="store_true",
        help="不交互（编排器本就不做交互提示：遇门禁一律返回退出码 4，该开关为兼容保留）",
    )
    p.add_argument("--auto-approve", action="store_true", help="自动批准审核门禁（会在 manifest 记录来源）")
    p.add_argument("--offline", action="store_true", help="不调用外部能力（外部阶段记为 skipped，不伪造 succeeded）")
    p.add_argument("--base-url", metavar="URL", default=None, help="用例导航为相对路径时的基准地址")
    _add_input_flag(p)

    p = add("resume", "从断点恢复执行")
    p.add_argument("req_dir", metavar="REQ_DIR")
    p.add_argument("--non-interactive", action="store_true", help="不交互；遇到门禁返回退出码 4")
    p.add_argument("--auto-approve", action="store_true", help="自动批准审核门禁（会在 manifest 记录来源）")
    p.add_argument("--offline", action="store_true", help="不调用外部能力")
    p.add_argument("--base-url", metavar="URL", default=None, help="用例导航为相对路径时的基准地址")
    _add_input_flag(p)

    p = add("approve", "批准某个阶段的审核门禁")
    p.add_argument("req_dir", metavar="REQ_DIR")
    p.add_argument("--stage", required=True, metavar="STAGE", help="要批准的阶段名")
    p.add_argument("--comment", default=None, metavar="TEXT", help="审核备注")

    p = add("reject", "驳回某个阶段的审核门禁")
    p.add_argument("req_dir", metavar="REQ_DIR")
    p.add_argument("--stage", required=True, metavar="STAGE", help="要驳回的阶段名")
    p.add_argument("--reason", required=True, metavar="TEXT", help="驳回原因（必填）")

    p = add("rerun", "只重跑受影响的部分")
    p.add_argument("req_dir", metavar="REQ_DIR")
    p.add_argument("--asset", metavar="ID", default=None, help="按资产 ID 重跑")
    p.add_argument("--stage", metavar="STAGE", default=None, help="按阶段重跑")
    p.add_argument("--failed", action="store_true", help="只重跑失败的阶段/资产")
    p.add_argument("--offline", action="store_true", help="不调用外部能力")
    p.add_argument("--auto-approve", action="store_true", help="自动批准审核门禁")
    p.add_argument("--base-url", metavar="URL", default=None, help="用例导航为相对路径时的基准地址")
    _add_input_flag(p)

    p = add("tool", "单独调用工具并生成工具级运行记录")
    tool_sub = p.add_subparsers(dest="tool_command", metavar="TOOL_COMMAND")

    p = tool_sub.add_parser("run", help="执行一个工具", parents=[common])
    p.add_argument("tool_name", metavar="TOOL")
    p.add_argument("req_dir", metavar="REQ_DIR", nargs="?", default=None)
    p.add_argument("--base-url", metavar="URL", default=None)
    _add_input_flag(p)

    p = tool_sub.add_parser("start", help="创建工具运行记录，供 Skill/人工工具执行前调用", parents=[common])
    p.add_argument("tool_name", metavar="TOOL")
    p.add_argument("req_dir", metavar="REQ_DIR", nargs="?", default=None)

    p = tool_sub.add_parser("finish", help="关闭工具运行并生成报告", parents=[common])
    p.add_argument("run_dir", metavar="RUN_DIR")
    p.add_argument("--status", required=True, choices=("passed", "partial", "failed", "blocked", "skipped", "cancelled", "awaiting_review"))
    p.add_argument("--output", action="append", default=[])
    p.add_argument("--summary", default="")
    p.add_argument("--error-code", default=None)
    p.add_argument("--error-message", default=None)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI 入口，返回退出码（不直接 sys.exit，便于测试）。"""
    argv = list(sys.argv[1:] if argv is None else argv)

    # --ascii 面向 GBK 控制台：保留原生编码（中文不乱码），只关掉崩溃风险；
    # 否则尝试切 UTF-8，失败时自动降级 ASCII。
    json_mode = "--json" in argv
    if "--ascii" in argv:
        configure_safe_output()
        ascii_mode = True
    else:
        ascii_mode = not configure_utf8_output()
    reporter = Reporter(json_mode=json_mode, ascii_mode=ascii_mode)

    parser = _build_parser()
    command: str | None = None
    try:
        args = parser.parse_args(argv)
        command = getattr(args, "command", None)
        if not command:
            raise WorkflowError(
                "UNKNOWN_COMMAND",
                "未指定命令。",
                suggested_actions=["workflow --help"],
            )
        return dispatch(command, args, reporter)
    except WorkflowError as err:
        reporter.error(err, command=command)
        return err.exit_code
    except KeyboardInterrupt:
        reporter.blank()
        reporter.warn("已中断：未完成的阶段不会写入 manifest，可用 `workflow resume <REQ_DIR>` 恢复。")
        return 130  # 128 + SIGINT，约定俗成


def run() -> None:
    """控制台脚本入口。"""
    sys.exit(main())


__all__ = ["main", "run"]
