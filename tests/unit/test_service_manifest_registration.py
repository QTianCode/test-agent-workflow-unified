"""工具②~⑤ 写资产时必须把产物登记进 manifest.assets。

``workflow status``、``workflow report`` 和 DELIVERY.md 都从 manifest 读资产清单；
只写文件不登记，会让新管线的产物在旧编排层里"不存在"。
"""

from __future__ import annotations

from pathlib import Path

import yaml

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def _requirements(tmp_path: Path) -> Path:
    return tmp_path / "requirements"


def _manifest(req_dir: Path) -> dict:
    payload = yaml.safe_load((req_dir / "manifest.yaml").read_text(encoding="utf-8"))
    assert isinstance(payload, dict)
    return payload


def test_testcase_generation_registers_asset_in_manifest(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(_requirements(tmp_path))
    result = service.run_testcase_generation(
        ToolRequest(
            requirement_id="REQ-1",
            inputs={
                "title": "订单详情正常展示",
                "asset": {
                    "id": "asset-tc-001",
                    "title": "订单详情正常展示",
                    "steps": [],
                    "expected": [],
                },
            },
        )
    )

    manifest = _manifest(result.asset_path.parent.parent)
    registered = manifest.get("assets", {}).get("testcases") or []
    assert "testcase/订单详情正常展示.yaml" in registered
    assert manifest["reqId"] == "REQ-1"


def test_code_review_registers_asset_in_manifest(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(_requirements(tmp_path))
    result = service.run_code_review(
        ToolRequest(
            requirement_id="REQ-2",
            inputs={
                "asset": {
                    "id": "asset-imp-001",
                    "title": "code-review",
                    "baseBranch": "main",
                    "changeBranch": "HEAD",
                }
            },
        )
    )

    manifest = _manifest(result.asset_path.parent.parent)
    assert "review/code-review.yaml" in (manifest.get("assets", {}).get("impact") or [])


def test_registration_accumulates_without_duplicating(tmp_path: Path) -> None:
    service = UnifiedWorkflowService(_requirements(tmp_path))
    request = ToolRequest(
        requirement_id="REQ-3",
        inputs={"title": "同一条用例", "asset": {"id": "asset-tc-001", "title": "同一条用例"}},
    )

    first = service.run_testcase_generation(request)
    service.run_testcase_generation(request)

    registered = _manifest(first.asset_path.parent.parent)["assets"]["testcases"]
    assert registered.count("testcase/同一条用例.yaml") == 1
