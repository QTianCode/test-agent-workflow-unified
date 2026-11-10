"""工具⑤（UI 自动化）的只读门禁：判"编译/执行结论是否自洽、是否冒充已验证"。

不判 locator 质量，也不判用例是否值得自动化——那是 Agent 与人工的判断。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml


REPORT_NAME = "compile-report.yaml"
PASSING_STATUSES = ("ok",)
UNVERIFIED_STATUSES = ("blocked", "needs-review")


def _load_yaml(path: Path) -> dict[str, Any]:
    payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return payload if isinstance(payload, dict) else {}


def evaluate_automation(req_dir: Path | str) -> dict[str, Any]:
    root = Path(req_dir)
    report_path = root / "automation" / REPORT_NAME
    case_paths = sorted((root / "automation" / "cases").glob("*.yaml")) if (
        root / "automation" / "cases"
    ).is_dir() else []

    if not report_path.is_file() and not case_paths:
        return {
            "status": "ready",
            "blocked": False,
            "skipped": True,
            "metrics": {"caseCount": 0},
            "issues": [],
            "advisories": [],
        }

    issues: list[dict[str, Any]] = []
    advisories: list[dict[str, Any]] = []

    if not report_path.is_file():
        issues.append({
            "kind": "automation_report_missing",
            "severity": "blocking",
            "message": "存在自动化 case，但没有编译报告",
            "items": [str(path.name) for path in case_paths[:5]],
        })
        report = {}
    else:
        report = _load_yaml(report_path)

    entries = [item for item in report.get("testcases") or [] if isinstance(item, dict)]
    failures = [item for item in report.get("failures") or [] if isinstance(item, dict)]
    summary = report.get("summary") if isinstance(report.get("summary"), dict) else {}

    inconsistent: list[str] = []
    for entry in entries:
        status = str(entry.get("status") or "")
        if status in PASSING_STATUSES and (entry.get("issues") or []):
            inconsistent.append(f"{entry.get('testcaseId')}: status=ok 但仍有 {len(entry['issues'])} 个问题")
        if status in PASSING_STATUSES and not entry.get("casePath"):
            inconsistent.append(f"{entry.get('testcaseId')}: status=ok 但没有 casePath")
    if inconsistent:
        issues.append({
            "kind": "automation_status_inconsistent",
            "severity": "blocking",
            "message": "编译状态与问题清单矛盾，或声称成功却没有产物",
            "items": inconsistent,
        })

    blocked = [
        f"{entry.get('testcaseId')}: {entry.get('status')}"
        for entry in entries
        if str(entry.get("status") or "") in UNVERIFIED_STATUSES
    ]
    blocked.extend(
        f"{failure.get('sourcePath') or '未记录来源'}: 编译失败"
        for failure in failures
    )
    if blocked:
        advisories.append({
            "kind": "automation_needs_live_locator",
            "severity": "advisory",
            "message": "这些用例需在真实页面定位后回填语义 locator，当前不可视为已自动化",
            "items": blocked,
        })
    if summary and int(summary.get("total") or 0) > 0 and int(summary.get("compiled") or 0) == 0:
        advisories.append({
            "kind": "automation_zero_compiled",
            "severity": "advisory",
            "message": "本轮没有任何用例编译成功，覆盖不能计入自动化成果",
            "items": [
                f'total={summary.get("total")} compiled={summary.get("compiled")}'
                f' failed={summary.get("failed")}'
            ],
        })

    execution_dir = root / "automation" / "execution"
    has_execution = execution_dir.is_dir() and any(execution_dir.glob("*"))
    claimed = [
        entry
        for entry in entries
        if str(entry.get("verification") or "") == "已验证" or entry.get("executed") is True
    ]
    if claimed and not has_execution:
        issues.append({
            "kind": "automation_execution_unverified",
            "severity": "blocking",
            "message": "声称已验证，但没有执行产物",
            "items": [str(item.get("testcaseId")) for item in claimed],
        })

    metrics = {
        "caseCount": len(case_paths),
        "reportEntries": len(entries),
        "failureCount": len(failures),
        "compiled": int(summary.get("compiled") or 0),
        "okCount": sum(1 for entry in entries if entry.get("status") == "ok"),
        "blockedCount": sum(
            1 for entry in entries if str(entry.get("status")) in UNVERIFIED_STATUSES
        ),
    }
    return {
        "status": "blocked" if issues else "ready",
        "blocked": bool(issues),
        "skipped": False,
        "metrics": metrics,
        "issues": issues,
        "advisories": advisories,
    }
