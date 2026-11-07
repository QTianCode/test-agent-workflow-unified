"""编译错误：必须自带 ``testcaseId`` + 步骤号 + 字段路径。

只报"编译失败"而不指出是哪条用例第几步的哪个字段，等于把排障成本转嫁给用户。
凡是能定位的信息一律带上。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class CompileIssue:
    """一条可定位的问题。``severity`` 为 ``error`` 时阻断编译，``warning`` 时降级为 needs_review。"""

    code: str
    message: str
    severity: str = "error"  # error | warning
    testcaseId: str | None = None
    step: int | None = None
    path: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "message": self.message,
            "severity": self.severity,
            "testcaseId": self.testcaseId,
            "step": self.step,
            "path": self.path,
        }

    def formatted(self) -> str:
        parts = [f"[{self.code}]"]
        if self.testcaseId:
            parts.append(f"{self.testcaseId}")
        if self.step is not None:
            parts.append(f"步骤 {self.step}")
        if self.path:
            parts.append(f"@{self.path}")
        parts.append(self.message)
        return " ".join(parts)


@dataclass
class CompileError(Exception):
    """硬失败：该用例无法生成可用 case。"""

    code: str
    message: str
    testcaseId: str | None = None
    step: int | None = None
    path: str | None = None
    details: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        Exception.__init__(self, self.formatted())

    def formatted(self) -> str:
        parts = [f"[{self.code}]"]
        if self.testcaseId:
            parts.append(self.testcaseId)
        if self.step is not None:
            parts.append(f"步骤 {self.step}")
        if self.path:
            parts.append(f"@{self.path}")
        parts.append(self.message)
        return " ".join(parts)

    def to_issue(self) -> CompileIssue:
        return CompileIssue(
            code=self.code,
            message=self.message,
            severity="error",
            testcaseId=self.testcaseId,
            step=self.step,
            path=self.path,
        )


__all__ = ["CompileError", "CompileIssue"]
