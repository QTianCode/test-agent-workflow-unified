from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Any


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
