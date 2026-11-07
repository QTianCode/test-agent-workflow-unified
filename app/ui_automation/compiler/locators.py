"""locator 编译。

政策（同时满足计划意图与外部契约）：

- **接受** ``role`` / ``text`` / ``label``：语义定位，可直接写入静态 case；
- **拒绝** ``css`` / ``xpath``：不是能力问题（harness 其实支持），而是本项目约定
  "测试用例的 target 用语义 locator，不写死 css/xpath"（AI_GUIDE §9）。放行它们会让
  用例重新退化成选择器脆片，所以在编译期就挡住；
- **``nl`` 不落盘**：契约的 ``CASE_LOCATOR_KINDS`` 明确排除 ``nl``（它是 M1.5 预留，
  运行时会话内解析，无法写进静态 case）。编译器**不伪造**精确 selector，而是把它降级为
  ``needs_review``，把"由谁在什么时候定位"交还给 Harness 的 AI 定位能力——这正是计划的意图。
- 原样保留 ``kind`` 与来源字段，便于回溯与排障。
"""

from __future__ import annotations

from typing import Any

from .errors import CompileError

# 允许写入静态 case 的语义 locator
CASE_EMITTABLE_LOCATOR_KINDS: tuple[str, ...] = ("role", "text", "label")

# 项目约定禁止：会让用例退化成选择器脆片
FORBIDDEN_LOCATOR_KINDS: tuple[str, ...] = ("css", "xpath")

# 契约支持但本项目输入侧不产生；出现时按"未知来源"处理
UNEXPECTED_LOCATOR_KINDS: tuple[str, ...] = ("menuItem", "testId", "coord", "frame", "ref")

_REQUIRED_FIELDS: dict[str, tuple[str, ...]] = {
    "role": ("role",),
    "text": ("text",),
    "label": ("label",),
}


def compile_locator(
    locator: Any,
    *,
    testcase_id: str,
    step: int | None = None,
    path: str,
) -> tuple[dict[str, Any] | None, str | None]:
    """编译单个 locator。

    返回 ``(case_locator, review_reason)``：

    - 成功：``(locator, None)``
    - 需要人工定位（``nl``）：``(None, 原因)`` —— 不伪造 selector，交由调用方标记 needs_review
    - 硬失败：抛 :class:`CompileError`，带 testcaseId / 步骤号 / 字段路径
    """
    if not isinstance(locator, dict):
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"locator 必须是对象，实际是 {type(locator).__name__}",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )

    kind = locator.get("kind")
    if not isinstance(kind, str) or not kind:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "locator 缺少 kind",
            testcaseId=testcase_id,
            step=step,
            path=f"{path}.kind",
        )

    if kind in FORBIDDEN_LOCATOR_KINDS:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"禁止使用 {kind} locator：本项目用例必须使用语义 locator（role/text/label），"
            f"写死 {kind} 会让用例随页面结构变化而失效",
            testcaseId=testcase_id,
            step=step,
            path=f"{path}.kind",
        )

    if kind == "nl":
        # 契约排除 nl：静态 case 无法承载，且此处没有 live page 可定位。
        # 明确交还 Harness，而不是猜一个 css。
        return None, (
            "locator 为 nl（自然语言），契约的 CASE_LOCATOR_KINDS 不含 nl，"
            "无法写入静态 case；需由 Harness 在 live page 上定位后回填语义 locator"
        )

    if kind not in CASE_EMITTABLE_LOCATOR_KINDS:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"不支持的 locator kind：{kind}（可用：{', '.join(CASE_EMITTABLE_LOCATOR_KINDS)}）",
            testcaseId=testcase_id,
            step=step,
            path=f"{path}.kind",
        )

    for field_name in _REQUIRED_FIELDS[kind]:
        value = locator.get(field_name)
        if not isinstance(value, str) or not value.strip():
            raise CompileError(
                "CASE_COMPILE_FAILED",
                f"{kind} locator 缺少必填字段 {field_name}",
                testcaseId=testcase_id,
                step=step,
                path=f"{path}.{field_name}",
            )

    compiled: dict[str, Any] = {"kind": kind}
    if kind == "role":
        compiled["role"] = locator["role"]
        name = locator.get("name")
        if isinstance(name, str) and name.strip():
            compiled["name"] = name
    elif kind == "text":
        compiled["text"] = locator["text"]
        if isinstance(locator.get("exact"), bool):
            compiled["exact"] = locator["exact"]
    else:  # label
        compiled["label"] = locator["label"]

    return compiled, None


__all__ = [
    "CASE_EMITTABLE_LOCATOR_KINDS",
    "FORBIDDEN_LOCATOR_KINDS",
    "UNEXPECTED_LOCATOR_KINDS",
    "compile_locator",
]
