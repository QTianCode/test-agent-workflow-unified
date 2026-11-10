"""``workflow doctor`` 环境自检 与 ``workflow init`` 本地配置初始化。

三条设计原则：

1. **可注入**：所有环境探测都通过 :class:`DoctorEnv` 注入。测试可以模拟任意机器
   （Python 版本过低、缺 Node、CDP 端口不通、目录不可写、配置解析失败），
   不依赖运行测试的那台机器的真实状态。
2. **不越权**：``--fix`` 只做低风险动作——创建缺失的 ``config.yaml`` 模板、创建需求目录。
   绝不写入 API Key、不启动浏览器、不修改外部项目、不删除历史产物。
3. **可执行**：每个失败项都带影响范围和修复命令，而不是只报一句“缺少依赖”。
"""

from __future__ import annotations

import os
import platform
import re
import shutil
import socket
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import yaml

from . import ROOT
from .errors import WorkflowError

REQUIRED = "required"
OPTIONAL = "optional"
ADVISORY = "advisory"

MIN_PYTHON = (3, 10)
DEFAULT_CDP_PORT = 3456

# 基础运行模式：只要必需项齐全就可用，与外部能力无关。
BASE_MODES = ("offline", "text", "validate")

# 能力 → 判定所需检查项；全部 pass 才算该能力可用。
CAPABILITY_REQUIREMENTS: dict[str, tuple[str, ...]] = {
    "prd_fetch": ("node", "cdp"),
    "vision": ("vision",),
    "ui_automation": ("node", "ui_auto_agent"),
}

# 人类可读的能力名，用于汇报。
CAPABILITY_LABELS = {
    "prd_fetch": "语雀 PRD 获取",
    "vision": "原型图视觉理解",
    "ui_automation": "UI 自动化执行",
}


@dataclass
class CheckResult:
    """单项检查结论。``level`` 决定它是否影响 ``ok``。"""

    id: str
    level: str
    status: str  # pass | warn | fail | skip
    message: str
    affects: list[str] = field(default_factory=list)
    detail: dict[str, Any] = field(default_factory=dict)
    fixable: bool = False
    fix: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "level": self.level,
            "status": self.status,
            "message": self.message,
            "affects": list(self.affects),
            "detail": dict(self.detail),
            "fixable": self.fixable,
            "fix": self.fix,
        }


@dataclass
class DoctorEnv:
    """一次自检所需的全部环境事实；生产用 :func:`default_env`，测试自行构造。"""

    repo_root: Path
    config_path: Path
    requirements_root: Path
    python_version: tuple[int, int, int]
    module_available: Callable[[str], bool]
    which: Callable[[str], str | None]
    port_open: Callable[[int], bool]
    writable: Callable[[Path], bool]
    load_config: Callable[[Path], tuple[bool, dict[str, Any] | None, str | None]]
    git_dirty: Callable[[Path], bool | None]
    console_encoding: str


# ── 真实环境探测 ──────────────────────────────────────────────────────────────


def _module_available(name: str) -> bool:
    import importlib.util

    return importlib.util.find_spec(name) is not None


def _port_open(port: int, host: str = "127.0.0.1", timeout: float = 0.25) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(timeout)
        return sock.connect_ex((host, port)) == 0


