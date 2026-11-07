"""ui-auto-agent 接入层：**只调用它的能力，不自已驱动浏览器**。

边界（与 AI_GUIDE「四层职责」一致）：

- 我们用它的 **flow 级**工具：``get_capabilities`` / ``dry_run_flow`` / ``start_flow`` /
  ``get_flow_report`` / ``get_visual_request`` / ``resume_flow``；
- **不碰 session 级工具**（``create_session`` + ``click``/``type``/``assert`` 等 30 多个）。
  那些是"自己编排浏览器"才用的——越过它等于把 Harness 的活儿搬到本仓库，
  还会让两侧对"什么算失败、怎么归因"各说各话；
- 过程明细留在它自己的 ``<workspaceRoot>/reports/`` 归档里，本仓库**只记录结果**
  （COV 条目 + 阶段状态），不复制过程记录。

``start_flow`` 的官方语义是「Run a Harness case and return its flow report」，
所以执行与取报告是一步，不需要我们轮询或拼装。

**case 可见性**：``CaseStore`` 把 case 根解析为 ``<UI_AUTO_AGENT_WORKSPACE_ROOT>/cases``，
而 ``reportsRoot`` 默认也挂在这个根下。因此每次需求建一个内建工作区
（``<REQ_DIR>/ui-automation/``），把编译产物按它的目录约定摆进去，再把这个根通过环境变量
传给 MCP server——**不修改外部项目**。
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from subprocess import PIPE, Popen, TimeoutExpired
from typing import Any, Callable

from .errors import WorkflowError

MCP_PROTOCOL_VERSION = "2024-11-05"
CLIENT_INFO = {"name": "auto-test-agent-workflow", "version": "0.1.0"}

# flow 级工具（白名单）：越界的工具名直接拒绝，避免误用 session 级能力
FLOW_TOOLS: frozenset[str] = frozenset(
    {
        "get_capabilities",
        "get_feature_menu",
        "list_cases",
        "get_case",
        "validate_case",
        "dry_run_flow",
        "start_flow",
        "finish_request",
        "get_flow_report",
        "get_visual_request",
        "submit_visual_candidate",
        "resume_flow",
    }
)

# 工作区配置里**不复制**的键：密钥只走本地 config.yaml / 环境变量，绝不落到需求目录
SECRET_KEYS: frozenset[str] = frozenset(
    {"apikey", "api_key", "token", "secret", "password", "passwd", "credential", "authorization"}
)


@dataclass
class ToolResult:
    """一次工具调用的人读/机读结果。

    服务器把业务结果包成 ``{"ok": bool, "data": ...}``（实测形态），
    所以 ``payload`` 暴露的是**解包后的 data**，``envelope`` 保留原始信封以便排障。
    工具级失败（``ok: false``）与协议级失败（JSON-RPC ``error``）都会置 ``isError``——
    只看 MCP 的 ``isError`` 会漏掉前一类。
    """

    name: str
    payload: Any = None
    text: str = ""
    isError: bool = False
    envelope: dict[str, Any] | None = None

    @property
    def ok(self) -> bool:
        return not self.isError

    @property
    def error_message(self) -> str:
        """尽量给出可读的失败原因，而不是一句"失败了"。"""
        if self.envelope:
            for key in ("error", "message", "reason"):
                value = self.envelope.get(key)
                if value:
                    return str(value)
            data = self.envelope.get("data")
            if isinstance(data, dict):
                for key in ("error", "message", "reason"):
                    if data.get(key):
                        return str(data[key])
        if self.text.strip():
            return self.text.strip()
        return f"工具 {self.name} 失败但没有返回原因"


class McpSession:
    """极简 MCP stdio 客户端：换行分隔的 JSON-RPC 2.0。

    只实现本仓库需要的最小面（initialize → tools/call）。
    不引第三方 MCP SDK：这条链路要保持可离线审计，多一个会漂移的依赖不划算。
    """

    def __init__(
        self,
        command: str,
        args: list[str],
        env: dict[str, str] | None = None,
        timeout_s: float = 120.0,
        event_sink: Callable[[dict[str, Any]], Any] | None = None,
    ) -> None:
        self.command = command
        self.args = list(args)
        self.env = dict(env or {})
        self.timeout_s = timeout_s
        self._process: Popen[bytes] | None = None
        self._next_id = 1
        self.event_sink = event_sink

    # ── 生命周期 ────────────────────────────────────────────────────────────
    def __enter__(self) -> "McpSession":
        self.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def start(self) -> None:
        if self._process is not None:
            return
        environ = dict(os.environ)
        environ.update(self.env)
        try:
            self._process = Popen(
                [self.command, *self.args],
                stdin=PIPE,
                stdout=PIPE,
                stderr=PIPE,
                env=environ,
            )
        except OSError as exc:
            raise WorkflowError(
                "MCP_CALL_FAILED",
                f"无法启动 ui-auto-agent MCP server：{self.command}",
                details={"command": self.command, "args": self.args, "error": str(exc)},
            ) from exc
        self._initialize()

    def close(self) -> None:
        process, self._process = self._process, None
        if process is None:
            return
        for stream in (process.stdin, process.stdout, process.stderr):
            try:
                if stream is not None:
                    stream.close()
            except OSError:
                pass
        try:
            process.wait(timeout=10)
        except TimeoutExpired:
            process.kill()

    # ── 协议 ────────────────────────────────────────────────────────────────
    def _initialize(self) -> None:
        self._request(
            "initialize",
            {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": CLIENT_INFO,
            },
        )
        self._notify("notifications/initialized", {})

    def call(self, name: str, arguments: dict[str, Any] | None = None) -> ToolResult:
        """调用一个 flow 级工具。"""
        if name not in FLOW_TOOLS:
            raise WorkflowError(
                "MCP_CALL_FAILED",
                f"拒绝调用非 flow 级工具：{name}",
                details={
                    "tool": name,
                    "reason": "本仓库只通过 flow 级能力调用 ui-auto-agent，不自己驱动浏览器",
                    "allowed": sorted(FLOW_TOOLS),
                },
            )
        safe_arguments = _redact_arguments(arguments or {})
        try:
            response = self._request("tools/call", {"name": name, "arguments": arguments or {}})
            result = self._to_result(name, response)
        except WorkflowError as exc:
            self._emit_event(
                {"tool": name, "status": "failed", "arguments": safe_arguments, "error": exc.message}
            )
            raise
        event = {"tool": name, "status": "passed" if result.ok else "failed", "arguments": safe_arguments}
        if not result.ok:
            event["error"] = result.error_message
        if isinstance(result.payload, dict):
            for key in ("flowRunId", "flowId", "reportId"):
                if result.payload.get(key) is not None:
                    event[key] = result.payload[key]
        self._emit_event(event)
        return result

    def _emit_event(self, event: dict[str, Any]) -> None:
        if self.event_sink is not None:
            self.event_sink(event)

    def _to_result(self, name: str, response: dict[str, Any]) -> ToolResult:
        if "error" in response:
            error = response["error"] or {}
            return ToolResult(name=name, text=str(error.get("message") or error), isError=True)

        result = response.get("result") or {}
        texts = [
            str(item.get("text"))
            for item in (result.get("content") or [])
            if isinstance(item, dict) and item.get("type") == "text"
        ]
        text = "\n".join(texts)
        raw: Any = None
        # MCP 的文本内容通常是 JSON 串；解析失败就保留原文，不吞掉信息
        for candidate in (text, *texts):
            try:
                raw = json.loads(candidate)
                break
            except (TypeError, ValueError):
                continue

        # 解包 {ok, data}：payload 给业务数据，envelope 原样保留便于排障
        if isinstance(raw, dict) and "ok" in raw:
            ok = bool(raw.get("ok"))
            return ToolResult(
                name=name,
                payload=raw.get("data"),
                text=text,
                # 协议说成功但业务说失败时，以业务为准：只看 MCP 的 isError 会漏判
                isError=not ok or bool(result.get("isError")),
                envelope=raw,
            )
        return ToolResult(name=name, payload=raw, text=text, isError=bool(result.get("isError")))

    # ── 传输 ────────────────────────────────────────────────────────────────
    def _notify(self, method: str, params: dict[str, Any]) -> None:
        self._write({"jsonrpc": "2.0", "method": method, "params": params})

    def _request(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        message_id = self._next_id
        self._next_id += 1
        self._write({"jsonrpc": "2.0", "id": message_id, "method": method, "params": params})
        return self._read_until(message_id)

    def _write(self, message: dict[str, Any]) -> None:
        process = self._process
        if process is None or process.stdin is None:
            raise WorkflowError("MCP_CALL_FAILED", "MCP server 未启动", details={"message": message.get("method")})
        try:
            process.stdin.write((json.dumps(message, ensure_ascii=False) + "\n").encode("utf-8"))
            process.stdin.flush()
        except (BrokenPipeError, OSError) as exc:
            raise WorkflowError(
                "MCP_CALL_FAILED",
                "MCP server 连接中断（进程可能已退出）",
                details={"method": message.get("method"), "error": str(exc)},
            ) from exc

    def _read_until(self, message_id: int) -> dict[str, Any]:
        """读到目标 id 的响应；通知/其它请求直接跳过。"""
        process = self._process
        if process is None or process.stdout is None:
            raise WorkflowError("MCP_CALL_FAILED", "MCP server 未启动")
        while True:
            line = process.stdout.readline()
            if not line:
                stderr = self._drain_stderr(process)
                raise WorkflowError(
                    "MCP_CALL_FAILED",
                    "MCP server 未返回响应就关闭了输出",
                    details={"stderr": stderr[-800:]},
                )
            try:
                message = json.loads(line.decode("utf-8", "replace"))
            except ValueError:
                continue
            if isinstance(message, dict) and message.get("id") == message_id:
                return message

    def _drain_stderr(self, process: Popen[bytes]) -> str:
        if process.stderr is None:
            return ""
        try:
            return process.stderr.read().decode("utf-8", "replace")
        except (OSError, ValueError):
            return ""


_SECRET_ARGUMENT_KEYS = {"password", "passwordenv", "token", "secret", "apikey", "api_key", "authorization"}


def _redact_arguments(value: Any, *, parent_key: str = "") -> Any:
    """脱敏 MCP 审计事件；inputs 内的值一律不落盘，避免账号等测试数据外泄。"""
    if isinstance(value, dict):
        return {
            str(key): "[REDACTED]"
            if str(key).lower() in _SECRET_ARGUMENT_KEYS or parent_key.lower() == "inputs"
            else _redact_arguments(item, parent_key=str(key))
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_redact_arguments(item, parent_key=parent_key) for item in value]
    return value


__all__ = [
    "CLIENT_INFO",
    "FLOW_TOOLS",
    "MCP_PROTOCOL_VERSION",
    "SECRET_KEYS",
    "McpSession",
    "ToolResult",
]
