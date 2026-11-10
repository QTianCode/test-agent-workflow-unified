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


_TEXT_SUFFIXES = {
    ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".java", ".kt", ".go",
    ".rb", ".rs", ".php", ".cs", ".vue", ".svelte", ".md", ".yaml", ".yml",
    ".json", ".html", ".css", ".scss", ".sh", ".ps1", ".sql",
}
_MAX_FILE_BYTES = 2_000_000
_MAX_HITS_PER_TERM = 200


def _search(root: Path, terms: list[str]) -> list[str]:
    matches: set[str] = set()
    for term in terms:
        if not term:
            continue
        found = _git_grep(root, term)
        if not found:
            found = _ripgrep(root, term)
        if not found:
            found = _python_scan(root, term)
        matches.update(found)
    return sorted(matches)


def _git_grep(root: Path, term: str) -> list[str]:
    """``--untracked`` 让未提交的新文件也能被检索到；否则改动会被误判为未实现。"""
    try:
        result = subprocess.run(
            ["git", "-C", str(root), "grep", "-n", "-I", "--untracked", "-e", term, "--", "."],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError:
        return []
    return result.stdout.splitlines() if result.returncode == 0 else []


def _ripgrep(root: Path, term: str) -> list[str]:
    try:
        result = subprocess.run(
            ["rg", "-n", "-I", "--glob", "!.git", term, str(root)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError:
        return []
    return result.stdout.splitlines() if result.returncode == 0 else []


def _python_scan(root: Path, term: str) -> list[str]:
    """无 git、无 ripgrep 时的兜底检索，保证工具不依赖外部命令。"""
    hits: list[str] = []
    for path in sorted(root.rglob("*")):
        if len(hits) >= _MAX_HITS_PER_TERM:
            break
        if not path.is_file():
            continue
        if ".git" in path.parts or "node_modules" in path.parts:
            continue
        if path.suffix.lower() not in _TEXT_SUFFIXES:
            continue
        try:
            if path.stat().st_size > _MAX_FILE_BYTES:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            if term in line:
                hits.append(f"{path.relative_to(root).as_posix()}:{lineno}:{line.strip()}")
                if len(hits) >= _MAX_HITS_PER_TERM:
                    break
    return hits
