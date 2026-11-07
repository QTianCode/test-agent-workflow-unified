"""统一输出协议：人读中文 / ASCII / JSON。

三种模式的行为边界：

- **人读（默认）**：中文文案 + Unicode 符号（✓ ✗ ! · -），给人看；
- **ASCII（``--ascii``）**：符号换成 ``[PASS]``/``[WARN]``/``[FAIL]``/``[SKIP]``，
  用于 GBK 控制台（Windows 默认代码页）或重定向到只吃 ASCII 的场景。
  文案仍为中文——中文本身是 GBK 可编码的，真正导致崩溃的是 ✓/✗ 这类符号；
- **JSON（``--json``）**：stdout 只输出 JSON，任何诊断/人读行一律写 stderr，
  保证 ``... --json | ConvertFrom-Json`` 之类的管道不会被污染。

当 UTF-8 输出无法启用时（``configure_utf8_output`` 返回 False），由调用方把
ASCII 模式置为 True 完成降级，而不是让进程崩溃。
"""

from __future__ import annotations

import json
import sys
from typing import Any, TextIO

STATUS_UNICODE = {"pass": "✓", "fail": "✗", "warn": "!", "info": "·", "skip": "-"}
STATUS_ASCII = {"pass": "[PASS]", "fail": "[FAIL]", "warn": "[WARN]", "info": "[INFO]", "skip": "[SKIP]"}


def configure_utf8_output(stdout: TextIO | None = None, stderr: TextIO | None = None) -> bool:
    """尽力把 stdout/stderr 切到 UTF-8。

    返回 True 表示可以安全输出 Unicode 符号；False 表示调用方应降级为 ASCII。
    不抛异常——配置失败本身不该阻断启动。
    """
    return _reconfigure(encoding="utf-8", stdout=stdout, stderr=stderr)


def configure_safe_output(stdout: TextIO | None = None, stderr: TextIO | None = None) -> bool:
    """只关闭「无法编码即崩溃」的风险，保留控制台原生编码。

    用于 ``--ascii``：GBK 控制台保持 GBK，中文照常可读，符号走 ASCII，
    既不会因 ✓/✗ 崩溃，也不会把中文变成 UTF-8 乱码。
    """
    return _reconfigure(encoding=None, stdout=stdout, stderr=stderr)


def _reconfigure(
    encoding: str | None,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
) -> bool:
    ok = True
    streams = (
        stdout if stdout is not None else sys.stdout,
        stderr if stderr is not None else sys.stderr,
    )
    for stream in streams:
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            # 例如被重定向为普通对象，或处于测试捕获环境：跳过而不是失败
            continue
        kwargs: dict[str, Any] = {"errors": "replace"}
        if encoding:
            kwargs["encoding"] = encoding
        try:
            reconfigure(**kwargs)
        except (ValueError, OSError, AttributeError):
            ok = False
    return ok


class Reporter:
    """把结果按选定模式写到正确的流上。

    使用约束：``json_mode`` 为真时，只有 :meth:`json_out` 会写 stdout。
    """

    def __init__(
        self,
        json_mode: bool = False,
        ascii_mode: bool = False,
        stdout: TextIO | None = None,
        stderr: TextIO | None = None,
    ) -> None:
        self.json_mode = json_mode
        self.ascii_mode = ascii_mode
        self.stdout = stdout if stdout is not None else sys.stdout
        self.stderr = stderr if stderr is not None else sys.stderr

    @property
    def symbols(self) -> dict[str, str]:
        return STATUS_ASCII if self.ascii_mode else STATUS_UNICODE

    # ── 人读输出 ──────────────────────────────────────────────────────────
    def line(self, text: str = "") -> None:
        """人读行。JSON 模式下改道 stderr，保护 stdout 的 JSON 纯净性。"""
        target = self.stderr if self.json_mode else self.stdout
        print(text, file=target)

    def status(self, status: str, message: str) -> None:
        symbol = self.symbols.get(status, self.symbols["info"])
        self.line(f"{symbol} {message}")

    def pass_(self, message: str) -> None:
        self.status("pass", message)

    def warn(self, message: str) -> None:
        self.status("warn", message)

    def fail(self, message: str) -> None:
        self.status("fail", message)

    def skip(self, message: str) -> None:
        self.status("skip", message)

    def info(self, message: str) -> None:
        self.status("info", message)

    def blank(self) -> None:
        self.line()

    # ── 机器输出 ──────────────────────────────────────────────────────────
    def json_out(self, payload: Any) -> None:
        """机器结果写 stdout；这是 JSON 模式下唯一允许写 stdout 的入口。"""
        print(json.dumps(payload, ensure_ascii=False, indent=2), file=self.stdout)

    def error(self, err: Any, command: str | None = None) -> None:
        """统一失败呈现：JSON 模式给结构化对象，人读模式给原因+影响+下一步。"""
        payload = err.to_dict()
        if command:
            payload = {"command": command, **payload}

        if self.json_mode:
            self.json_out(payload)
            return

        self.blank()
        self.fail(f"[{err.code}] {err.message}")
        if err.stage:
            self.line(f"  阶段：{err.stage}")
        if err.impact:
            self.line(f"  影响：{err.impact}")
        self.line(f"  可恢复：{'是' if err.recoverable else '否'}")
        if err.suggested_actions:
            self.line("  建议：")
            for action in err.suggested_actions:
                self.line(f"    - {action}")
        if err.resume_from:
            self.line(f"  恢复命令：{err.resume_from}")


__all__ = [
    "Reporter",
    "configure_utf8_output",
    "configure_safe_output",
    "STATUS_ASCII",
    "STATUS_UNICODE",
]
