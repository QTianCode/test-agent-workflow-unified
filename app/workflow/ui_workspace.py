"""内建 ui-auto-agent 工作区：让**本仓库编译出的 case** 能被 Harness 加载。

为什么需要它：`start_flow` 只接受 ``case_name``，而 `CaseStore` 把 case 根解析为
``<UI_AUTO_AGENT_WORKSPACE_ROOT>/cases``（``reportsRoot`` 默认也挂在这个根下）。
本仓库的编译产物在 ``<REQ_DIR>/automation/``，不在那个根里。

因此每次需求建一个内建工作区 ``<REQ_DIR>/ui-automation/``，**不修改外部项目**：

```text
<REQ_DIR>/ui-automation/
├── ui-auto-agent.config.yaml          ← 非密钥部分（密钥只留 apiKeyEnv 间接引用）
├── cases/<case-name>/case.yaml        ← 编译产物，真正驱动执行
├── cases/<case-name>/current.json     ← 指向当前脚本版本
├── cases/<case-name>/scripts/v001.json
└── reports/                           ← Harness 自己写运行归档，本仓库不复制
```

关于 ``scripts/v001.json``：核实过 `runFlow`（`harness-facade.ts`）后确认，
执行器拿到的是 ``caseDefinition``，脚本**只贡献 ``script.version`` 字符串**作元数据，
``script`` 字段本身是 ``z.record(z.unknown())`` 且不参与执行。
但 `CaseStore.getCurrentScript` 会先读它，缺文件就跑不起来——
所以这里写一个**结构合法但不含执行内容**的版本占位。
**它不是完整脚本**：只用 ``start_flow`` 这条路径能用它；若将来要用 Harness 的
录制/回放（`replay_script`、authoring 流程），必须换成真实脚本，不能沿用这里。
"""

from __future__ import annotations

import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from .errors import WorkflowError
from .ui_agent import SECRET_KEYS

WORKSPACE_DIRNAME = "ui-automation"
CASES_DIRNAME = "cases"
REPORTS_DIRNAME = "reports"
CONFIG_FILENAME = "ui-auto-agent.config.yaml"
SCRIPT_VERSION = "v001"

# case 名与 CaseVersion.caseName 的约束一致：小写字母数字开头，只含小写字母数字与连字符。
# 不满足就直接失败——写进工作区也只会被 Harness 判为 INVALID_CASE。
CASE_NAME_PATTERN = r"^[a-z0-9][a-z0-9-]*$"

# 需求目录里「编译产物」的识别前缀（与编译器输出一致）
COMPILED_CASE_PREFIX = "case-"


@dataclass
class UiWorkspace:
    """一个就绪的工作区：把 env 交给 MCP server，把 case 名交给 start_flow。"""

    root: Path
    caseNames: list[str] = field(default_factory=list)
    configSource: str | None = None
    configCopiedKeys: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    reportsDir: Path | None = None

    @property
    def env(self) -> dict[str, str]:
        """启动 MCP server 时要注入的环境变量。

        ``UI_AUTO_AGENT_WORKSPACE_ROOT`` 决定 case 根与 reports 根——
        不设它，Harness 会去自己的仓库找 case，就会报 "case not found"。
        """
        return {"UI_AUTO_AGENT_WORKSPACE_ROOT": str(self.root).replace("\\", "/")}

    def to_dict(self) -> dict[str, Any]:
        return {
            "root": str(self.root).replace("\\", "/"),
            "env": self.env,
            "caseNames": list(self.caseNames),
            "configSource": self.configSource,
            "configCopiedKeys": list(self.configCopiedKeys),
            "warnings": list(self.warnings),
            "reportsDir": str(self.reportsDir).replace("\\", "/") if self.reportsDir else None,
        }


def _is_valid_case_name(name: str) -> bool:
    import re

    return bool(re.match(CASE_NAME_PATTERN, name))


def find_compiled_cases(req_dir: Path | str) -> list[Path]:
    """找出本需求已编译的 case 文件。"""
    automation = Path(req_dir) / "automation"
    if not automation.is_dir():
        return []
    candidates = list(automation.glob(f"{COMPILED_CASE_PREFIX}*.yaml"))
    candidates.extend((automation / "cases").glob(f"{COMPILED_CASE_PREFIX}*.yaml"))
    return sorted(path for path in candidates if path.is_file())


def strip_secrets(value: Any) -> Any:
    """递归去掉密钥类键，保留其余配置。

    密钥**不进需求目录**：外部项目的 ``ui-auto-agent.config.yaml`` 里可能有真实 apiKey，
    整份复制会把别人的密钥搬到本仓库工作区。这里只保留结构与非密钥值，
    密钥相关键一律换成 ``apiKeyEnv`` 这类间接引用（由本地 ``config.yaml``/环境变量提供）。
    """
    if isinstance(value, dict):
        cleaned: dict[Any, Any] = {}
        for key, item in value.items():
            if isinstance(key, str) and key.lower().replace("-", "").replace("_", "") in {
                name.replace("-", "").replace("_", "") for name in SECRET_KEYS
            }:
                continue
            cleaned[key] = strip_secrets(item)
        return cleaned
    if isinstance(value, list):
        return [strip_secrets(item) for item in value]
    return value


