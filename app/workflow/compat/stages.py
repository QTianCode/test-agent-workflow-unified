"""阶段注册表：区分「编排器能执行的」与「必须由 Agent/人工完成的」。

这是返工里最重要的一处修正。原计划把
``source_check → prd_analysis → testcase_generation → compile`` 当成一条可离线执行的流水线，
但实测：

- ``2-testcase-gen/`` / ``3-code-review/`` / ``4-code-completeness/`` / ``5-ui-automation/``
  都是 **0 个 .py**，是纯 SKILL；
- ``1-prd-analysis/`` 虽有 7 个 .py，但属于"取 PRD → 归一化 → 生成"，需要外部输入与语义判断。

也就是说 ``prd_analysis`` / ``testcase_generation`` **没有确定性实现**，编排器**无法执行**它们。
硬要实现只有两种结局：伪造 ``passed``，或在莫名其妙的地方停住——两者都不可接受。

因此阶段分三类：

| kind | 含义 | 编排器的职责 |
|---|---|---|
| ``executable`` | 有确定性实现 | **执行**，写产物与状态 |
| ``agent`` | 按 SKILL 由 Agent/人工完成 | **只观测**产物与门禁结论，不执行、不伪造 |
| ``external`` | 需要 MCP/Harness | 能力不可用时明确 ``blocked`` / ``skipped`` |

``agent`` 阶段的"通过"是**观测结论**（产物齐备 + 门禁通过），不是"我们跑过了"。
"""

from __future__ import annotations

from dataclasses import dataclass

KIND_EXECUTABLE = "executable"
KIND_AGENT = "agent"
KIND_EXTERNAL = "external"

KINDS: tuple[str, ...] = (KIND_EXECUTABLE, KIND_AGENT, KIND_EXTERNAL)

# 可执行 / 需人工 的展示名（人读输出用中文）
KIND_LABELS = {
    KIND_EXECUTABLE: "可执行",
    KIND_AGENT: "需 Agent/人工",
    KIND_EXTERNAL: "需外部能力",
}


@dataclass(frozen=True)
class Stage:
    """一个阶段的静态定义。"""

    name: str
    kind: str
    title: str
    depends_on: tuple[str, ...] = ()
    optional: bool = False
    # 离线模式下能否推进到通过（executable 与 agent 可以；external 不行）
    offline_capable: bool = True
    # 相对需求目录的产物 glob；用于 agent 阶段"观测产物是否齐备"
    outputs: tuple[str, ...] = ()
    # 需要的 doctor 检查项（external 阶段用）
    requires: tuple[str, ...] = ()
    # 需 Agent/人工时给出的下一步指引
    guidance: str = ""


