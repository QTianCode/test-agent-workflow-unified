#!/usr/bin/env python3
"""评审前的仓库准备：本地路径直用，Git URL 走 blobless 缓存并按体积自适应升格全量。

设计目标（基于实测）：
- blobless 克隆只落 commit+tree，体积小、失败率低，内容类证据与全量一致；
- 但跨文件消费者搜索（调用链）需要全量 blob；
- 小仓库全量代价可接受（api：68MB → 123MB，1.8x），大仓库不可接受（go-service：188MB → 2448MB，13x）。

因此：先 blobless，克隆完成后若 `.git` 体积低于阈值则 `git fetch --refetch --no-filter` 升格全量；
超过阈值保持 blobless，并把「调用链为推断」写进 warnings。
"""
from __future__ import annotations

import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

CACHE_ENV = "DSH_REVIEW_CACHE"
DEFAULT_SIZE_THRESHOLD_MB = 150
BASE_CANDIDATES = ("dev", "develop", "master", "main")
_URL_RE = re.compile(r"^(?:https?://|ssh://|git://|git@|file://)", re.IGNORECASE)


def is_git_url(value: str) -> bool:
    text = str(value or "").strip()
    if not text:
        return False
    if _URL_RE.match(text):
        return True
    return text.endswith(".git") and " " not in text


def cache_root(explicit: str | Path | None = None) -> Path:
    if explicit:
        return Path(explicit).expanduser()
    import os

    env = os.environ.get(CACHE_ENV)
    if env:
        return Path(env).expanduser()
    return Path.home() / ".cache" / "dsh-review"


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


def _run(args: list[str], *, timeout: float | None = None) -> tuple[int, str]:
    try:
        result = subprocess.run(
            args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return 1, str(exc)
    return result.returncode, (result.stderr or result.stdout or "").strip()


def _gc_size_mb(repo: Path) -> float:
    root = repo if repo.name.endswith(".git") else repo / ".git"
    total = 0
    for item in root.rglob("*"):
        if item.is_file():
            try:
                total += item.stat().st_size
            except OSError:
                continue
    return round(total / (1024 * 1024), 1)


def _repo_dir_for(url: str, root: Path) -> Path:
    """缓存目录名用 sha1（稳定），不能用内置 hash：它按进程随机化，会导致每次新建缓存。"""
    import hashlib

    name = re.sub(r"[^A-Za-z0-9._-]+", "-", url.rstrip("/").split("/")[-1]) or "repo"
    if name.endswith(".git"):
        name = name[:-4]
    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:10]
    return root / f"{name}-{digest}.git"


def _looks_like_repo(target: Path) -> bool:
    """兼容裸库与 `--no-checkout` 非裸克隆：HEAD/config 可能在根目录，也可能在 .git/ 下。"""
    if any((target / name).exists() for name in ("HEAD", "config")):
        return True
    return (target / ".git" / "HEAD").exists()


def _ensure_clone(url: str, target: Path, *, fetch: bool, full: bool, size_threshold_mb: int) -> dict[str, Any]:
    meta: dict[str, Any] = {"remoteUrl": url, "path": str(target), "prepared": False, "warnings": []}
    created = False
    if not _looks_like_repo(target):
        target.parent.mkdir(parents=True, exist_ok=True)
        args = ["git", "clone", "--quiet", "--no-checkout", "--filter=blob:none", url, str(target)]
        if full:
            args = ["git", "clone", "--quiet", "--no-checkout", url, str(target)]
        code, output = _run(args)
        if code != 0:
            if _looks_like_repo(target):
                meta["warnings"].append(f"克隆目标已存在，改为复用现有缓存：{output[:160]}")
            else:
                meta["warnings"].append(f"克隆失败：{output[:200]}")
                return meta
        else:
            created = True
    if not created and fetch:
        code, output = _run(["git", "-C", str(target), "fetch", "--all", "--prune", "--quiet"])
        if code != 0:
            meta["warnings"].append(f"远端同步失败（将基于本地快照分析）：{output[:200]}")

    size_mb = _gc_size_mb(target)
    partial = (_git(target, "config", "--get", "remote.origin.promisor") or "").strip().lower() == "true"
    upgraded = False
    if full and partial:
        code, output = _run(["git", "-C", str(target), "fetch", "--refetch", "--no-filter", "--quiet"], timeout=1800)
        if code == 0:
            upgraded = True
            partial = False
            _mark_complete(target)
            size_mb = _gc_size_mb(target)
        else:
            meta["warnings"].append(f"升格全量失败，保持 blobless：{output[:200]}")
    elif not full and partial and size_mb < size_threshold_mb:
        code, output = _run(["git", "-C", str(target), "fetch", "--refetch", "--no-filter", "--quiet"], timeout=1800)
        if code == 0:
            upgraded = True
            partial = False
            _mark_complete(target)
            size_mb = _gc_size_mb(target)
        else:
            meta["warnings"].append(f"按体积升格全量失败，保持 blobless：{output[:200]}")

    if partial:
        meta["warnings"].append(
            "仓库为部分克隆（blobless）：调用链（跨文件消费者搜索）已降级为接口/组件名推断，"
            "需要调用链证据时用 --full 重新准备缓存。"
        )
    meta.update({
        "prepared": True,
        "created": created,
        "cloneFilter": "blobless" if partial else "full",
        "sizeMb": size_mb,
        "upgradedToFull": upgraded,
        "fetchedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "sizeThresholdMb": size_threshold_mb,
    })
    return meta


