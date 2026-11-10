"""ui-auto-agent 接入层：MCP 握手、工具白名单、工作区构建。

**只做零风险探测**（`list_cases` 读文件系统、`get_case` 读定义）。
真实执行（`start_flow`）会打真实站点，不放进自动化测试——那需要人工决定时机。

依赖外部项目（`D:/ui-auto-agent`），缺目录时整文件跳过。
可用环境变量 `UI_AUTO_AGENT_HOME` 覆盖外部项目根。
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from app.workflow.compat import ui_agent
from app.workflow.compat.errors import WorkflowError

UI_AGENT_HOME = Path(os.environ.get("UI_AUTO_AGENT_HOME", "D:/ui-auto-agent"))
MCP_ENTRY = UI_AGENT_HOME / "packages" / "mcp-server" / "dist" / "src" / "index.js"

pytestmark = pytest.mark.skipif(
    not MCP_ENTRY.is_file(), reason=f"ui-auto-agent MCP server 未构建（{MCP_ENTRY}）"
)


@pytest.fixture
def session():
    mcp = ui_agent.McpSession(
        command="node",
        args=[str(MCP_ENTRY)],
        env={"UI_AUTO_AGENT_WORKSPACE_ROOT": str(UI_AGENT_HOME)},
        timeout_s=60,
    )
    with mcp:
        yield mcp


# ── 会话级 ────────────────────────────────────────────────────────────────────


def test_handshake_succeeds_and_list_cases_reads_the_real_workspace(session):
    """握手能通、并且真读到外部项目自己的 case。"""
    result = session.call("list_cases")

    assert result.ok, result.error_message
    # payload 是解包后的 data（服务器把业务结果包在 {ok, data} 里）
    assert isinstance(result.payload, dict)
    assert result.payload.get("cases"), "应读到外部项目的真实 case 列表"


def test_envelope_is_preserved_for_troubleshooting(session):
    """解包后仍要保留原始信封，排障时能回答"服务器到底回了什么"。"""
    result = session.call("list_cases")

    assert result.envelope is not None
    assert result.envelope["ok"] is True
    assert set(result.payload) <= set(result.envelope["data"])


def test_reading_a_real_case_definition_round_trips(session):
    """取一份真实 case 定义，确认结构化内容能回来。"""
    listing = session.call("list_cases")
    name = listing.payload["cases"][0]

    result = session.call("get_case", {"case_name": name, "source": "case"})

    assert result.ok, result.error_message
    assert result.payload.get("schemaVersion") == "case.v1"


def test_business_level_failure_is_surfaced_as_an_error(session):
    """服务器用 `ok: false` 表达工具失败——不能因为 MCP 协议成功就当它成功。"""
    result = session.call("get_case", {"case_name": "这个case不存在-xyz", "source": "case"})

    assert result.ok is False
    assert result.error_message.strip(), "失败必须给出可读原因"


# ── 边界 ──────────────────────────────────────────────────────────────────────


def test_session_level_tools_are_refused():
    """越界即拒：session 级工具属于"自己驱动浏览器"，本仓库不该用。

    这条断言的作用是防止后来者图省事直接调 `click`/`assert`，
    把 Harness 的职责搬到本仓库。
    """
    mcp = ui_agent.McpSession(command="node", args=[str(MCP_ENTRY)])

    with pytest.raises(WorkflowError) as excinfo:
        mcp.call("click", {"session_id": "s", "locator": {"kind": "text", "text": "x"}})
    assert excinfo.value.code == "MCP_CALL_FAILED"
    assert "非 flow 级工具" in excinfo.value.message

    with pytest.raises(WorkflowError):
        mcp.call("create_session", {})


def test_missing_server_binary_is_a_clear_error(tmp_path: Path):
    """server 启动失败要给结构化错误，而不是裸 FileNotFoundError。"""
    mcp = ui_agent.McpSession(command="node", args=[str(tmp_path / "nope.js")])

    with pytest.raises(WorkflowError) as excinfo:
        mcp.start()

    assert excinfo.value.code == "MCP_CALL_FAILED"


def test_invalid_command_is_a_clear_error():
    mcp = ui_agent.McpSession(command="definitely-not-a-real-binary-xyz", args=[])

    with pytest.raises(WorkflowError) as excinfo:
        mcp.start()

    assert excinfo.value.code == "MCP_CALL_FAILED"


# ── 白名单本身 ────────────────────────────────────────────────────────────────


def test_whitelist_contains_only_flow_level_tools():
    """白名单必须只含 flow 级能力；混进 session 级动作要能立刻发现。"""
    forbidden = {
        "create_session",
        "close_session",
        "click",
        "type",
        "assert",
        "navigate",
        "snapshot",
        "screenshot",
        "read_text",
        "upload",
        "drag",
    }

    assert not (ui_agent.FLOW_TOOLS & forbidden)
    # 计划里点名的执行链路必须在白名单内
    assert {"get_capabilities", "dry_run_flow", "start_flow", "get_flow_report", "get_visual_request", "resume_flow"} <= ui_agent.FLOW_TOOLS


def test_mcp_call_can_write_a_sanitized_audit_event(tmp_path: Path):
    events = []
    mcp = ui_agent.McpSession(command="node", args=[], event_sink=events.append)
    mcp._request = lambda method, params: {"result": {"content": [{"type": "text", "text": '{"ok": true, "data": {"flowRunId": "FLOW-1"}}'}]}}

    result = mcp.call("start_flow", {"inputs": {"password": "secret", "phone": "13800000000"}})

    assert result.ok
    assert events[0]["tool"] == "start_flow"
    assert events[0]["status"] == "passed"
    assert events[0]["arguments"]["inputs"]["password"] == "[REDACTED]"
    assert events[0]["arguments"]["inputs"]["phone"] == "[REDACTED]"
    assert events[0]["flowRunId"] == "FLOW-1"
