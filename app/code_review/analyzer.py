from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Any


_HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")
# 符号抽取覆盖本仓库实际评审的语言：Python / Go / PHP / JS-TS / Vue。
_DEF_PATTERNS = (
    re.compile(r"^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\("),
    re.compile(r"^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\("),
    re.compile(r"^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+([A-Za-z_]\w*)\s*\("),
    re.compile(r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)\s*\("),
    re.compile(r"^\s*(?:export\s+)?const\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?(?:\(|function)"),
    re.compile(r"^\s*(?:export\s+)?(?:let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?(?:\(|function)"),
    re.compile(r"^\s+(?:async\s+)?([A-Za-z_]\w*)\s*\([^)]*\)\s*\{"),
    re.compile(r"^\s+(?:public|private|protected)?\s*(?:async\s+)?([A-Za-z_]\w*)\s*[:=]\s*(?:async\s*)?\("),
)
_FUNC_RANGES_CACHE: dict[tuple[str, str], list[tuple[str, int, int]]] = {}

# 被判定为「非行为变化」的文件类型：不计入真实行为改动，但仍保留在证据里。
_FORMAT_IGNORE_SUFFIXES = (".pb.go", ".pb.gw.go", "_gen.go", ".min.js", ".map")
_CONFIG_SUFFIXES = (".yaml", ".yml", ".json", ".ini", ".env", ".toml")
_SHARED_MARKERS = ("/comm/", "/common/", "/shared/", "/utils/", "/helpers/", "/mixins/")
_SHARED_PREFIXES = ("components/", "src/components/", "app/components/", "lib/")
_TEST_MARKERS = ("/tests/", "/test/", "_test.go", ".test.ts", ".spec.ts", ".spec.js")


def _symbol_name(line: str) -> str | None:
    for pattern in _DEF_PATTERNS:
        match = pattern.match(line)
        if match:
            return match.group(1)
    return None


def collect_impact_evidence(
    repo: str | Path,
    *,
    base_branch: str = "main",
    change_branch: str = "HEAD",
) -> dict[str, Any]:
    """收集分支差异证据（逐文件变更行、受影响符号、消费者、合并带入甄别），不下结论。"""
    root = Path(repo)
    warnings: list[str] = []
    if not _is_git_repo(root):
        warnings.append(f"不是 Git 仓库：{root}")
        return _evidence([], base_branch, change_branch, warnings)

    diff = _git(root, "diff", "--no-ext-diff", "--unified=3", f"{base_branch}...{change_branch}")
    if diff is None:
        warnings.append(f"无法读取分支差异：{base_branch}...{change_branch}")
        return _evidence([], base_branch, change_branch, warnings)

    statuses = _name_status(root, base_branch, change_branch)
    blobs = _blob_map(root, base_branch, change_branch, statuses)
    files = _parse_diff(root, change_branch, diff, statuses, blobs)
    warnings.extend(_collect_consumers(root, files, change_branch))
    return _evidence(files, base_branch, change_branch, warnings)


def _evidence(
    files: list[dict[str, Any]],
    base_branch: str,
    change_branch: str,
    warnings: list[str],
) -> dict[str, Any]:
    added = sum(len(item["added"]) for item in files)
    removed = sum(len(item["removed"]) for item in files)
    merge_artifacts = [item["file"] for item in files if item.get("mergeArtifact")]
    non_behavior = [
        item["file"]
        for item in files
        if str(item.get("changeType") or "") in ("generated", "format", "test")
    ]
    return {
        "verification": "静态推断",
        "baseBranch": base_branch,
        "changeBranch": change_branch,
        "files": files,
        "warnings": warnings,
        "mergeArtifacts": merge_artifacts,
        "nonBehaviorFiles": non_behavior,
        "summary": (
            f"变更文件 {len(files)} 个，新增 {added} 行、删除 {removed} 行；"
            f"合并带入 {len(merge_artifacts)} 个、生成物/格式化/测试 {len(non_behavior)} 个"
        ),
    }


def _parse_diff(
    root: Path,
    change_branch: str,
    diff: str,
    statuses: dict[str, str] | None = None,
    blobs: dict[str, dict[str, str | None]] | None = None,
) -> list[dict[str, Any]]:
    statuses = statuses or {}
    blobs = blobs or {}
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
        path = current["file"]
        status = statuses.get(path, "")
        pair = blobs.get(path) or {}
        base_oid = pair.get("base")
        head_oid = pair.get("head")
        current["status"] = status or ("A" if base_oid is None else "M")
        current["inBase"] = base_oid is not None
        # 基准与变更分支该文件内容完全相同、但三点 diff 有变化 → 差异来自基准分支前进，不是本次改动。
        current["mergeArtifact"] = bool(
            base_oid is not None and head_oid is not None and base_oid == head_oid and (added or removed)
        )
        current["changeType"] = _change_type(path, added, removed, current["status"])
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
            (index + 1, name)
            for index, line in enumerate(lines)
            if (name := _symbol_name(line))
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


def _git(root: Path, *args: str, timeout: float | None = None) -> str | None:
    try:
        result = subprocess.run(
            ["git", "-C", str(root), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired):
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


_GENERIC_SYMBOLS = {
    "main", "init", "run", "get", "set", "new", "up", "down", "index", "config",
    "service", "handler", "logic", "model", "test", "data", "page", "item",
    "list", "detail", "save", "load", "update", "delete", "create", "string",
}


def _git_stdin(root: Path, args: list[str], stdin_text: str) -> str | None:
    try:
        result = subprocess.run(
            ["git", "-C", str(root), *args],
            input=stdin_text,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError:
        return None
    return result.stdout if result.returncode == 0 else None


def _name_status(root: Path, base_branch: str, change_branch: str) -> dict[str, str]:
    out = _git(root, "diff", "--name-status", f"{base_branch}...{change_branch}")
    if not out:
        return {}
    result: dict[str, str] = {}
    for line in out.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2:
            result[parts[-1]] = parts[0].strip()[:1]
    return result


def _blob_map(
    root: Path, base_branch: str, change_branch: str, statuses: dict[str, str]
) -> dict[str, dict[str, str | None]]:
    """按文件比对 base/head 的 blob 哈希：相等即「内容未变」，等价于两点 diff 复核。

    这里刻意不用 ``cat-file --batch-check`` 的 stdin 管道：受限执行环境里 stdin 管道会阻塞。
    """
    paths = list(statuses)[:300]
    result: dict[str, dict[str, str | None]] = {}
    for path in paths:
        result[path] = {
            "base": _rev_parse(root, base_branch, path),
            "head": _rev_parse(root, change_branch, path),
        }
    return result


def _rev_parse(root: Path, ref: str, path: str) -> str | None:
    out = _git(root, "rev-parse", "--verify", "--quiet", f"{ref}:{path}", timeout=15)
    value = (out or "").strip()
    return value or None


def _is_partial_clone(root: Path) -> bool:
    out = _git(root, "config", "--get", "remote.origin.promisor", timeout=10)
    return bool(out and out.strip().lower() == "true")


def _change_type(path: str, added: list[str], removed: list[str], status: str) -> str:
    """改动类型分层：move/deleted/generated/test/config/format/shared/behavior。"""
    low = path.lower()
    if status in ("R", "C"):
        return "move"
    if status == "D":
        return "deleted"
    if low.endswith(_FORMAT_IGNORE_SUFFIXES):
        return "generated"
    if any(marker in low for marker in _TEST_MARKERS):
        return "test"
    if (
        low.endswith(_CONFIG_SUFFIXES)
        or "/config/" in low
        or "/dic/" in low
        or "/define/" in low
    ):
        return "config"
    if added and len(added) == len(removed):
        if sorted(line.strip() for line in added) == sorted(line.strip() for line in removed):
            return "format"
    if any(marker in low for marker in _SHARED_MARKERS) or low.startswith(_SHARED_PREFIXES):
        return "shared"
    return "behavior"


def _collect_consumers(
    root: Path,
    files: list[dict[str, Any]],
    change_branch: str,
    *,
    limit_files: int = 40,
    limit_symbols: int = 2,
    max_hits: int = 4000,
) -> list[str]:
    """按变更符号在变更分支上 git grep，把复用方写回证据；找不到符号时明确告警。"""
    targets: list[tuple[dict[str, Any], list[str]]] = []
    patterns: list[str] = []
    for item in files:
        if item.get("mergeArtifact"):
            continue
        symbols = [
            str(entry.get("symbol"))
            for entry in item.get("changedSymbols") or []
            if entry.get("symbol")
            and len(str(entry.get("symbol"))) >= 4
            and str(entry.get("symbol")).lower() not in _GENERIC_SYMBOLS
        ]
        if not symbols:
            continue
        symbols = symbols[:limit_symbols]
        targets.append((item, symbols))
        for symbol in symbols:
            if symbol not in patterns:
                patterns.append(symbol)
        if len(targets) >= limit_files:
            break

    if not targets:
        return ["变更未识别到可搜索符号，调用链只能靠接口名/组件名人工推断（需在结论中声明）。"]

    # 部分克隆（promisor）下全库 grep 会按需下载 blob，代价极高且易阻塞，直接降级并声明。
    if _is_partial_clone(root):
        return [
            "仓库为部分克隆（promisor），已跳过跨文件消费者搜索：调用链结论来自接口/组件名推断，"
            "需全量克隆或本地检出后重跑才能拿到搜索证据。"
        ]

    # 部分克隆（promisor）下全库 grep 会按需下载 blob，代价极高；
    # 因此把搜索范围限定在变更文件所在的顶层目录，并设硬超时，超时则降级为人工推断。
    hints: list[str] = []
    for item, _symbols in targets:
        parts = str(item.get("file") or "").split("/")
        hint = parts[0] if len(parts) == 1 else "/".join(parts[:2])
        if hint and hint not in hints:
            hints.append(hint)
    hints = hints[:6]

    args: list[str] = ["grep", "-n", "-I"]
    for symbol in patterns[:20]:
        args.extend(["-e", symbol])
    args.extend([change_branch, "--", *(hints or ["."])])
    out = _git(root, *args, timeout=180)
    if out is None:
        return [
            "消费者搜索超时或失败（部分克隆按需下载 blob），调用链改为接口名人工推断（需在结论中声明）。"
        ]

    lines = out.splitlines()[:max_hits]
    prefix = f"{change_branch}:"
    for item, symbols in targets:
        entry: list[dict[str, Any]] = []
        for symbol in symbols:
            hits: list[str] = []
            for line in lines:
                if symbol not in line:
                    continue
                body = line[len(prefix):] if line.startswith(prefix) else line
                parts = body.split(":", 2)
                path = parts[0] if parts else body
                if path == item.get("file"):
                    continue
                hits.append(line)
                if len(hits) >= 3:
                    break
            if hits:
                entry.append({"symbol": symbol, "hits": hits})
        item["consumers"] = entry
    return []

