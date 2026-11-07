"""workflow —— 五工具之上的运行层。

分层职责（不复制各工具的业务逻辑，只做编排、状态与对外契约）：

- ``cli.py``：参数解析与用户交互；
- ``commands.py``：把命令转发到具体实现，不在 CLI 层写业务；
- ``orchestrator.py`` / ``stages.py``：阶段依赖、审核门禁、恢复与局部重跑；
- ``manifest_store.py`` / ``fingerprints.py``：运行状态与输入指纹。

仓库根通过 ``ROOT`` 定位，所有相对路径均基于它解析（与根级 ``validate.py`` 一致，
不硬编码绝对路径）。
"""

from pathlib import Path

# 项目根：本兼容包位于 <root>/app/workflow/compat/__init__.py
ROOT = Path(__file__).resolve().parents[3]

__version__ = "0.1.0"

__all__ = ["ROOT", "__version__"]