STAGES: tuple[Stage, ...] = (
    Stage(
        name="source_check",
        kind=KIND_EXECUTABLE,
        title="源检查",
        outputs=("source",),
        guidance="把 PRD 放进 requirements/<REQ>/source/ 后重试",
    ),
    Stage(
        name="prd_analysis",
        kind=KIND_AGENT,
        title="需求分析（REQ/UI）",
        depends_on=("source_check",),
        outputs=("requirement/*.yaml", "requirement/*.md"),
        guidance=(
            "按 agent/skills/prd-analysis/SKILL.md 完成：PRD 归一化 → 生成 REQ/UI 资产 → 过 schema 与质量门禁；"
            "编排器只观测产物与门禁结论，不代替这一步"
        ),
    ),
    Stage(
        name="testcase_generation",
        kind=KIND_AGENT,
        title="生成测试用例（TC）",
        depends_on=("prd_analysis",),
        # 新管线写 testcase/，旧管线写 testcases/；两种目录都要能观测到
        outputs=("testcase/*.yaml", "testcase/*.md", "testcases/*.yaml", "testcases/*.md"),
        guidance="按 agent/skills/testcase-generation/SKILL.md 从 REQ 生成 TC 资产（含正向/异常/边界）",
    ),
    Stage(
        name="compile",
        kind=KIND_EXECUTABLE,
        title="编译 case.v1",
        depends_on=("testcase_generation",),
        # workflow compile 写 automation/case-*.yaml；工具⑤ 服务写 automation/cases/
        outputs=("automation/case-*.yaml", "automation/cases/*.yaml"),
    ),
    Stage(
        name="code_review",
        kind=KIND_AGENT,
        title="代码库评审（IMP）",
        depends_on=("testcase_generation",),
        optional=True,
        # 旧目录 impact/IMP-*.yaml；新管线写 review/code-review*.yaml
        outputs=("impact/*.yaml", "review/code-review*.yaml", "review/IMP-*.yaml"),
        guidance="按 agent/skills/code-review/SKILL.md 生成 IMP；属于可选分支，不阻塞默认路径",
    ),
    Stage(
        name="completeness_review",
        kind=KIND_AGENT,
        title="用例评审代码完成度（REV）",
        depends_on=("testcase_generation",),
        optional=True,
        # 旧目录 review/REV-*.yaml；新管线写 review/completeness*.yaml
        outputs=("review/REV-*.yaml", "review/completeness*.yaml", "review/*完成度*.yaml"),
        guidance="按 agent/skills/completeness-review/SKILL.md 生成 REV；属于可选分支，不阻塞默认路径",
    ),
    Stage(
        name="ui_automation",
        kind=KIND_EXTERNAL,
        title="UI 自动化执行",
        depends_on=("compile",),
        offline_capable=False,
        requires=("ui_auto_agent", "node"),
        outputs=("automation/report-*", "coverage/*.yaml"),
        guidance=(
            "在 config.yaml 配置 uiAutomation.mode=internal（默认，使用本仓库内化 Harness），"
            "或配置 uiAutoAgent（mcp/local）接入外部 ui-auto-agent；也可显式使用 --offline 跳过"
        ),
    ),
    Stage(
        name="coverage",
        kind=KIND_EXTERNAL,
        title="回写覆盖矩阵（COV）",
        depends_on=("ui_automation",),
        offline_capable=False,
        requires=("ui_auto_agent", "node"),
        outputs=("coverage/*.yaml",),
        guidance="覆盖矩阵由 UI Harness 的执行报告回写；未真实执行时不得伪造",
    ),
)

BY_NAME: dict[str, Stage] = {stage.name: stage for stage in STAGES}

DEPENDENCIES: dict[str, tuple[str, ...]] = {stage.name: stage.depends_on for stage in STAGES}

# 默认黄金路径：只含必做阶段；可选分支（code_review/completeness_review）不在其中，
# 不得因为它们而未完成就阻塞默认路径。
GOLDEN_PATH: tuple[str, ...] = (
    "source_check",
    "prd_analysis",
    "testcase_generation",
    "compile",
    "ui_automation",
    "coverage",
)

# 人工审核门禁：走完这些阶段后必须停下等批准，不能自动往下游传
APPROVAL_GATES: tuple[str, ...] = ("prd_analysis", "testcase_generation")

OPTIONAL_STAGES: tuple[str, ...] = tuple(stage.name for stage in STAGES if stage.optional)


def get(name: str) -> Stage:
    stage = BY_NAME.get(name)
    if stage is None:
        raise KeyError(name)
    return stage


def ordered(names: tuple[str, ...] | None = None) -> list[Stage]:
    """按注册顺序返回阶段（注册顺序即依赖顺序，便于确定性地遍历/展示）。"""
    if names is None:
        return list(STAGES)
    return [BY_NAME[name] for name in names if name in BY_NAME]


def golden_path() -> list[Stage]:
    return ordered(GOLDEN_PATH)


def upstream_closure(name: str) -> set[str]:
    """``name`` 的全部上游（含自身）。"""
    result: set[str] = set()
    stack = [name]
    while stack:
        current = stack.pop()
        if current in result:
            continue
        result.add(current)
        for parent in BY_NAME[current].depends_on if current in BY_NAME else ():
            stack.append(parent)
    return result


def plan_for(target: str, *, include_optional: bool = False) -> list[Stage]:
    """到达 ``target`` 所需执行/观测的阶段序列（拓扑序）。"""
    needed = upstream_closure(target)
    if not include_optional:
        needed = {item for item in needed if not BY_NAME[item].optional or item == target}
    return [stage for stage in STAGES if stage.name in needed]


__all__ = [
    "APPROVAL_GATES",
    "BY_NAME",
    "DEPENDENCIES",
    "GOLDEN_PATH",
    "KINDS",
    "KIND_AGENT",
    "KIND_EXECUTABLE",
    "KIND_EXTERNAL",
    "KIND_LABELS",
    "OPTIONAL_STAGES",
    "STAGES",
    "Stage",
    "get",
    "golden_path",
    "ordered",
    "plan_for",
    "upstream_closure",
]
