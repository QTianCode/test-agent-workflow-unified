# -*- coding: utf-8 -*-
"""单元测试：仓库准备（URL 识别、基准分支探测、本地路径直用）。"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from app.code_review.repo_prepare import (  # noqa: E402
    is_git_url,
    prepare_repo,
    resolve_base,
    resolve_commits,
)


@pytest.mark.parametrize(
    "value,expected",
    [
        ("git@codeup.aliyun.com:5f11/rrzuji/api.git", True),
        ("https://git.example.com/group/repo.git", True),
        ("ssh://git@host/group/repo", True),
        ("D:/repos/api", False),
        ("/home/user/api", False),
        ("", False),
    ],
)
def test_is_git_url(value, expected):
    assert is_git_url(value) is expected


def _init_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    run = lambda *args: subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True)
    run("init", "-q", "-b", "main")
    run("config", "user.email", "t@example.com")
    run("config", "user.name", "tester")
    (repo / "README.md").write_text("hello\n", encoding="utf-8")
    run("add", ".")
    run("commit", "-q", "-m", "init")
    run("branch", "develop")
    return repo


def test_resolve_base_prefers_dev_candidates(tmp_path):
    repo = _init_repo(tmp_path)
    ref, warnings = resolve_base(repo, "auto")
    assert ref in ("develop", "origin/develop", "main", "origin/main")
    assert isinstance(warnings, list)


def test_resolve_base_keeps_explicit_value(tmp_path):
    repo = _init_repo(tmp_path)
    ref, warnings = resolve_base(repo, "develop")
    assert ref == "develop"
    assert warnings == []


def test_resolve_base_raises_without_candidates(tmp_path):
    repo = _init_repo(tmp_path)
    with pytest.raises(ValueError):
        resolve_base(repo, "auto-and-broken")


def test_prepare_repo_uses_local_path_without_clone(tmp_path):
    repo = _init_repo(tmp_path)
    prepared = prepare_repo(str(repo), fetch=False)
    assert Path(prepared["path"]) == repo
    meta = prepared["meta"]
    assert meta["cloneFilter"] == "local"
    assert meta["created"] is False


def test_resolve_commits(tmp_path):
    repo = _init_repo(tmp_path)
    commits = resolve_commits(repo, "main", "develop")
    assert commits["baseCommit"] and commits["headCommit"]
