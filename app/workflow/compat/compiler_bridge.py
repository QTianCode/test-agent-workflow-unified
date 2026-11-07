"""加载 ``5-ui-automation/compiler`` 包。

工具目录名含连字符（`5-ui-automation`），无法写成 ``import`` 路径；这里用 importlib
把该目录注册成一个正常包（带 ``submodule_search_locations``），这样编译器内部的相对导入
（``from .models import ...``）依旧成立，也不污染 ``sys.path``。

为什么需要这层桥接：Demo（Task 3）与后续的 compile 阶段（Task 6）都必须复用**同一个**
编译器，而不是各自再写一遍 case 生成逻辑——两套实现迟早会漂移。
"""

from __future__ import annotations

import importlib
import importlib.util
import sys
from typing import Any

from . import ROOT
from .errors import WorkflowError

COMPILER_DIR = ROOT / "app" / "ui_automation" / "compiler"
# 用一个不易与第三方包重名的模块名注册
PACKAGE_ALIAS = "workflow_case_compiler"

_cached: Any = None


def load_compiler() -> Any:
    """返回编译器包模块（含 ``.compile`` / ``.errors`` / ``.models`` 子模块）。"""
    global _cached
    if _cached is not None:
        return _cached

    init_path = COMPILER_DIR / "__init__.py"
    if not init_path.exists():
        raise WorkflowError(
            "CASE_COMPILE_FAILED",
            f"找不到 case 编译器：{COMPILER_DIR}",
            suggested_actions=["确认 5-ui-automation/compiler/ 是否存在"],
            details={"path": str(COMPILER_DIR)},
        )

    spec = importlib.util.spec_from_file_location(
        PACKAGE_ALIAS,
        init_path,
        submodule_search_locations=[str(COMPILER_DIR)],
    )
    if spec is None or spec.loader is None:
        raise WorkflowError(
            "CASE_COMPILE_FAILED",
            f"无法加载 case 编译器：{COMPILER_DIR}",
            details={"path": str(COMPILER_DIR)},
        )

    module = importlib.util.module_from_spec(spec)
    sys.modules[PACKAGE_ALIAS] = module
    try:
        spec.loader.exec_module(module)
        # 显式导入子模块，保证 `compiler.compile` 可用（__init__ 里不 import 它们，
        # 避免包初始化时就把 jsonschema 等依赖拉起来）。
        importlib.import_module(f"{PACKAGE_ALIAS}.compile")
        importlib.import_module(f"{PACKAGE_ALIAS}.errors")
    except WorkflowError:
        raise
    except Exception as exc:  # noqa: BLE001 - 统一转成可执行的 WorkflowError
        raise WorkflowError(
            "CASE_COMPILE_FAILED",
            f"加载 case 编译器失败：{exc}",
            suggested_actions=["pip install -r requirements.txt", "python -m workflow doctor"],
            details={"path": str(COMPILER_DIR), "error": str(exc)},
        ) from exc

    _cached = module
    return module


def compile_error_types() -> tuple[type, ...]:
    """编译器的硬失败异常类型，供调用方 ``except``。"""
    return (load_compiler().errors.CompileError,)


__all__ = ["COMPILER_DIR", "PACKAGE_ALIAS", "compile_error_types", "load_compiler"]
