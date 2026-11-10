"""workflow 测试共享夹具。

编排相关测试都跑在**临时副本**上，不碰仓库里 checked-in 的 `demo/`——
那是"可读的参考产物"，被编排器写入状态后就不再与生成器一致了。
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))


@pytest.fixture
def demo_requirement(tmp_path: Path) -> Path:
    """一份可直接编排的 Demo 需求副本（含 REQ/UI/TC，且过质量门禁）。"""
    from app.workflow.compat import demo

    target = tmp_path / "REQ-DEMO"
    demo.materialize_demo(target, mode="offline")
    return target


@pytest.fixture
def empty_requirement(tmp_path: Path) -> Path:
    """空需求目录（没有任何产物）。"""
    target = tmp_path / "REQ-EMPTY"
    target.mkdir()
    return target


@pytest.fixture
def requirement_without_requirement_assets(tmp_path: Path) -> Path:
    """有 source/ 但没有任何 REQ/UI 产物的需求目录。

    用于验证 `prd_analysis` 这类"需 Agent/人工"的阶段**不会被编排器伪造通过**。
    """
    target = tmp_path / "REQ-NO-ANALYSIS"
    (target / "source").mkdir(parents=True)
    (target / "source" / "prd.html").write_text("<html></html>", encoding="utf-8")
    return target
