"""统一错误对象与退出码契约。

两条消费路径必须同时成立：

- 机器：稳定的 ``code`` + 退出码，可直接用于 CI 判断与重试策略；
- 人：``impact`` / ``suggested_actions`` / ``resume_from`` 给出可执行的下一步，
  避免用户拿到一句“失败了”却不知道该敲什么命令。

退出码是固定契约，不得随命令变化：

==== ==========================================
0    成功
1    校验或阶段失败
2    参数错误（用法问题，未执行任何阶段）
3    环境或配置阻断（缺依赖、缺配置、外部能力不可用）
4    等待人工审核
==== ==========================================
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

# ── 固定退出码 ────────────────────────────────────────────────────────────────
EXIT_OK = 0
EXIT_FAILED = 1
EXIT_USAGE = 2
EXIT_BLOCKED = 3
EXIT_AWAITING_REVIEW = 4


@dataclass(frozen=True)
class ErrorSpec:
    """错误码的默认语义；实例可在构造时覆盖 impact/recoverable。"""

    exit_code: int
    impact: str
    recoverable: bool
    suggested_actions: tuple[str, ...] = ()


# ── 错误码目录 ────────────────────────────────────────────────────────────────
# 每个码都带默认退出码、影响说明、可恢复性和建议动作，保证错误在无补充信息时也可用。
ERROR_CATALOG: dict[str, ErrorSpec] = {
    "INVALID_ARGUMENT": ErrorSpec(
        EXIT_USAGE,
        "命令参数不合法，未执行任何阶段，也没有产生任何产物。",
        True,
        ("workflow --help",),
    ),
    "UNKNOWN_COMMAND": ErrorSpec(
        EXIT_USAGE,
        "命令不存在，未执行任何阶段。",
        True,
        ("workflow --help",),
    ),
    "CONFIG_NOT_FOUND": ErrorSpec(
        EXIT_BLOCKED,
        "缺少 config.yaml，依赖外部能力的阶段（PRD 获取/视觉识别/UI 自动化）无法读取配置。",
        True,
        ("workflow init", "复制 config.example.yaml 为 config.yaml"),
    ),
    "CONFIG_INVALID": ErrorSpec(
        EXIT_BLOCKED,
        "config.yaml 结构或字段非法，相关外部能力被阻断，离线阶段仍可执行。",
        True,
        ("workflow doctor", "对照 config.example.yaml 检查字段"),
    ),
    "REQUIREMENTS_ROOT_INVALID": ErrorSpec(
        EXIT_BLOCKED,
        "需求工作区根目录不存在或不可写，无法创建或读取需求产物。",
        True,
        ("确认 config.yaml 的 requirementsRoot", "workflow doctor"),
    ),
    "REQ_DIR_NOT_FOUND": ErrorSpec(
        EXIT_USAGE,
        "指定的需求目录不存在，未执行任何阶段。",
        True,
        ("确认 REQ_DIR 拼写", "workflow status <REQ_DIR>"),
    ),
    "SOURCE_MISSING": ErrorSpec(
        EXIT_FAILED,
        "需求源文件缺失，需求分析无法保真完成，下游用例不可信。",
        True,
        ("补齐 requirements/<REQ>/*/source/", "重新运行 1-prd-analysis/prd_fetch.py"),
    ),
    "ASSET_SCHEMA_INVALID": ErrorSpec(
        EXIT_FAILED,
        "资产不符合 schema，下游工具不能安全消费该资产。",
        True,
        ("python validate.py <asset.yaml>", "按报错字段路径修正资产"),
    ),
    "MANIFEST_INVALID": ErrorSpec(
        EXIT_FAILED,
        "manifest.yaml 非法，运行状态与资产索引不可信。",
        True,
        ("workflow status <REQ_DIR>", "从备份或产物重建 manifest.yaml"),
    ),
    "PYTHON_DEPENDENCY_MISSING": ErrorSpec(
        EXIT_BLOCKED,
        "缺少 Python 依赖（jsonschema/pyyaml），校验与编译不可用。",
        True,
        ("pip install -r requirements.txt",),
    ),
    "NODE_NOT_FOUND": ErrorSpec(
        EXIT_BLOCKED,
        "未找到 Node.js，MCP server 与 PRD 抓取不可用；离线阶段不受影响。",
        True,
        ("安装 Node.js >= 22", "workflow doctor"),
    ),
    "CDP_NOT_AVAILABLE": ErrorSpec(
        EXIT_BLOCKED,
        "浏览器远程调试不可用，PRD 抓取被阻断；其余阶段不受影响。",
        True,
        ("在 chrome://inspect/#remote-debugging 勾选 Allow remote debugging", "workflow doctor"),
    ),
    "BROWSER_NOT_LOGGED_IN": ErrorSpec(
        EXIT_BLOCKED,
        "浏览器未登录目标站点，抓取会得到无权限页面。",
        True,
        ("在默认浏览器登录目标站点后重试",),
    ),
    "OUTPUT_NOT_WRITABLE": ErrorSpec(
        EXIT_BLOCKED,
        "输出目录不可写，产物无法落盘；已有产物未被修改。",
        True,
        ("检查目录权限或改用 --output 指定可写目录",),
    ),
    "VISION_NOT_CONFIGURED": ErrorSpec(
        EXIT_BLOCKED,
        "未配置视觉模型，原型图视觉理解降级为文本驱动。",
        True,
        ("在 config.yaml 的 vision 段填 apiKey", "设置 DASHSCOPE_API_KEY 环境变量"),
    ),
    "UI_AUTO_AGENT_NOT_CONFIGURED": ErrorSpec(
        EXIT_BLOCKED,
        "未配置 ui-auto-agent 接入点，UI 执行不可用；可停在 compile 阶段。",
        True,
        ("在 config.yaml 填 uiAutoAgent（mcp 或 local）", "workflow doctor"),
    ),
    "UI_VISUAL_CONFIRMATION_REQUIRED": ErrorSpec(
        EXIT_BLOCKED,
        "有 case 停在视觉定位待人工确认（visual_required）；那是 Harness 能力要求的人工环节，"
        "编排器不代替人工提交候选，也不把它算作失败。",
        True,
        ("用 get_visual_request 查看待确认信息与截图", "人工确认后 workflow resume <REQ_DIR>"),
    ),
    # 保留码：真实执行链路已接入（workflow/ui_execution.py），此码不再由主路径抛出。
    # 保留它是因为**已落盘的 manifest 里可能记着这个码**——删掉会让旧运行记录无法解析。
    "UI_EXECUTION_NOT_AVAILABLE": ErrorSpec(
        EXIT_BLOCKED,
        "（保留码）真实执行链路曾未接入；现已接入，新运行不会再出现此码。",
        True,
        ("workflow doctor 确认能力可用性", "python -m workflow report <REQ_DIR> 查看当前状态"),
    ),
    "AGENT_STAGE_REQUIRED": ErrorSpec(
        EXIT_BLOCKED,
        "该阶段没有确定性实现，需由 Agent/人工按 SKILL 完成；编排器不会代替这一步，也不会伪造通过。",
        True,
        ("查看对应工具目录的 SKILL.md", "workflow status <REQ_DIR> 查看缺失的产物"),
    ),
    "PRD_NORMALIZE_FAILED": ErrorSpec(
        EXIT_FAILED,
        "PRD 归一化失败，事实层不可用，无法生成 REQ/UI。",
        True,
        ("检查 source/prd 镜像是否完整", "重新运行 1-prd-analysis/prd_normalize.py"),
    ),
    "VISION_RESPONSE_INVALID": ErrorSpec(
        EXIT_FAILED,
        "视觉模型返回非法结构，识图结果不可采信。",
        True,
        ("重试识别", "改用文本驱动并在 UI- 标注 notes: 待核对原图"),
    ),
    "CASE_COMPILE_FAILED": ErrorSpec(
        EXIT_FAILED,
        "TC → case.v1 编译失败，该用例无法执行；其他用例不受影响。",
        True,
        ("查看编译错误中的 testcaseId 与字段路径", "修正 TC 的 locator/step 后重跑 compile"),
    ),
    "MCP_CALL_FAILED": ErrorSpec(
        EXIT_FAILED,
        "MCP 调用失败，UI 能力不可用；本地产物未被破坏。",
        True,
        ("确认 ui-auto-agent MCP server 已启动", "workflow doctor"),
    ),
    "UI_RUN_FAILED": ErrorSpec(
        EXIT_FAILED,
        "UI 执行失败，需按归因区分 locator/断言/站点/harness 后再决定是否重试。",
        True,
        ("查看 COV 的 error.attribution 与 evidence", "workflow rerun <REQ_DIR> --failed"),
    ),
    "OUTPUT_NOT_FOUND": ErrorSpec(
        EXIT_USAGE,
        "工具输出索引包含不存在或越界的路径，运行未关闭。",
        True,
        ("先生成工具产物，再执行 workflow tool finish",),
    ),
    # 保留码：当前 12 个命令全部已实现，此码在生产路径上不可达。
    # 保留它是为了给"将来新增命令、尚未实现"留一个**显式失败**的出口——
    # 占位命令必须报错而不是假装成功（有回归测试守着这个契约）。
    "NOT_IMPLEMENTED": ErrorSpec(
        EXIT_BLOCKED,
        "该命令尚未实现，属于计划中的后续里程碑。",
        True,
        ("查看 docs/workflow-cli-reference.md 确认已实现的命令",),
    ),
}

# 本计划要求首批必须覆盖的错误码（用于回归：新增码可以，丢失码不行）。
REQUIRED_ERROR_CODES: tuple[str, ...] = (
    "CONFIG_NOT_FOUND",
    "CONFIG_INVALID",
    "REQUIREMENTS_ROOT_INVALID",
    "REQ_DIR_NOT_FOUND",
    "SOURCE_MISSING",
    "ASSET_SCHEMA_INVALID",
    "MANIFEST_INVALID",
    "PYTHON_DEPENDENCY_MISSING",
    "NODE_NOT_FOUND",
    "CDP_NOT_AVAILABLE",
    "BROWSER_NOT_LOGGED_IN",
    "OUTPUT_NOT_WRITABLE",
    "VISION_NOT_CONFIGURED",
    "UI_AUTO_AGENT_NOT_CONFIGURED",
    "PRD_NORMALIZE_FAILED",
    "VISION_RESPONSE_INVALID",
    "CASE_COMPILE_FAILED",
    "MCP_CALL_FAILED",
    "UI_RUN_FAILED",
)


@dataclass
class WorkflowError(Exception):
    """统一的失败对象。

    ``impact`` / ``recoverable`` / ``suggested_actions`` 未显式给出时，从
    :data:`ERROR_CATALOG` 取默认值，保证任何抛错点都不会退化成“裸异常”。
    """

    code: str
    message: str
    stage: str | None = None
    impact: str | None = None
    recoverable: bool | None = None
    suggested_actions: list[str] = field(default_factory=list)
    resume_from: str | None = None
    details: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        spec = ERROR_CATALOG.get(self.code)
        if spec is None:
            raise ValueError(f"未知错误码：{self.code!r}（需先登记到 ERROR_CATALOG）")
        if self.impact is None:
            self.impact = spec.impact
        if self.recoverable is None:
            self.recoverable = spec.recoverable
        if not self.suggested_actions:
            self.suggested_actions = list(spec.suggested_actions)
        Exception.__init__(self, f"[{self.code}] {self.message}")

    @property
    def exit_code(self) -> int:
        """该错误对应的固定退出码。"""
        return ERROR_CATALOG[self.code].exit_code

    def to_dict(self) -> dict[str, Any]:
        """机器可读表示；``ok`` 恒为 False，便于与成功结果统一消费。"""
        return {
            "ok": False,
            "error": {
                "code": self.code,
                "stage": self.stage,
                "message": self.message,
                "impact": self.impact,
                "recoverable": self.recoverable,
                "suggestedActions": list(self.suggested_actions),
                "resumeFrom": self.resume_from,
                "details": dict(self.details),
            },
        }

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=2)


__all__ = [
    "ERROR_CATALOG",
    "REQUIRED_ERROR_CODES",
    "ErrorSpec",
    "WorkflowError",
    "EXIT_OK",
    "EXIT_FAILED",
    "EXIT_USAGE",
    "EXIT_BLOCKED",
    "EXIT_AWAITING_REVIEW",
]
