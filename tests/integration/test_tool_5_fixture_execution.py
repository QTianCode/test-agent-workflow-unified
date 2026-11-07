from __future__ import annotations

import functools
import http.server
import socket
import threading
from pathlib import Path

import pytest

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.mark.skipif(
    not (Path(__file__).parents[2] / "app/ui_automation/packages/mcp-server/dist/src/index.js").is_file(),
    reason="internal UI MCP server is not built",
)
def test_ui_automation_executes_against_local_fixture(tmp_path: Path) -> None:
    fixture_root = tmp_path / "site"
    fixture_root.mkdir()
    (fixture_root / "order.html").write_text(
        '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>订单列表</h1></body></html>',
        encoding="utf-8",
    )
    port = _free_port()
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(fixture_root))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        result = UnifiedWorkflowService(tmp_path / "requirements").run_ui_automation(
            ToolRequest(
                requirement_id="REQ-900",
                inputs={
                    "execute": True,
                    "mcpEnv": {"URL_ALLOWLIST": "localhost,127.0.0.1"},
                    "testcase": {
                        "id": "TC-9001",
                        "title": "本地订单列表",
                        "expectedResult": "订单列表可见",
                        "steps": [
                            {
                                "step": 1,
                                "action": "navigate",
                                "target": {"url": f"http://127.0.0.1:{port}/order.html"},
                            }
                        ],
                        "expected": [
                            {
                                "kind": "visible",
                                "locator": {"kind": "text", "text": "订单列表"},
                            }
                        ],
                    },
                },
            )
        )
    finally:
        server.shutdown()
        server.server_close()

    assert result.status == "passed", result.message
    assert result.tool_run.report_path.is_file()
