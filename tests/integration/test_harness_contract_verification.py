"""用内化 Harness 的真实 schema + dry-run 校验编译器产出。

这是旧项目 `tools/verify_against_harness.mjs` 的等价物：本地 schema 只镜像契约子集，
"本地通过"不等于"Harness 认"，必须对着真实构建产物跑一遍。
"""

import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

from app.workflow.service import ToolRequest, UnifiedWorkflowService


ROOT = Path(__file__).resolve().parents[2]
HARNESS_DIST = ROOT / "app" / "ui_automation" / "packages" / "harness" / "dist" / "src"
SCRIPT = ROOT / "app" / "ui_automation" / "tools" / "verify_against_harness.mjs"

pytestmark = pytest.mark.skipif(
    not HARNESS_DIST.is_dir() or shutil.which("node") is None,
    reason="内部 Harness 未构建或缺少 node，跳过契约校验",
)


def _case() -> dict:
    return {
        "id": "asset-tc-smoke-001",
        "title": "锁单状态展示",
        "priority": "P1",
        "type": "functional",
        "expectedResult": "页面展示履约中状态",
        "steps": [
            {
                "step": 1,
                "action": "navigate",
                "target": {
                    "url": "https://axure.nlark.com/prod/axure/c714b599-aad3-4eab-8d2a-fc92a7d87310/index.html"
                },
            },
            {"step": 2, "action": "click", "target": {"kind": "text", "text": "履约中"}},
        ],
        "expected": [{"kind": "visible", "locator": {"kind": "text", "text": "履约中"}}],
    }


def test_compiled_case_passes_real_harness_dry_run(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(tmp_path / "requirements")

    result = service.run_ui_automation(
        ToolRequest(requirement_id="REQ-SMOKE", inputs={"testcase": _case()})
    )

    assert result.status == "awaiting_review"
    report_path = tmp_path / "requirements" / "REQ-SMOKE" / "automation" / "compile-report.yaml"
    report = yaml.safe_load(report_path.read_text(encoding="utf-8"))
    entry = report["testcases"][0]
    assert entry["status"] == "ok", entry.get("issues")

    cases_dir = tmp_path / "requirements" / "REQ-SMOKE" / "automation" / "cases"
    completed = subprocess.run(
        ["node", str(SCRIPT), str(cases_dir)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    assert completed.returncode == 0, (completed.stdout or "") + (completed.stderr or "")
    assert "[PASS]" in completed.stdout
