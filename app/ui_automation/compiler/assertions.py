"""断言（successAssertions）编译。

两条不可协商的规则：

1. **只消费 ``expected``，绝不读 ``expectedResult``**。``expectedResult`` 是自然语言，
   把它解析成机器断言就变成"模型猜期望值"，失败原因会被伪装成"断言不通过"。
   它只进入人读报告。
2. **期望值必须显式给出**。``text``/``value``/``url`` 这三类断言需要比较值；
   TC schema 目前无法承载该值，因此缺失时**丢弃该断言并记警告**，
   同时把 case 标成 ``needs-review``——绝不写 ``"undefined"`` 这种假值。

为什么断言可以"丢弃 + 警告"，而步骤不行：丢一条断言只是**验证变弱**，
不会让执行结果看起来更好；少一个步骤则会改变**执行语义**，必须硬失败。
"""

from __future__ import annotations

from typing import Any

from .errors import CompileError, CompileIssue
from .locators import compile_locator
from .models import (
    ASSERTION_ALIASES,
    ASSERTION_KINDS,
    UNSUPPORTED_ASSERTION_KINDS,
    VALUE_REQUIRING_ASSERTIONS,
)

# 静态期望值（布尔）的 kind：缺省为 True，可由显式 expected 覆盖
BOOLEAN_ASSERTIONS: frozenset[str] = frozenset({"visible", "enabled", "exists"})


def compile_assertions(
    expected_items: Any,
    *,
    testcase_id: str,
    base_path: str = "expected",
) -> tuple[list[dict[str, Any]], list[CompileIssue]]:
    """把 TC 的 ``expected[]`` 编译为 case 的 ``successAssertions[]``。

    返回 ``(assertions, issues)``；``issues`` 全是 warning，表示"该断言被降级或丢弃"。
    """
    assertions: list[dict[str, Any]] = []
    issues: list[CompileIssue] = []

    if expected_items is None:
        return assertions, issues
    if not isinstance(expected_items, list):
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "expected 必须是数组",
            testcaseId=testcase_id,
            path=base_path,
        )

    for index, item in enumerate(expected_items):
        path = f"{base_path}[{index}]"
        if not isinstance(item, dict):
            issues.append(
                CompileIssue(
                    "ASSERTION_DROPPED",
                    f"断言不是对象（{item!r}），已丢弃",
                    severity="warning",
                    testcaseId=testcase_id,
                    path=path,
                )
            )
            continue

        raw_kind = item.get("kind")
        if not isinstance(raw_kind, str) or not raw_kind.strip():
            raise CompileError(
                "CASE_COMPILE_FAILED",
                "断言缺少 kind",
                testcaseId=testcase_id,
                path=f"{path}.kind",
            )

        kind = raw_kind.strip()
        if kind in UNSUPPORTED_ASSERTION_KINDS:
            issues.append(
                CompileIssue(
                    "ASSERTION_UNSUPPORTED",
                    f"契约没有 {kind} 断言能力（可用：{', '.join(ASSERTION_KINDS)}）；"
                    "已丢弃该断言，请改写为可表达的断言（例如 text/value/enabled）",
                    severity="warning",
                    testcaseId=testcase_id,
                    path=path,
                )
            )
            continue

        fixed_expected: bool | None = None
        canonical = kind
        if kind in ASSERTION_ALIASES:
            canonical, fixed_expected = ASSERTION_ALIASES[kind]

        if canonical not in ASSERTION_KINDS:
            raise CompileError(
                "CASE_COMPILE_FAILED",
                f"未知断言 kind：{kind}（可用：{', '.join(ASSERTION_KINDS)}）",
                testcaseId=testcase_id,
                path=f"{path}.kind",
            )

        raw_expected = item.get("expected", item.get("value"))
        raw_locator = item.get("locator", item.get("target"))

        if canonical == "url":
            value = _as_non_empty_string(raw_expected)
            if value is None:
                issues.append(
                    CompileIssue(
                        "ASSERTION_NEEDS_EXPECTED",
                        "url 断言缺少期望值 expected；已丢弃（不会用 expectedResult 猜）",
                        severity="warning",
                        testcaseId=testcase_id,
                        path=f"{path}.expected",
                    )
                )
                continue
            assertions.append({"kind": "url", "expected": value})
            continue

        if canonical in BOOLEAN_ASSERTIONS:
            if fixed_expected is not None:
                expected: Any = fixed_expected
            elif isinstance(raw_expected, bool):
                expected = raw_expected
            else:
                expected = True
        else:
            expected = None  # text / value 需要显式期望值，下面统一处理

        # text 断言允许没有 locator：Harness 会把它理解为"存在文本为 expected 的可见元素"
        if raw_locator is None:
            if canonical == "text":
                value = _as_non_empty_string(raw_expected)
                if value is None:
                    issues.append(
                        CompileIssue(
                            "ASSERTION_NEEDS_EXPECTED",
                            "text 断言缺少期望值 expected 且未给出 locator；已丢弃",
                            severity="warning",
                            testcaseId=testcase_id,
                            path=path,
                        )
                    )
                    continue
                assertions.append({"kind": "text", "expected": value})
                continue
            raise CompileError(
                "CASE_COMPILE_FAILED",
                f"{canonical} 断言缺少 locator",
                testcaseId=testcase_id,
                path=f"{path}.locator",
            )

        locator, review = compile_locator(
            raw_locator, testcase_id=testcase_id, path=f"{path}.locator"
        )
        if review is not None:
            issues.append(
                CompileIssue(
                    "ASSERTION_DROPPED",
                    f"{review}；已丢弃该断言",
                    severity="warning",
                    testcaseId=testcase_id,
                    path=f"{path}.locator",
                )
            )
            continue

        if canonical in VALUE_REQUIRING_ASSERTIONS:
            value = _as_non_empty_string(raw_expected)
            if value is None:
                issues.append(
                    CompileIssue(
                        "ASSERTION_NEEDS_EXPECTED",
                        f"{canonical} 断言缺少期望值 expected（TC schema 目前无法承载，"
                        "不会用 expectedResult 猜）；已丢弃该断言",
                        severity="warning",
                        testcaseId=testcase_id,
                        path=f"{path}.expected",
                    )
                )
                continue
            assertions.append({"kind": canonical, "target": locator, "expected": value})
            continue

        assertions.append({"kind": canonical, "target": locator, "expected": expected})

    return assertions, issues


def _as_non_empty_string(value: Any) -> str | None:
    if isinstance(value, str) and value.strip():
        return value
    return None


__all__ = ["BOOLEAN_ASSERTIONS", "compile_assertions"]
