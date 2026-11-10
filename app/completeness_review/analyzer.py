from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Any


_IDENTIFIER_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]{2,}")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]{2,8}")


def collect_evidence(
    repo: str | Path, testcases: list[dict[str, Any]]
) -> dict[str, Any]:
    """为每条用例收集检索证据；不下结论，判定由 Agent 按 SKILL 给出。"""
    root = Path(repo)
    files = _read_text_files(root)
    evidence: list[dict[str, Any]] = []
    for testcase in testcases:
        testcase_id = str(testcase.get("id") or "unknown")
        terms = [str(item) for item in testcase.get("searchTerms") or [] if str(item)]
        term_source = "searchTerms"
        if not terms:
            terms = _fallback_terms(testcase)
            term_source = "derived"
        ranked = _rank_terms(files, terms)
        evidence.append(
            {
                "testcaseId": testcase_id,
                "terms": [item["term"] for item in ranked][:6],
                "termSource": term_source,
                "hits": [hit for item in ranked for hit in item["hits"]][:8],
            }
        )
    matched = sum(1 for item in evidence if item["hits"])
    return {
        "verification": "静态推断",
        "evidence": evidence,
        "summary": f"共检索 {len(evidence)} 条用例，检索到候选代码位置 {matched} 条",
    }


_CJK_SEGMENT_RE = re.compile(r"[\u4e00-\u9fff]+")
_SEGMENT_SPLIT_RE = re.compile(r"[^\w\u4e00-\u9fff]+")
_MAX_CANDIDATES = 60


def _candidate_terms(text: str) -> list[str]:
    """从用例文本里抽候选检索词。

    中文按标点切段后取 2–4 字 n-gram——整段切片几乎命中不了代码里的短词
    （例如「履约中状态与锁单」不会出现在代码里，而「履约中」会）。
    """
    candidates: list[str] = []
    for identifier in _IDENTIFIER_RE.findall(text):
        candidates.append(identifier)
    for segment in _SEGMENT_SPLIT_RE.split(text):
        segment = segment.strip()
        if not segment:
            continue
        if _CJK_SEGMENT_RE.fullmatch(segment):
            for size in (4, 3, 2):
                for start in range(0, max(len(segment) - size + 1, 0)):
                    piece = segment[start:start + size]
                    if len(piece) == size:
                        candidates.append(piece)
        elif 2 <= len(segment) <= 12:
            candidates.append(segment)
    seen: set[str] = set()
    unique: list[str] = []
    for item in candidates:
        if item and item not in seen:
            seen.add(item)
            unique.append(item)
        if len(unique) >= _MAX_CANDIDATES:
            break
    return unique


def _fallback_terms(testcase: dict[str, Any]) -> list[str]:
    """用例没有 searchTerms 时，从标题/预期/步骤里抽候选词。"""
    parts = [str(testcase.get("title") or ""), str(testcase.get("expectedResult") or "")]
    for step in testcase.get("steps") or []:
        if isinstance(step, dict):
            target = step.get("target") or {}
            parts.append(str(target.get("description") or target.get("text") or ""))
    for assertion in testcase.get("expected") or []:
        if isinstance(assertion, dict):
            locator = assertion.get("locator") or {}
            parts.append(str(locator.get("text") or locator.get("description") or ""))
    return _candidate_terms(" ".join(parts))


_IGNORED_DIRS = {".git", "node_modules", "__pycache__", "dist", "build", ".venv"}


def _read_text_files(root: Path) -> list[tuple[str, list[str]]]:
    files: list[tuple[str, list[str]]] = []
    if not root.is_dir():
        return files
    for path in sorted(root.rglob("*")):
        if len(files) >= 2000:
            break
        if not path.is_file() or any(part in _IGNORED_DIRS for part in path.parts):
            continue
        if path.suffix.lower() not in _TEXT_SUFFIXES:
            continue
        try:
            if path.stat().st_size > _MAX_FILE_BYTES:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        files.append((path.relative_to(root).as_posix(), text.splitlines()))
    return files


def _rank_terms(
    files: list[tuple[str, list[str]]], terms: list[str]
) -> list[dict[str, Any]]:
    """按命中数排序候选词，命中多的更可能是真实实现符号。"""
    ranked: list[dict[str, Any]] = []
    for term in terms:
        hits: list[str] = []
        for relative, lines in files:
            for lineno, line in enumerate(lines, 1):
                if term in line:
                    hits.append(f"{relative}:{lineno}:{line.strip()[:160]}")
                    if len(hits) >= _MAX_HITS_PER_TERM:
                        break
            if len(hits) >= _MAX_HITS_PER_TERM:
                break
        if hits:
            ranked.append({"term": term, "hits": hits[:8]})
    ranked.sort(key=lambda item: len(item["hits"]), reverse=True)
    return ranked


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
