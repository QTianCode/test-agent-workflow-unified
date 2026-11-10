from pathlib import Path

import yaml

from app.ui_automation.automation_gate import evaluate_automation


def _kinds(result):
    return {item["kind"] for item in result["issues"]}


def _advisories(result):
    return {item["kind"] for item in result["advisories"]}


def _write_report(req_dir: Path, entries: list[dict]) -> None:
    (req_dir / "automation").mkdir(parents=True, exist_ok=True)
    (req_dir / "automation" / "compile-report.yaml").write_text(
        yaml.safe_dump(
            {"schemaVersion": "compile-report.v1", "testcases": entries},
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )


def test_no_automation_artifacts_is_skipped(tmp_path: Path) -> None:
    result = evaluate_automation(tmp_path)

    assert result["status"] == "ready"
    assert result["skipped"] is True


def test_cases_without_report_block(tmp_path: Path) -> None:
    cases = tmp_path / "automation" / "cases"
    cases.mkdir(parents=True)
    (cases / "case-001.yaml").write_text("name: case-001\n", encoding="utf-8")

    result = evaluate_automation(tmp_path)

    assert "automation_report_missing" in _kinds(result)


def test_ok_status_with_issues_blocks(tmp_path: Path) -> None:
    _write_report(
        tmp_path,
        [
            {
                "testcaseId": "asset-tc-001",
                "caseName": "asset-tc-001",
                "casePath": "automation/cases/case-001.yaml",
                "status": "ok",
                "issues": [{"code": "X", "message": "still broken"}],
            }
        ],
    )

    result = evaluate_automation(tmp_path)

    assert "automation_status_inconsistent" in _kinds(result)


def test_compile_failures_are_reported_as_advisory(tmp_path: Path) -> None:
    (tmp_path / "automation").mkdir(parents=True)
    (tmp_path / "automation" / "compile-report.yaml").write_text(
        yaml.safe_dump(
            {
                "schemaVersion": "compile-report.v1",
                "summary": {"total": 2, "compiled": 0, "needsReview": 0, "failed": 2},
                "testcases": [],
                "failures": [
                    {"sourcePath": "testcase/a.yaml", "issues": [{"message": "nl"}]},
                    {"sourcePath": "testcase/b.yaml", "issues": [{"message": "nl"}]},
                ],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    result = evaluate_automation(tmp_path)

    assert result["status"] == "ready"
    assert "automation_needs_live_locator" in _advisories(result)
    assert "automation_zero_compiled" in _advisories(result)
    assert result["metrics"]["failureCount"] == 2


def test_blocked_case_is_advisory(tmp_path: Path) -> None:
    _write_report(
        tmp_path,
        [
            {
                "testcaseId": "asset-tc-002",
                "caseName": None,
                "casePath": None,
                "status": "blocked",
                "issues": [{"code": "CASE_COMPILE_FAILED", "message": "nl locator"}],
            }
        ],
    )

    result = evaluate_automation(tmp_path)

    assert "automation_needs_live_locator" in _advisories(result)
    assert result["status"] == "ready"


def test_verified_claim_without_execution_blocks(tmp_path: Path) -> None:
    _write_report(
        tmp_path,
        [
            {
                "testcaseId": "asset-tc-003",
                "caseName": "asset-tc-003",
                "casePath": "automation/cases/case-003.yaml",
                "status": "ok",
                "issues": [],
                "verification": "已验证",
            }
        ],
    )

    result = evaluate_automation(tmp_path)

    assert "automation_execution_unverified" in _kinds(result)


def test_verified_claim_with_execution_artifact_passes(tmp_path: Path) -> None:
    _write_report(
        tmp_path,
        [
            {
                "testcaseId": "asset-tc-004",
                "caseName": "asset-tc-004",
                "casePath": "automation/cases/case-004.yaml",
                "status": "ok",
                "issues": [],
                "verification": "已验证",
            }
        ],
    )
    execution = tmp_path / "automation" / "execution"
    execution.mkdir(parents=True)
    (execution / "run-001.yaml").write_text("status: passed\n", encoding="utf-8")

    result = evaluate_automation(tmp_path)

    assert result["status"] == "ready"