def _writable(path: Path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".workflow-write-probe"
        probe.write_text("", encoding="utf-8")
        probe.unlink()
        return True
    except OSError:
        return False


def _load_config(path: Path) -> tuple[bool, dict[str, Any] | None, str | None]:
    if not path.exists():
        return False, None, f"未找到 {path}"
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        return False, None, f"YAML 解析失败：{exc}"
    except OSError as exc:
        return False, None, f"读取失败：{exc}"
    if data is None:
        return True, {}, None
    if not isinstance(data, dict):
        return False, None, "配置根节点不是对象（dict）"
    return True, data, None


def _git_dirty(repo_root: Path) -> bool | None:
    try:
        proc = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    return bool(proc.stdout.strip())


def default_env(repo_root: Path | None = None, config_path: Path | None = None) -> DoctorEnv:
    """用真实机器状态构造 :class:`DoctorEnv`。"""
    root = Path(repo_root) if repo_root is not None else ROOT

    # 需求根目录优先取 config.yaml 的 requirementsRoot，读不到则退回默认值。
    config_file = Path(config_path) if config_path is not None else root / "config.yaml"
    ok, data, _err = _load_config(config_file)
    req_root_raw = "requirements"
    if ok and isinstance(data, dict) and data.get("requirementsRoot"):
        req_root_raw = str(data["requirementsRoot"])
    requirements_root = Path(req_root_raw)
    if not requirements_root.is_absolute():
        requirements_root = root / requirements_root

    version = tuple(int(part) for part in platform.python_version_tuple()[:3])  # type: ignore[assignment]

    return DoctorEnv(
        repo_root=root,
        config_path=config_file,
        requirements_root=requirements_root,
        python_version=version,  # type: ignore[arg-type]
        module_available=_module_available,
        which=shutil.which,
        port_open=_port_open,
        writable=_writable,
        load_config=_load_config,
        git_dirty=_git_dirty,
        console_encoding=(getattr(sys.stdout, "encoding", None) or "utf-8"),
    )


# ── 单项检查 ──────────────────────────────────────────────────────────────────


def check_python(env: DoctorEnv) -> CheckResult:
    ok = env.python_version >= MIN_PYTHON
    current = ".".join(str(p) for p in env.python_version)
    required = ".".join(str(p) for p in MIN_PYTHON)
    return CheckResult(
        id="python",
        level=REQUIRED,
        status="pass" if ok else "fail",
        message=f"Python {current} 满足要求（>={required}）" if ok
        else f"Python {current} 低于最低要求 {required}",
        affects=["all"],
        detail={"current": current, "required": required},
        fix=None if ok else f"安装 Python >= {required}",
    )


def check_python_module(env: DoctorEnv, module: str, check_id: str, affects: list[str]) -> CheckResult:
    ok = env.module_available(module)
    return CheckResult(
        id=check_id,
        level=REQUIRED,
        status="pass" if ok else "fail",
        message=f"已安装 {module}" if ok else f"缺少 Python 依赖 {module}",
        affects=affects,
        detail={"module": module},
        fix=None if ok else "pip install -r requirements.txt",
    )


def check_repo_root(env: DoctorEnv) -> CheckResult:
    exists = env.repo_root.is_dir()
    ok = exists and env.writable(env.repo_root)
    if not exists:
        message, fix = f"仓库根目录不存在：{env.repo_root}", "确认在仓库根目录运行"
    elif not ok:
        message, fix = f"仓库根目录不可写：{env.repo_root}", "检查目录权限"
    else:
        message, fix = "仓库根目录存在且可写", None
    return CheckResult(
        id="repo_root",
        level=REQUIRED,
        status="pass" if ok else "fail",
        message=message,
        affects=["all"],
        detail={"path": str(env.repo_root)},
        fix=fix,
    )


def check_requirements_root(env: DoctorEnv) -> CheckResult:
    root = env.requirements_root
    if root.is_dir():
        ok = env.writable(root)
        return CheckResult(
            id="requirements_root",
            level=REQUIRED,
            status="pass" if ok else "fail",
            message=f"需求根目录存在且可写：{root}" if ok else f"需求根目录不可写：{root}",
            affects=["all"],
            detail={"path": str(root), "created": False},
            fix=None if ok else "检查目录权限，或修改 config.yaml 的 requirementsRoot",
        )

    parent = root.parent
    creatable = parent.is_dir() and env.writable(parent)
    return CheckResult(
        id="requirements_root",
        level=REQUIRED,
        status="pass" if creatable else "fail",
        message=f"需求根目录缺失但可创建：{root}" if creatable else f"需求根目录缺失且父目录不可写：{root}",
        affects=["all"],
        detail={"path": str(root), "created": False, "creatable": creatable},
        fixable=creatable,
        fix="workflow doctor --fix（创建需求根目录）" if creatable else "检查父目录权限",
    )


def check_node(env: DoctorEnv) -> CheckResult:
    found = env.which("node")
    return CheckResult(
        id="node",
        level=OPTIONAL,
        status="pass" if found else "warn",
        message=f"已找到 Node.js：{found}" if found else "未找到 Node.js",
        affects=["prd_fetch", "ui_automation"],
        detail={"path": found},
        fix=None if found else "安装 Node.js >= 22（仅 PRD 抓取与 UI 自动化需要）",
    )


def check_cdp(env: DoctorEnv, config: dict[str, Any] | None) -> CheckResult:
    port = DEFAULT_CDP_PORT
    if isinstance(config, dict):
        prd_fetch = config.get("prdFetch") or {}
        if isinstance(prd_fetch, dict) and prd_fetch.get("cdpProxyPort"):
            try:
                port = int(prd_fetch["cdpProxyPort"])
            except (TypeError, ValueError):
                port = DEFAULT_CDP_PORT

    open_ = env.port_open(port)
    return CheckResult(
        id="cdp",
        level=OPTIONAL,
        status="pass" if open_ else "warn",
        message=f"CDP 端口 {port} 可连接" if open_ else f"CDP 端口 {port} 未监听",
        affects=["prd_fetch"],
        detail={"port": port},
        fix=None if open_ else "开启浏览器远程调试（chrome://inspect/#remote-debugging）",
    )


def check_vision(env: DoctorEnv, config: dict[str, Any] | None) -> CheckResult:
    vision = (config or {}).get("vision") or {}
    if not isinstance(vision, dict):
        vision = {}

    api_key = vision.get("apiKey")
    api_key_env = vision.get("apiKeyEnv")
    env_key_set = bool(api_key_env) and bool(os.environ.get(str(api_key_env)))
    configured = bool(api_key) or env_key_set

    if configured:
        source = "config.yaml" if api_key else f"环境变量 {api_key_env}"
        message = f"视觉模型已配置（{source}）"
    else:
        message = "视觉模型未配置，原型图识图降级为文本驱动"

    return CheckResult(
        id="vision",
        level=OPTIONAL,
        status="pass" if configured else "warn",
        message=message,
        affects=["vision"],
        detail={"model": vision.get("model"), "apiKeyEnv": api_key_env},
        fix=None if configured else "在 config.yaml 的 vision 段填 apiKey，或设置 DASHSCOPE_API_KEY",
    )


def check_ui_auto_agent(env: DoctorEnv, config: dict[str, Any] | None) -> CheckResult:
    internal = (config or {}).get("uiAutomation") or {}
    if isinstance(internal, dict) and internal.get("mode") == "internal":
        entry = env.repo_root / "app" / "ui_automation" / "packages" / "mcp-server" / "dist" / "src" / "index.js"
        configured = entry.is_file()
        return CheckResult(
            id="ui_auto_agent",
            level=OPTIONAL,
            status="pass" if configured else "warn",
            message=(
                f"内部 UI Harness 已构建：{entry}"
                if configured
                else f"内部 UI Harness 尚未构建：{entry}"
            ),
            affects=["ui_automation"],
            detail={"mode": "internal", "entry": str(entry), "entryExists": configured},
            fix=None if configured else "pnpm --dir app/ui_automation install --frozen-lockfile; pnpm --dir app/ui_automation build",
        )

    section = (config or {}).get("uiAutoAgent") or {}
    if not isinstance(section, dict):
        section = {}

    mode = section.get("mode")
    detail: dict[str, Any] = {"mode": mode}
    configured = False
    message = "ui-auto-agent 未配置，UI 自动化不可用"

    if mode == "mcp":
        mcp = section.get("mcp") or {}
        command = mcp.get("command") if isinstance(mcp, dict) else None
        args = mcp.get("args") if isinstance(mcp, dict) else None
        configured = bool(command) and bool(args)
        detail.update({"command": command, "args": args})
        if configured:
            entry = args[-1] if isinstance(args, list) and args else None
            entry_exists = Path(str(entry)).exists() if entry else False
            detail["entryExists"] = entry_exists
            message = f"ui-auto-agent 已配置（mcp）{'，入口文件存在' if entry_exists else '，入口文件不存在'}"
            if not entry_exists:
                configured = False
                message = "ui-auto-agent 已配置（mcp）但入口文件不存在"
    elif mode == "local":
        workspace = section.get("workspaceRoot")
        configured = bool(workspace) and Path(str(workspace)).is_dir()
        detail["workspaceRoot"] = workspace
        message = (
            f"ui-auto-agent 已配置（local）：{workspace}"
            if configured
            else f"ui-auto-agent 的 workspaceRoot 不存在：{workspace}"
        )

    return CheckResult(
        id="ui_auto_agent",
        level=OPTIONAL,
        status="pass" if configured else "warn",
        message=message,
        affects=["ui_automation"],
        detail=detail,
        fix=None if configured else "在 config.yaml 的 uiAutoAgent 段填 mcp 或 local 接入点",
    )


def check_git(env: DoctorEnv) -> CheckResult:
    dirty = env.git_dirty(env.repo_root)
    if dirty is None:
        return CheckResult(
            id="git",
            level=ADVISORY,
            status="skip",
            message="无法读取 Git 状态（可能不是 Git 仓库）",
            detail={},
        )
    return CheckResult(
        id="git",
        level=ADVISORY,
        status="warn" if dirty else "pass",
        message="工作区有未提交改动（不影响运行）" if dirty else "Git 工作区干净",
        detail={"dirty": dirty},
    )


def check_console(env: DoctorEnv) -> CheckResult:
    encoding = (env.console_encoding or "").lower().replace("-", "")
    utf8 = encoding.startswith("utf8")
    return CheckResult(
        id="console_encoding",
        level=ADVISORY,
        status="pass" if utf8 else "warn",
        message=f"控制台编码 {env.console_encoding}（UTF-8，可直接输出符号）" if utf8
        else f"控制台编码 {env.console_encoding} 非 UTF-8，建议加 --ascii",
        detail={"encoding": env.console_encoding},
        fix=None if utf8 else "命令加 --ascii（保留原生编码，使用 ASCII 符号）",
    )


# ── 汇总 ──────────────────────────────────────────────────────────────────────


def evaluate(env: DoctorEnv) -> dict[str, Any]:
    """运行全部检查并汇总；``ok`` 只由 ``required`` 项决定。"""
    ok, config, config_error = env.load_config(env.config_path)

    if not env.config_path.exists():
        config_check = CheckResult(
            id="config",
            level=OPTIONAL,
            status="warn",
            message="未找到 config.yaml，外部能力（PRD 获取/视觉/UI 自动化）不可用",
            affects=["prd_fetch", "vision", "ui_automation"],
            detail={"path": str(env.config_path)},
            fixable=True,
            fix="workflow init（从 config.example.yaml 生成本地模板）",
        )
    elif not ok:
        config_check = CheckResult(
            id="config",
            level=OPTIONAL,
            status="warn",
            message=f"config.yaml 不可用：{config_error}",
            affects=["prd_fetch", "vision", "ui_automation"],
            detail={"path": str(env.config_path), "error": config_error},
            fixable=True,
            fix="workflow init --config <PATH>（仅生成模板，不覆盖已有文件）",
        )
    else:
        config_check = CheckResult(
            id="config",
            level=OPTIONAL,
            status="pass",
            message="config.yaml 已加载",
            detail={"path": str(env.config_path)},
        )

    checks = [
        check_python(env),
        check_python_module(env, "yaml", "pyyaml", ["validate", "compile", "orchestrate"]),
        check_python_module(env, "jsonschema", "jsonschema", ["validate"]),
        check_repo_root(env),
        check_requirements_root(env),
        config_check,
        check_node(env),
        check_cdp(env, config),
        check_vision(env, config),
        check_ui_auto_agent(env, config),
        check_git(env),
        check_console(env),
    ]

    required_failed = [c.id for c in checks if c.level == REQUIRED and c.status == "fail"]
    all_ok = not required_failed

    passed = {c.id for c in checks if c.status == "pass"}
    unavailable = [
        cap for cap, needed in CAPABILITY_REQUIREMENTS.items() if not set(needed) <= passed
    ]
    available = [cap for cap in CAPABILITY_REQUIREMENTS if cap not in unavailable]

    return {
        "ok": all_ok,
        "checks": [c.to_dict() for c in checks],
        "availableModes": list(BASE_MODES) if all_ok else [],
        "availableCapabilities": available,
        "unavailableCapabilities": unavailable,
        "summary": {
            "requiredFailed": required_failed,
            "optionalMissing": [
                c.id for c in checks if c.level == OPTIONAL and c.status != "pass"
            ],
            "advisory": [c.id for c in checks if c.level == ADVISORY and c.status == "warn"],
        },
    }


def apply_fixes(env: DoctorEnv) -> list[dict[str, str]]:
    """低风险修复。只允许：创建 config.yaml 模板、创建需求根目录。

    明确不做：写入 API Key、启动浏览器、修改外部项目、删除任何已有产物。
    """
    actions: list[dict[str, str]] = []

    if not env.config_path.exists():
        example = env.repo_root / "config.example.yaml"
        if example.exists():
            env.config_path.parent.mkdir(parents=True, exist_ok=True)
            env.config_path.write_text(example.read_text(encoding="utf-8"), encoding="utf-8")
            actions.append({"action": "create_config", "path": str(env.config_path)})
        else:
            actions.append(
                {"action": "skip_config", "path": str(env.config_path), "reason": "缺少 config.example.yaml"}
            )

    if not env.requirements_root.is_dir():
        try:
            env.requirements_root.mkdir(parents=True, exist_ok=True)
            actions.append({"action": "create_requirements_root", "path": str(env.requirements_root)})
        except OSError as exc:
            actions.append(
                {"action": "skip_requirements_root", "path": str(env.requirements_root), "reason": str(exc)}
            )

    return actions


# ── 输出 ──────────────────────────────────────────────────────────────────────


def format_report(report: dict[str, Any], ascii_mode: bool = False) -> list[str]:
    """人读报告：按 level 分组，失败项必须带影响与修复命令。"""
    symbols = (
        {"pass": "[PASS]", "warn": "[WARN]", "fail": "[FAIL]", "skip": "[SKIP]"}
        if ascii_mode
        else {"pass": "✓", "warn": "!", "fail": "✗", "skip": "-"}
    )
    labels = {REQUIRED: "必需", OPTIONAL: "可选", ADVISORY: "建议"}

    lines: list[str] = []
    lines.append("=== 环境自检（workflow doctor）===")
    for level in (REQUIRED, OPTIONAL, ADVISORY):
        group = [c for c in report["checks"] if c["level"] == level]
        if not group:
            continue
        lines.append("")
        lines.append(f"── {labels[level]}项 ──")
        for check in group:
            symbol = symbols.get(check["status"], "·")
            lines.append(f"  {symbol} {check['id']}: {check['message']}")
            if check.get("fix") and check["status"] != "pass":
                lines.append(f"      修复：{check['fix']}")

    lines.append("")
    lines.append("── 可用性 ──")
    lines.append(
        "  可用模式：" + ("、".join(report["availableModes"]) if report["availableModes"] else "无（必需项未通过）")
    )
    if report["availableCapabilities"]:
        lines.append(
            "  可用能力：" + "、".join(CAPABILITY_LABELS.get(c, c) for c in report["availableCapabilities"])
        )
    if report["unavailableCapabilities"]:
        lines.append(
            "  不可用能力："
            + "、".join(CAPABILITY_LABELS.get(c, c) for c in report["unavailableCapabilities"])
        )

    if report["ok"]:
        lines.append("")
        lines.append(f"  {symbols['pass']} 必需项全部通过：离线/文本/校验模式可用")
    else:
        lines.append("")
        lines.append(
            f"  {symbols['fail']} 必需项未通过："
            + "、".join(report["summary"]["requiredFailed"])
            + "（修复后重跑 workflow doctor）"
        )

    return lines


def build_template(target: Path, repo_root: Path) -> tuple[str, Path]:
    """取配置模板文本；优先仓库内 config.example.yaml。"""
    example = repo_root / "config.example.yaml"
    if not example.exists():
        raise WorkflowError(
            "CONFIG_NOT_FOUND",
            f"缺少配置模板：{example}",
            details={"path": str(example), "target": str(target)},
        )
    return example.read_text(encoding="utf-8"), example


# 交互填写支持的本机覆盖项。
# 用行首锚定的正则而不是裸字符串：模板注释里也会出现 `mode: mcp` 之类的字样，
# 裸字符串替换会把注释也改掉，或因为出现两次而误判为"可以替换"。
# group(1) 保留 key 与缩进，group(2) 保留行尾注释与对齐。
OVERRIDE_PATTERNS: dict[str, str] = {
    "requirementsRoot": r"(?m)^(requirementsRoot:\s*)\S+(.*)$",
}

# 段内键：统一项目的模板里 `mode` / `browser` 会在多个段出现
# （uiAutomation / uiAutoAgent / prdFetch），只按缩进匹配会命中多次而被整条跳过。
# 因此先定位所属 section，再只在段内替换。
SECTION_OVERRIDES: dict[str, tuple[str, str]] = {
    "uiAutoAgent.mode": ("uiAutoAgent", "mode"),
    "prdFetch.browser": ("prdFetch", "browser"),
}


def _apply_section_override(text: str, section: str, key: str, value: str) -> tuple[str, bool]:
    """在 ``section:`` 段内替换 ``key`` 的值；段或字段不存在时返回 (原文, False)。"""
    header = re.search(rf"(?m)^{re.escape(section)}:[ \t]*(?:#.*)?$", text)
    if header is None:
        return text, False
    match = re.compile(
        rf"(?m)^[ \t]+{re.escape(key)}:[ \t]*(\S+)([^\n]*)"
    ).search(text, header.end())
    if match is None:
        return text, False
    # 命中必须仍在同一段内：中间若出现新的顶层 key，说明该段没有这个字段。
    if re.search(r"(?m)^[^\s#][^\n]*:", text[header.end():match.start()]):
        return text, False
    start, end = match.span(1)
    return text[:start] + value + text[end:], True


def apply_overrides(text: str, overrides: dict[str, str]) -> tuple[str, dict[str, str]]:
    """对模板做最小替换，保留全部注释与对齐。

    返回 (新文本, 实际生效的覆盖项)。锚点缺失或**出现多次**时一律跳过而不是猜——
    宁可让用户手工填写，也不写出一份错位的配置。
    """
    applied: dict[str, str] = {}
    for key, value in overrides.items():
        if not value:
            continue
        section = SECTION_OVERRIDES.get(key)
        if section is not None:
            text, ok = _apply_section_override(text, section[0], section[1], value)
            if ok:
                applied[key] = value
            continue
        pattern = OVERRIDE_PATTERNS.get(key)
        if pattern is None:
            continue
        matches = list(re.finditer(pattern, text))
        if len(matches) != 1:
            continue
        match = matches[0]
        text = text[: match.start()] + match.group(1) + value + match.group(2) + text[match.end():]
        applied[key] = value
    return text, applied


def init_config(
    target: Path,
    repo_root: Path = ROOT,
    interactive: bool = False,
    prompt: Callable[[str], str] | None = None,
) -> dict[str, Any]:
    """生成/检查本地 config.yaml。

    - 文件不存在：从 config.example.yaml 生成；交互模式下逐项询问本机覆盖值。
    - 文件已存在：**只报告差异，绝不覆盖**。
    """
    target = Path(target)

    if target.exists():
        _ok, existing, err = _load_config(target)
        example_text, example_path = build_template(target, repo_root)
        example_data = yaml.safe_load(example_text) or {}
        existing_keys = set(existing or {})
        example_keys = set(example_data or {})
        return {
            "ok": True,
            "action": "exists",
            "path": str(target),
            "overwritten": False,
            "message": "config.yaml 已存在，仅报告差异，未做任何修改",
            "error": err,
            "missingKeys": sorted(example_keys - existing_keys),
            "extraKeys": sorted(existing_keys - example_keys),
            "template": str(example_path),
        }

    text, example_path = build_template(target, repo_root)
    overrides: dict[str, str] = {}

    if interactive and prompt is not None:
        for key, question in (
            ("uiAutoAgent.mode", "ui-auto-agent 接入模式（mcp/local，留空跳过）"),
            ("requirementsRoot", "需求根目录（留空跳过）"),
            ("prdFetch.browser", "PRD 抓取浏览器（auto/chrome/edge，留空跳过）"),
        ):
            answer = (prompt(question) or "").strip()
            if answer:
                overrides[key] = answer

    text, applied = apply_overrides(text, overrides)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")

    return {
        "ok": True,
        "action": "created",
        "path": str(target),
        "overwritten": False,
        "message": "已从模板生成 config.yaml（请按本机修改路径与密钥）",
        "template": str(example_path),
        "overrides": applied,
        "skippedOverrides": sorted(set(overrides) - set(applied)),
    }


__all__ = [
    "ADVISORY",
    "CAPABILITY_LABELS",
    "CAPABILITY_REQUIREMENTS",
    "CheckResult",
    "DoctorEnv",
    "MIN_PYTHON",
    "OPTIONAL",
    "OVERRIDE_PATTERNS",
    "REQUIRED",
    "apply_fixes",
    "apply_overrides",
    "check_cdp",
    "check_console",
    "check_git",
    "check_node",
    "check_python",
    "check_python_module",
    "check_repo_root",
    "check_requirements_root",
    "check_ui_auto_agent",
    "check_vision",
    "default_env",
    "evaluate",
    "format_report",
    "init_config",
]