def _mark_complete(repo: Path) -> None:
    """升格为全量后清掉 promisor 标记，否则下游仍会按「部分克隆」跳过消费者搜索。"""
    _run(["git", "-C", str(repo), "config", "remote.origin.promisor", "false"])
    _run(["git", "-C", str(repo), "config", "--unset", "remote.origin.partialclonefilter"])


def prepare_repo(
    repo_or_url: str,
    *,
    fetch: bool = True,
    full: bool = False,
    cache_dir: str | Path | None = None,
    size_threshold_mb: int = DEFAULT_SIZE_THRESHOLD_MB,
) -> dict[str, Any]:
    """返回 {path, meta}；本地路径原样返回，Git URL 走缓存。"""
    value = str(repo_or_url or "").strip()
    if not value:
        return {"path": "", "meta": {"warnings": ["未提供仓库路径或 URL"]}}
    if not is_git_url(value):
        path = Path(value).expanduser()
        if not path.exists():
            return {"path": str(path), "meta": {"warnings": [f"本地仓库不存在：{path}"]}}
        meta: dict[str, Any] = {
            "path": str(path),
            "remoteUrl": (_git(path, "remote", "get-url", "origin") or "").strip() or None,
            "prepared": True,
            "created": False,
            "cloneFilter": "local",
            "sizeMb": _gc_size_mb(path),
            "fetchedAt": None,
            "warnings": [],
        }
        if fetch:
            code, output = _run(["git", "-C", str(path), "fetch", "--all", "--prune", "--quiet"], timeout=600)
            if code != 0:
                meta["warnings"].append(f"远端同步失败（将基于本地快照分析）：{output[:200]}")
            else:
                meta["fetchedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        return {"path": str(path), "meta": meta}

    target = _repo_dir_for(value, cache_root(cache_dir))
    meta = _ensure_clone(value, target, fetch=fetch, full=full, size_threshold_mb=size_threshold_mb)
    return {"path": str(target), "meta": meta}


def resolve_base(root: str | Path, requested: str | None) -> tuple[str, list[str]]:
    """base 为 auto/空时按 dev → develop → master → main 探测；返回 (ref, warnings)。"""
    value = str(requested or "auto").strip()
    warnings: list[str] = []
    if value and value.lower() != "auto":
        if _git(Path(root), "rev-parse", "--verify", "--quiet", f"{value}^{{commit}}", timeout=20) is None:
            raise ValueError(f"基准分支 {value} 无法解析，请确认分支名（示例：origin/develop）")
        return value, warnings
    path = Path(root)
    for candidate in BASE_CANDIDATES:
        for ref in (f"origin/{candidate}", candidate):
            out = _git(path, "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}", timeout=20)
            if out and out.strip():
                if ref != f"origin/{candidate}":
                    warnings.append(f"未找到 origin/{candidate}，使用本地分支 {ref} 作为基准。")
                return ref, warnings
    raise ValueError(
        "未能自动判定基准分支（尝试了 dev/develop/master/main），请显式传 --base。"
    )


def resolve_head(root: str | Path, requested: str | None) -> tuple[str, list[str]]:
    """变更分支解析：HEAD 直接用；本地 ref 解析不到时回退 origin/<ref>（URL 缓存里只有远端跟踪分支）。"""
    value = str(requested or "HEAD").strip() or "HEAD"
    warnings: list[str] = []
    path = Path(root)
    if value.upper() == "HEAD":
        return "HEAD", warnings
    if _git(path, "rev-parse", "--verify", "--quiet", f"{value}^{{commit}}", timeout=20):
        return value, warnings
    fallback = f"origin/{value}"
    if _git(path, "rev-parse", "--verify", "--quiet", f"{fallback}^{{commit}}", timeout=20):
        warnings.append(f"变更分支 {value} 未作为本地分支存在，已使用远端跟踪分支 {fallback}（正常情况，无需处理）。")
        return fallback, warnings
    raise ValueError(f"变更分支 {value} 无法解析（也尝试过 {fallback}）")


def resolve_commits(root: str | Path, base: str, head: str) -> dict[str, str | None]:
    path = Path(root)
    return {
        "baseCommit": (_git(path, "rev-parse", "--verify", "--quiet", f"{base}^{{commit}}", timeout=20) or "").strip() or None,
        "headCommit": (_git(path, "rev-parse", "--verify", "--quiet", f"{head}^{{commit}}", timeout=20) or "").strip() or None,
    }
