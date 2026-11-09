from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any


def analyze_testcases(repo: str | Path, testcases: list[dict[str, Any]]) -> dict[str, Any]:
    root = Path(repo)
    findings: list[dict[str, Any]] = []
    suggestions: list[dict[str, Any]] = []

    for testcase in testcases:
        testcase_id = str(testcase.get("id") or "unknown")
        terms = [str(item) for item in testcase.get("searchTerms") or [] if str(item)]
        if not terms:
            terms = [str(testcase.get("title") or "")]
        matches = _search(root, terms)
        if matches:
            findings.append(
                {
                    "testcaseId": testcase_id,
                    "verdict": "pass",
                    "codePath": matches[:10],
                    "issues": [],
                    "confidence": "静态推断",
                }
            )
        else:
            findings.append(
                {
                    "testcaseId": testcase_id,
                    "verdict": "not-covered",
                    "codePath": [],
                    "issues": [
                        {
                            "severity": "medium",
                            "description": "未通过确定性符号/文本检索定位到对应代码实现",
                            "confidence": "静态推断",
                        }
                    ],
                    "confidence": "静态推断",
                }
            )
            suggestions.append(
                {
                    "scenario": f"补充核对：{testcase.get('title') or testcase_id}",
                    "reason": "当前代码检索未定位到实现，需人工确认是否存在不同命名或缺失实现",
                    "priority": "P2",
                    "status": "proposed",
                    "relatedTestcaseIds": [testcase_id],
                }
            )

    return {
        "verification": "静态推断",
        "findings": findings,
        "supplementalTestSuggestions": suggestions,
        "summary": f"共评审 {len(findings)} 条用例，已定位 {sum(item['verdict'] == 'pass' for item in findings)} 条",
    }


def _search(root: Path, terms: list[str]) -> list[str]:
    matches: set[str] = set()
    for term in terms:
        if not term:
            continue
        try:
            result = subprocess.run(
                ["git", "-C", str(root), "grep", "-n", "-I", "-e", term, "--", "."],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )
        except OSError:
            continue
        if result.returncode == 0:
            matches.update(result.stdout.splitlines())
        else:
            try:
                fallback = subprocess.run(
                    ["rg", "-n", "-I", "--glob", "!.git", term, str(root)],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    check=False,
                )
            except OSError:
                fallback = None
            if fallback is not None and fallback.returncode == 0:
                matches.update(fallback.stdout.splitlines())
    return sorted(matches)
