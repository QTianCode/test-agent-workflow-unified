"""`workflow report`：一个目录一份报告，一个渲染器。

回归背景：`status` 曾经推荐 `workflow report <REQ_DIR>`，而 `report` 仍是占位命令
（退出码 3、`NOT_IMPLEMENTED`）——"推荐的下一步"根本执行不了。
"""

from __future__ import annotations

import json
from pathlib import Path

from app.workflow.compat import cli, demo, orchestrator, report
from app.workflow.compat.errors import EXIT_OK, EXIT_USAGE

REQUIRED_SECTIONS = (
    "## 1. 结论速览",
    "## 2. 运行概况",
    "## 3. 阶段状态",
    "## 4. 审核记录",
    "## 5. 失败与阻断",
    "## 6. 待重新审核",
    "## 7. 下一步",
    "## 8. 产物索引",
)

# 已实现的命令；status 推荐的动作必须落在其中
IMPLEMENTED = {"report", "run", "resume", "approve", "reject", "rerun", "doctor", "status", "compile"}


def _json_of(capsys) -> dict:
    return json.loads(capsys.readouterr().out)


def _run_offline_flow(req: Path, capsys) -> None:
    for argv in (
        ["run", str(req), "--offline", "--json"],
        ["approve", str(req), "--stage", "prd_analysis", "--json"],
        ["resume", str(req), "--offline", "--json"],
        ["approve", str(req), "--stage", "testcase_generation", "--json"],
        ["resume", str(req), "--offline", "--json"],
    ):
        cli.main(argv)
        capsys.readouterr()


def _report_json(req: Path, capsys) -> dict:
    cli.main(["report", str(req), "--json"])
    return _json_of(capsys)


# ── 不再是死路 ────────────────────────────────────────────────────────────────


def test_report_is_no_longer_a_placeholder(demo_requirement: Path, capsys):
    code = cli.main(["report", str(demo_requirement), "--json"])
    payload = _json_of(capsys)

    assert code == EXIT_OK
    assert payload["command"] == "report"


def test_status_next_action_points_at_a_working_command(demo_requirement: Path, capsys):
    """status 推荐的命令必须真的存在且可执行。"""
    _run_offline_flow(demo_requirement, capsys)

    parts = orchestrator.status(demo_requirement)["nextAction"]["command"].split()

    assert parts[0] == "workflow"
    assert parts[1] in IMPLEMENTED, f"status 推荐了未实现的命令：{parts[1]}"

    if parts[1] == "report":
        assert cli.main(["report", str(demo_requirement), "--json"]) == EXIT_OK
        capsys.readouterr()


def test_report_writes_delivery_md(demo_requirement: Path, capsys):
    payload = _report_json(demo_requirement, capsys)

    assert (demo_requirement / "DELIVERY.md").is_file()
    assert payload["written"].endswith("DELIVERY.md")


def test_report_json_stdout_is_pure_json(demo_requirement: Path, capsys):
    cli.main(["report", str(demo_requirement), "--json"])
    captured = capsys.readouterr()

    payload = json.loads(captured.out)
    assert payload["command"] == "report"
    assert captured.err == ""


def test_report_on_missing_directory_is_a_usage_error(tmp_path: Path, capsys):
    code = cli.main(["report", str(tmp_path / "nope"), "--json"])

    assert code == EXIT_USAGE
    assert _json_of(capsys)["error"]["code"] == "REQ_DIR_NOT_FOUND"


# ── 单一生产者 ────────────────────────────────────────────────────────────────


def test_demo_generator_and_report_render_identical_delivery(tmp_path: Path):
    """Demo 生成器与 `workflow report` 必须产出**逐字节相同**的 DELIVERY.md。

    否则 `workflow report demo` 会把 checked-in 的演示报告改坏——同一份产物两种内容。
    """
    req = tmp_path / "REQ-DEMO"
    demo.materialize_demo(req, mode="offline")
    generated = (req / "DELIVERY.md").read_text(encoding="utf-8")

    report.write_report(req)

    assert (req / "DELIVERY.md").read_text(encoding="utf-8") == generated


def test_report_is_location_independent(tmp_path: Path):
    """报告不得写机器路径：换个目录内容就得一样，否则既不能 diff 也不能归档。"""
    texts = []
    for name in ("first", "second"):
        req = tmp_path / name / "REQ-DEMO"
        demo.materialize_demo(req, mode="offline")
        report.write_report(req)
        texts.append((req / "DELIVERY.md").read_text(encoding="utf-8"))

    assert texts[0] == texts[1]
    assert str(tmp_path).replace("\\", "/") not in texts[0]


# ── 内容完整性 ────────────────────────────────────────────────────────────────


def test_report_renders_every_required_section(demo_requirement: Path):
    report.write_report(demo_requirement)
    text = (demo_requirement / "DELIVERY.md").read_text(encoding="utf-8")

    for section in REQUIRED_SECTIONS:
        assert section in text, section


def test_report_indexes_artifacts_by_category(demo_requirement: Path, capsys):
    artifacts = _report_json(demo_requirement, capsys)["artifacts"]

    assert "requirement/REQ-900-订单查询.yaml" in artifacts["requirement"]
    assert "testcases/TC-9001-按手机号查询订单.yaml" in artifacts["testcases"]
    assert "coverage/COV-900-订单查询覆盖矩阵.yaml" in artifacts["coverage"]


