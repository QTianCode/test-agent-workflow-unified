from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Any


_HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")
_DEF_RE = re.compile(r"^\s*def\s+([A-Za-z_]\w*)")
_FUNC_RANGES_CACHE: dict[tuple[str, str], list[tuple[str, int, int]]] = {}


def collect_impact_evidence(
    repo: str | Path,
    *,
    base_branch: str = "main",
    change_branch: str = "HEAD",
) -> dict[str, Any]:
    """收集分支差异证据（逐文件变更行、受影响符号），不下结论。"""
    root = Path(repo)
    warnings: list[str] = []
    if not _is_git_repo(root):
        warnings.append(f"不是 Git 仓库：{root}")
        return _evidence([], base_branch, change_branch, warnings)

    diff = _git(root, "diff", "--no-ext-diff", "--unified=3", f"{base_branch}...{change_branch}")
    if diff is None:
        warnings.append(f"无法读取分支差异：{base_branch}...{change_branch}")
        return _evidence([], base_branch, change_branch, warnings)

    files = _parse_diff(root, change_branch, diff)
    return _evidence(files, base_branch, change_branch, warnings)


def _evidence(
    files: list[dict[str, Any]],
    base_branch: str,
    change_branch: str,
    warnings: list[str],
) -> dict[str, Any]:
    added = sum(len(item["added"]) for item in files)
    removed = sum(len(item["removed"]) for item in files)
    return {
        "verification": "静态推断",
        "baseBranch": base_branch,
        "changeBranch": change_branch,
        "files": files,
        "warnings": warnings,
        "summary": f"变更文件 {len(files)} 个，新增 {added} 行、删除 {removed} 行",
    }


def _parse_diff(root: Path, change_branch: str, diff: str) -> list[dict[str, Any]]:
    files: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    added: list[str] = []
    removed: list[str] = []
    changed_new_lines: list[int] = []
    new_line_no = 0

    def flush() -> None:
        nonlocal current, added, removed, changed_new_lines
        if current is None:
            return
        content = _read_at_change(root, change_branch, current["file"]) or ""
        current["added"] = added
        current["removed"] = removed
        current["changedSymbols"] = _symbols_for_lines(
            current["file"], content, changed_new_lines
        )
        files.append(current)
        added, removed, changed_new_lines = [], [], []

    for line in diff.splitlines():
        if line.startswith("diff --git "):
            flush()
            path = line.split(" b/", 1)[-1] if " b/" in line else line.split()[-1]
            current = {"file": path}
            new_line_no = 0
        elif line.startswith("@@"):
            match = _HUNK_RE.match(line)
            new_line_no = int(match.group(1)) if match else new_line_no
        elif current is None:
            continue
        elif line.startswith("+") and not line.startswith("+++"):
            added.append(line[1:].rstrip())
            changed_new_lines.append(new_line_no)
            new_line_no += 1
        elif line.startswith("-") and not line.startswith("---"):
            removed.append(line[1:].rstrip())
        else:
            new_line_no += 1
    flush()
    return files


def _symbols_for_lines(
    path: str, content: str, changed_lines: list[int]
) -> list[dict[str, Any]]:
    """把变更行映射到所属函数，给出「改了哪个符号、改了几行」。"""
    if not content or not changed_lines:
        return []
    key = (path, content[:200])
    ranges = _FUNC_RANGES_CACHE.get(key)
    if ranges is None:
        ranges = []
        lines = content.splitlines()
        starts = [
            (index + 1, match.group(1))
            for index, line in enumerate(lines)
            if (match := _DEF_RE.match(line))
        ]
        for position, (start, name) in enumerate(starts):
            end = starts[position + 1][0] - 1 if position + 1 < len(starts) else len(lines)
            ranges.append((name, start, end))
        _FUNC_RANGES_CACHE[key] = ranges
    result: list[dict[str, Any]] = []
    for name, start, end in ranges:
        hits = [line for line in changed_lines if start <= line <= end]
        if hits:
            result.append({"symbol": name, "changedLines": len(hits), "span": [start, end]})
    return result