def build_workspace(
    req_dir: Path | str,
    *,
    ui_agent_home: Path | str | None = None,
    case_names: list[str] | None = None,
) -> UiWorkspace:
    """把本需求的编译产物装配成一个 Harness 可加载的工作区。"""
    req_dir = Path(req_dir)
    root = req_dir / WORKSPACE_DIRNAME
    cases_dir = root / CASES_DIRNAME
    reports_dir = root / REPORTS_DIRNAME

    compiled = find_compiled_cases(req_dir)
    wanted = set(case_names) if case_names else None
    warnings: list[str] = []
    names: list[str] = []

    for path in compiled:
        payload = _load_yaml(path)
        name = str(payload.get("name") or path.stem[len(COMPILED_CASE_PREFIX) :]).strip()
        if not _is_valid_case_name(name):
            raise WorkflowError(
                "CASE_COMPILE_FAILED",
                f"case 名 {name!r} 不符合 Harness 的命名约束（{CASE_NAME_PATTERN}），"
                "写进工作区也只会被判为 INVALID_CASE",
                details={"path": str(path), "name": name, "pattern": CASE_NAME_PATTERN},
            )
        if wanted is not None and name not in wanted:
            continue

        case_home = cases_dir / name
        (case_home / "scripts").mkdir(parents=True, exist_ok=True)
        _write_yaml(case_home / "case.yaml", payload)
        _write_json(case_home / "scripts" / f"{SCRIPT_VERSION}.json", _script_stub(name))
        _write_json(
            case_home / "current.json",
            {"case": name, "currentVersion": SCRIPT_VERSION},
        )
        names.append(name)

    if compiled and not names:
        warnings.append("本需求有编译产物，但都不在指定的 case 名单里，工作区是空的")

    config_source, copied_keys = _write_config(root, ui_agent_home, warnings)
    reports_dir.mkdir(parents=True, exist_ok=True)

    return UiWorkspace(
        root=root,
        caseNames=names,
        configSource=config_source,
        configCopiedKeys=copied_keys,
        warnings=warnings,
        reportsDir=reports_dir,
    )


def _script_stub(case_name: str) -> dict[str, Any]:
    """结构合法的脚本版本占位。

    ``script`` 是自由结构且不参与执行（见模块文档），所以这里只放一条可审计的说明，
    而不是伪造一份看起来像真实脚本的内容——后者会让人误以为录制/回放可用。
    """
    from datetime import datetime, timedelta, timezone

    created = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    return {
        "schemaVersion": "case-script.v1",
        "caseName": case_name,
        "version": SCRIPT_VERSION,
        "script": {
            "generatedBy": "auto-test-agent-workflow",
            "note": "占位版本：执行只消费 case.yaml 与 version 号；本字段不参与执行",
        },
        "createdAt": created,
    }


def _write_config(root: Path, ui_agent_home: Path | str | None, warnings: list[str]) -> tuple[str | None, list[str]]:
    """写工作区配置：优先从外部项目复制**非密钥**部分，缺则生成最小可用配置。"""
    target = root / CONFIG_FILENAME
    source = Path(ui_agent_home) / CONFIG_FILENAME if ui_agent_home else None

    if source is not None and source.is_file():
        payload = _load_yaml(source)
        cleaned = strip_secrets(payload)
        _write_yaml(target, cleaned)
        warnings.append(
            "已从外部项目复制非密钥配置；密钥相关键被剔除，"
            "视觉能力需由本地 config.yaml / 环境变量（apiKeyEnv）提供"
        )
        return str(source), sorted(payload.keys())

    _write_yaml(
        target,
        {
            "driver": {"browser": "chromium"},
            "batch": {"concurrency": 1, "stopOnError": False},
            "vision": {"apiKeyEnv": "DASHSCOPE_API_KEY"},
        },
    )
    warnings.append("未找到外部项目的 ui-auto-agent.config.yaml，已生成最小配置（视觉能力可能降级）")
    return None, []


def _load_yaml(path: Path) -> dict[str, Any]:
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        raise WorkflowError(
            "CASE_COMPILE_FAILED",
            f"无法读取 case 定义：{path}",
            details={"path": str(path), "error": str(exc)},
        ) from exc
    return payload if isinstance(payload, dict) else {}


def _write_yaml(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")


def _write_json(path: Path, payload: Any) -> None:
    import json

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def reset_workspace(req_dir: Path | str) -> None:
    """清掉旧工作区（重跑前用）。只删本仓库内建目录，不触碰外部项目。"""
    root = Path(req_dir) / WORKSPACE_DIRNAME
    if root.exists():
        shutil.rmtree(root)


__all__ = [
    "CASE_NAME_PATTERN",
    "COMPILED_CASE_PREFIX",
    "CONFIG_FILENAME",
    "SCRIPT_VERSION",
    "UiWorkspace",
    "WORKSPACE_DIRNAME",
    "build_workspace",
    "find_compiled_cases",
    "reset_workspace",
    "strip_secrets",
]
