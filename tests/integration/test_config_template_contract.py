"""配置模板必须覆盖项目实际读取的全部配置段。

代码里仍然读 ``prdFetch``（语雀抓取用 CDP 端口/浏览器）和 ``uiAutoAgent``
（外部 Harness 兼容模式）；模板漏掉它们，用户照模板配置就无法使用对应能力。
"""

from __future__ import annotations

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = ROOT / "config.example.yaml"


def _template() -> dict:
    payload = yaml.safe_load(TEMPLATE.read_text(encoding="utf-8"))
    assert isinstance(payload, dict)
    return payload


def test_template_declares_requirement_root() -> None:
    assert _template().get("requirementsRoot") == "requirements"


def test_template_keeps_internal_ui_automation_default() -> None:
    section = _template().get("uiAutomation") or {}
    assert section.get("mode") == "internal"
    assert section.get("reportsRoot")


def test_template_documents_prd_fetch_section() -> None:
    section = _template().get("prdFetch") or {}
    assert section.get("browser") == "auto"
    assert isinstance(section.get("cdpProxyPort"), int)


def test_template_keeps_legacy_ui_agent_section_for_compatibility() -> None:
    section = _template().get("uiAutoAgent") or {}
    assert section.get("mode") in {"mcp", "local"}
    assert "mcp" in section
    assert "workspaceRoot" in section