def analyze_repository(
    repo: str | Path,
    *,
    base_branch: str = "main",
    change_branch: str = "HEAD",
) -> dict[str, Any]:
    root = Path(repo)
    warnings: list[str] = []
    changes: list[dict[str, Any]] = []
    symbols: list[str] = []

    if not _is_git_repo(root):
        warnings.append(f"不是 Git 仓库：{root}")
        return _result(changes, symbols, warnings)

    diff = _git(root, "diff", "--no-ext-diff", f"{base_branch}...{change_branch}")
    if diff is None:
        warnings.append(f"无法读取分支差异：{base_branch}...{change_branch}")
        return _result(changes, symbols, warnings)

    name_status = _git(root, "diff", "--name-status", f"{base_branch}...{change_branch}") or ""
    changed_files = _changed_files(name_status)
    for path in changed_files:
        content = _read_at_change(root, change_branch, path)
        file_symbols = _extract_symbols(content)
        symbols.extend(file_symbols)
        changes.append(
            {
                "area": _classify_area(path, content),
                "files": [path],
                "logic": _logic_summary(path, content),
                "business": _business_summary(path, content),
                "symbols": file_symbols,
                "consumers": _find_consumers(root, path, file_symbols),
            }
        )

    return _result(changes, symbols, warnings, diff=diff)


def _result(
    changes: list[dict[str, Any]],
    symbols: list[str],
    warnings: list[str],
    *,
    diff: str = "",
) -> dict[str, Any]:
    risks: list[dict[str, str]] = []
    suggestions: list[str] = []
    text = diff.lower()

    if any(token in text for token in ("payment", "refund", "order", "charge")):
        risks.append(
            {
                "risk": "订单或支付链路发生变化",
                "trigger": "变更内容包含订单、支付、退款或扣款相关逻辑",
                "consequence": "可能影响金额、状态流转或幂等行为",
                "level": "high",
            }
        )
        suggestions.append("覆盖成功、失败、重复请求、超时和金额边界场景")
    if any(token in text for token in ("config", "yaml", "env", "setting")):
        risks.append(
            {
                "risk": "配置或开关行为发生变化",
                "trigger": "变更涉及配置文件或环境变量",
                "consequence": "不同环境可能出现行为分叉",
                "level": "medium",
            }
        )
        suggestions.append("覆盖配置存在、缺失、非法值和默认值场景")
    if not risks:
        risks.append(
            {
                "risk": "静态分析未识别到已登记高风险信号",
                "trigger": "当前差异未命中订单、支付或配置关键词",
                "consequence": "仍需结合业务入口人工确认",
                "level": "low",
            }
        )
        suggestions.append("根据变更文件对应的业务入口补充主流程和异常回归")

    return {
        "verification": "静态推断",
        "changes": changes,
        "symbols": sorted(set(symbols)),
        "risks": risks,
        "testSuggestions": sorted(set(suggestions)),
        "analysisWarnings": warnings,
    }


def _is_git_repo(root: Path) -> bool:
    return (root / ".git").exists() or _git(root, "rev-parse", "--git-dir") is not None


def _git(root: Path, *args: str) -> str | None:
    try:
        result = subprocess.run(
            ["git", "-C", str(root), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError:
        return None
    return result.stdout if result.returncode == 0 else None


def _changed_files(name_status: str) -> list[str]:
    files: list[str] = []
    for line in name_status.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2:
            files.append(parts[-1])
    return files


def _read_at_change(root: Path, branch: str, path: str) -> str:
    content = _git(root, "show", f"{branch}:{path}")
    return content or ""


def _extract_symbols(content: str) -> list[str]:
    patterns = (
        r"^\s*def\s+([A-Za-z_]\w*)\s*\(",
        r"^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)\s*\(",
        r"^\s*(?:public|private|protected)?\s*([A-Za-z_]\w*)\s*\([^;]*\)\s*\{",
    )
    symbols: list[str] = []
    for pattern in patterns:
        symbols.extend(re.findall(pattern, content, re.MULTILINE))
    return sorted(set(symbols))


def _find_consumers(root: Path, changed_path: str, symbols: list[str]) -> list[str]:
    consumers: list[str] = []
    for symbol in symbols:
        result = _git(root, "grep", "-n", "-e", symbol, "--", ".")
        if not result:
            continue
        for line in result.splitlines():
            if not line.startswith(f"{changed_path}:"):
                consumers.append(line)
    return sorted(set(consumers))[:20]


def _classify_area(path: str, content: str) -> str:
    text = f"{path} {content}".lower()
    if any(token in text for token in ("payment", "refund", "charge")):
        return "payment-or-money"
    if "order" in text:
        return "order"
    if any(token in text for token in ("config", ".yaml", ".yml", "environment")):
        return "configuration"
    return "general-business"


def _logic_summary(path: str, content: str) -> str:
    symbols = _extract_symbols(content)
    return f"{path} 当前版本包含 {len(symbols)} 个可识别函数/方法符号"


def _business_summary(path: str, content: str) -> str:
    area = _classify_area(path, content)
    return {
        "payment-or-money": "可能影响资金或支付相关业务逻辑",
        "order": "可能影响订单相关业务逻辑",
        "configuration": "可能影响配置驱动的业务行为",
        "general-business": "需要结合调用入口确认业务影响",
    }[area]
