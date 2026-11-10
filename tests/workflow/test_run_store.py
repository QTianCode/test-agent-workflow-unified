from __future__ import annotations

import json
from pathlib import Path

import yaml

from app.workflow.compat.run_store import RunStore


def test_tool_run_is_archived_under_requirement_and_indexed(tmp_path: Path):
    requirements_root = tmp_path / "requirements"
    req = requirements_root / "REQ-027-user-lock-order"
    req.mkdir(parents=True)
    (req / "manifest.yaml").write_text("reqId: REQ-027\ntitle: 用户锁单\n", encoding="utf-8")

    store = RunStore(requirements_root)
    run = store.start_tool_run(req, tool="completeness_review", invocation_mode="standalone")
    run.record_input({"assets": ["testcases/TC-02701.yaml"]})
    run.append_event("analysis-started", status="running")
    report = run.finalize(
        status="passed",
        outputs=["review/REV-02701.yaml"],
        summary="完成用例与代码完成度评审",
    )

    assert run.root.parent.name == "completeness-review"
    assert run.root.parent.parent.name == "tools"
    assert run.root.is_relative_to(req / "runs" / "tools")
    assert report == run.root / "REPORT.md"
    assert report.is_file()
    assert (run.root / "run.yaml").is_file()
    assert (run.root / "input.json").is_file()
    assert (run.root / "output-index.json").is_file()
    assert (run.root / "events.jsonl").is_file()

    manifest = yaml.safe_load((req / "manifest.yaml").read_text(encoding="utf-8"))
    indexed = manifest["runs"]["tools"][-1]
    assert indexed["toolRunId"] == run.run_id
    assert indexed["status"] == "passed"
    assert indexed["report"].endswith("/REPORT.md")


def test_unrelated_run_uses_run_container_inside_requirements(tmp_path: Path):
    requirements_root = tmp_path / "requirements"
    store = RunStore(requirements_root)

    container = store.create_standalone_container("completeness-review")
    run = store.start_tool_run(container, tool="completeness_review")
    run.finalize(status="blocked", summary="缺少代码仓库输入")

    assert container.parent == requirements_root
    assert container.name.startswith("RUN-")
    assert run.root.is_relative_to(requirements_root)
    assert not run.root.is_relative_to(tmp_path / "runs")


def test_workflow_run_references_tool_runs(tmp_path: Path):
    requirements_root = tmp_path / "requirements"
    req = requirements_root / "REQ-027"
    req.mkdir(parents=True)
    store = RunStore(requirements_root)

    workflow = store.start_workflow_run(req, command="run")
    tool = store.start_tool_run(req, tool="compile", workflow_run_id=workflow.run_id)
    tool.finalize(status="passed", outputs=["automation/case-tc-027.yaml"])
    workflow.attach_tool_run(stage="compile", tool_run=tool)
    delivery = workflow.finalize(status="completed")

    assert delivery.name == "DELIVERY.md"
    assert delivery.is_file()
    stage_index = json.loads((workflow.root / "stage-index.json").read_text(encoding="utf-8"))
    assert stage_index["stages"][0]["toolRunId"] == tool.run_id


def test_failed_tool_run_still_writes_report(tmp_path: Path):
    requirements_root = tmp_path / "requirements"
    req = requirements_root / "REQ-027"
    req.mkdir(parents=True)
    run = RunStore(requirements_root).start_tool_run(req, tool="ui_automation")

    report = run.finalize(
        status="failed",
        errors=[{"code": "MCP_CALL_FAILED", "message": "server closed"}],
    )

    text = report.read_text(encoding="utf-8")
    assert "MCP_CALL_FAILED" in text
    assert "failed" in text