def test_report_lists_attempts_and_reuse_counts(demo_requirement: Path, capsys):
    _run_offline_flow(demo_requirement, capsys)
    cli.main(["resume", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()

    stages = _report_json(demo_requirement, capsys)["stages"]

    assert stages["compile"]["attempts"] == 1
    assert stages["source_check"]["reuseCount"] >= 1


def test_report_indexes_workflow_and_tool_run_records(demo_requirement: Path, capsys):
    cli.main(["run", str(demo_requirement), "--offline", "--json"])
    capsys.readouterr()

    cli.main(["report", str(demo_requirement), "--json"])
    payload = _json_of(capsys)
    text = (demo_requirement / "DELIVERY.md").read_text(encoding="utf-8")

    assert payload["runs"]["workflows"]
    assert payload["runs"]["tools"]
    assert "工具运行记录" in text
    assert payload["runs"]["tools"][0]["toolRunId"] in text


def test_report_records_approvals_and_their_bound_version(demo_requirement: Path, capsys):
    _run_offline_flow(demo_requirement, capsys)

    payload = _report_json(demo_requirement, capsys)
    text = (demo_requirement / "DELIVERY.md").read_text(encoding="utf-8")

    assert payload["approvals"], "审核记录不能被漏掉"
    assert all(record["outputHash"] for record in payload["approvals"])
    assert "绑定产物指纹" in text


# ── partial 语义 ──────────────────────────────────────────────────────────────


def test_report_explains_what_partial_means(demo_requirement: Path, capsys):
    """exitCode=0 + run.status=partial 时用户必须能一眼看出成败。"""
    _run_offline_flow(demo_requirement, capsys)

    conclusion = _report_json(demo_requirement, capsys)["conclusion"]

    assert conclusion["overall"] == "partial"
    assert conclusion["localStages"] == "completed"
    assert conclusion["uiExecution"] == "not-executed"
    assert conclusion["coverageWriteback"] == "not-executed"

    text = (demo_requirement / "DELIVERY.md").read_text(encoding="utf-8")
    assert "本地离线阶段：`completed`" in text
    assert "真实 UI 执行：`not-executed`" in text
    assert "`partial` 不是失败" in text


def test_report_lists_skipped_stages_with_their_reason(demo_requirement: Path, capsys):
    _run_offline_flow(demo_requirement, capsys)
    _report_json(demo_requirement, capsys)  # 报告要重新生成才包含运行状态

    text = (demo_requirement / "DELIVERY.md").read_text(encoding="utf-8")

    assert "跳过原因 `offline_mode`" in text


def _requirement_with_failing_coverage(tmp_path: Path) -> Path:
    """在 Demo 目录上换一份"含失败"的 COV，复用合法的 manifest 与产物。"""
    import yaml

    req = tmp_path / "REQ-900"
    demo.materialize_demo(req, mode="offline")
    (req / "coverage" / "COV-900-订单查询覆盖矩阵.yaml").write_text(
        yaml.safe_dump(
            {
                "schemaVersion": "testassets.v1",
                "id": "COV-900",
                "results": [
                    {
                        "testcaseId": "TC-9001",
                        "caseName": "按手机号查询订单",
                        "runId": "20260912-1000-na-abc123",
                        "status": "failed",
                        "attribution": "locator",
                        "failedStep": {"index": 7, "id": "open-menu", "title": "展开运营主菜单", "code": "NOT_FOUND"},
                        "error": {
                            "code": "NOT_FOUND",
                            "message": "locator matched no element",
                            "attributionSource": "code",
                            "attributionReason": "按错误码 NOT_FOUND 映射",
                        },
                        "retry": {
                            "attemptCount": 2,
                            "failedAttempts": 1,
                            "attempts": [{"attempt": 1, "code": "NOT_FOUND", "outcome": "abandoned", "reason": "non-retryable:NOT_FOUND"}],
                            "recovered": False,
                            "owner": "harness",
                        },
                        "evidence": [{"kind": "screenshot", "path": "evidence/attempt-001/screenshots/open-menu.png"}],
                    },
                    {"testcaseId": "TC-9002", "caseName": "手机号格式非法时提示", "runId": "20260912-1000-na-abc123", "status": "passed"},
                ],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    return req


def test_report_surfaces_failure_attribution_and_evidence(tmp_path: Path):
    """报告必须能回答"该找谁修、断在哪一步"，不要求人去翻 harness 原始报告。"""
    req = _requirement_with_failing_coverage(tmp_path)

    report.write_report(req)
    text = (req / "DELIVERY.md").read_text(encoding="utf-8")

    assert "### 失败归因" in text
    assert "定位失效（`locator`）" in text
    assert "改自动化用例" in text, "要说清该找谁修"
    assert "失败步骤：第 7 步" in text
    assert "locator matched no element" in text
    assert "归因依据：按错误码 NOT_FOUND 映射" in text
    assert "重试：执行 2 次" in text
    assert "evidence/attempt-001/screenshots/open-menu.png" in text


def test_report_puts_failures_before_passes(tmp_path: Path):
    req = _requirement_with_failing_coverage(tmp_path)

    report.write_report(req)
    text = (req / "DELIVERY.md").read_text(encoding="utf-8")

    table = text.split("| 用例 | case | 状态 | 归因 | runId |", 1)[1]
    assert table.index("TC-9001") < table.index("TC-9002")


def test_demo_report_keeps_no_failure_section_when_everything_passes(demo_requirement: Path):
    """全绿时不该出现空的失败归因章节——报告里的空标题会让人以为漏了内容。"""
    report.write_report(demo_requirement)
    text = (demo_requirement / "DELIVERY.md").read_text(encoding="utf-8")

    assert "### 失败归因" not in text


def test_demo_report_says_it_is_simulated_and_not_started(demo_requirement: Path):
    """Demo 目录没跑过编排：报告必须说清"产物已生成但编排未开始、执行是模拟的"。"""
    report.write_report(demo_requirement)
    text = (demo_requirement / "DELIVERY.md").read_text(encoding="utf-8")

    assert "尚未运行编排" in text
    assert "来自模拟" in text
    assert "离线模拟" in text
