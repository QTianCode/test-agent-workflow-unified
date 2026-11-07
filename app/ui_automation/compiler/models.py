"""编译模型与词表。

词表直接镜像外部契约，不去"发明"更顺手的名字——名字一旦分叉，dry-run 才会失败，
而那时错误已经离现场很远了。

## TC 词表 vs case 词表的映射（含计划要求的动作）

计划要求支持 ``click/fill/select/clear/wait/upload/reload/back``，但 case.v1 的动作只有
15 个（`ACTION_KINDS`），其中并没有 ``fill``/``clear``/``back``/``reload``。映射如下，
全部为确定性等价改写，不丢失语义：

| TC / 计划用词 | case.v1 动作 | 说明 |
|---|---|---|
| `navigate` | `navigate` | 直通 |
| `click` | `click` | 直通 |
| `type` / `fill` / `input` | `type` | 同义，`fill`/`input` 是别名 |
| `select` | `select` | `values` 从 `option.value` 取 |
| `toggle` | `toggle` | `checked` 默认 true |
| `wait` | `wait` | 目标 locator → `condition: {type: locator-visible}` |
| `clear` | `type` + `clearFirst: true` | 清空 = 输入空串并先清空 |
| `upload` | `upload` | `filePath` 从 value 取 |
| `reload` | `navigation_history` + `direction: reload` | |
| `back` | `navigation_history` + `direction: back` | |
| `forward` | `navigation_history` + `direction: forward` | 顺带支持 |

## 断言映射

计划要求 ``visible/hidden/text/value/url/count/enabled/disabled``，但 case.v1 只有
``visible/enabled/text/exists/value/url`` 六个。映射：

| 计划用词 | case.v1 断言 | 说明 |
|---|---|---|
| `visible` | `visible` + `expected: true` | |
| `hidden` | `visible` + `expected: false` | 语义等价 |
| `enabled` | `enabled` + `expected: true` | |
| `disabled` | `enabled` + `expected: false` | 语义等价 |
| `exists` | `exists` + `expected: true` | |
| `text` | `text` + `expected: <值>` | **必须有期望值** |
| `value` | `value` + `expected: <值>` | **必须有期望值** |
| `url` | `url` + `expected: <值>` | **无 locator**；必须有期望值 |
| `count` | — | 契约无对应能力 → `needs_review`，不伪造 |
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .errors import CompileIssue

# ── 外部契约镜像 ──────────────────────────────────────────────────────────────

# packages/driver-contract/src/actions.ts → ACTION_KINDS
ACTION_KINDS: tuple[str, ...] = (
    "navigate",
    "click",
    "toggle",
    "type",
    "select",
    "scroll",
    "scroll_until_visible",
    "hover",
    "press_key",
    "wait",
    "upload",
    "download",
    "drag",
    "key_sequence",
    "navigation_history",
)

# 输入侧别名 → 规范动作（只做同义改写，不改变语义）
ACTION_ALIASES: dict[str, str] = {
    "fill": "type",
    "input": "type",
    "press": "press_key",
    "reload": "navigation_history",
    "back": "navigation_history",
    "forward": "navigation_history",
    "clear": "type",
}

# 需要 target（locator）才能执行的动作
TARGET_REQUIRED_ACTIONS: frozenset[str] = frozenset(
    {
        "click",
        "toggle",
        "type",
        "select",
        "scroll_until_visible",
        "hover",
        "upload",
        "download",
        "drag",
    }
)

# 不需要 target 的动作（各自有专用字段）
TARGETLESS_ACTIONS: frozenset[str] = frozenset(
    {"navigate", "wait", "press_key", "key_sequence", "navigation_history", "scroll"}
)

# packages/driver-contract/src/assertions.ts → AssertionKind
ASSERTION_KINDS: tuple[str, ...] = ("visible", "enabled", "text", "exists", "value", "url")

# 输入侧别名 → (规范断言 kind, 固定期望值)
ASSERTION_ALIASES: dict[str, tuple[str, bool | None]] = {
    "hidden": ("visible", False),
    "disabled": ("enabled", False),
}

# 必须有期望值才能构成有意义断言的 kind（值来自 TC 的 expected 项，绝不从 expectedResult 猜）
VALUE_REQUIRING_ASSERTIONS: frozenset[str] = frozenset({"text", "value", "url"})

# 契约中不存在、无法确定性映射的断言 kind
UNSUPPORTED_ASSERTION_KINDS: frozenset[str] = frozenset({"count", "hidden_unsupported"})

# packages/harness/src/dry-run.ts → 每类步骤的 records 建议（records 需非空，名称自由）
RECORDS_BY_ACTION: dict[str, list[str]] = {
    "navigate": ["target_url", "final_url", "navigation_status"],
    "click": ["submit_status"],
    "type": ["input_status"],
    "select": ["select_status"],
    "toggle": ["toggle_status"],
    "wait": ["wait_status"],
    "upload": ["upload_status"],
    "hover": ["hover_status"],
    "scroll": ["scroll_status"],
    "scroll_until_visible": ["scroll_status"],
    "press_key": ["key_status"],
    "key_sequence": ["key_status"],
    "navigation_history": ["final_url"],
    "download": ["download_status"],
    "drag": ["drag_status"],
}
DEFAULT_RECORDS = ["step_status"]

# 步骤标题与注释用的中文动作名。case 是给人读的交付物，
# 标题写成 "navigate"/"click" 等于把机器词表直接甩给用户。
ACTION_LABELS: dict[str, str] = {
    "navigate": "打开页面",
    "click": "点击",
    "toggle": "切换开关",
    "type": "输入",
    "select": "选择",
    "scroll": "滚动",
    "scroll_until_visible": "滚动到可见",
    "hover": "悬停",
    "press_key": "按键",
    "key_sequence": "按键序列",
    "wait": "等待",
    "upload": "上传文件",
    "download": "下载",
    "drag": "拖拽",
    "navigation_history": "浏览器导航",
}

# 计划的 8 个动作 → case 动作，用于文档与回归断言（不参与运行时逻辑）
PLANNED_ACTION_MAP: dict[str, str] = {
    "click": "click",
    "fill": "type",
    "select": "select",
    "clear": "type",
    "wait": "wait",
    "upload": "upload",
    "reload": "navigation_history",
    "back": "navigation_history",
}


@dataclass
class CompileResult:
    """单条用例的编译结果。"""

    testcaseId: str
    caseName: str
    status: str  # ok | needs_review
    case: dict[str, Any] | None
    issues: list[CompileIssue] = field(default_factory=list)
    reqId: str | None = None
    sourcePath: str | None = None
    compilerVersion: str = ""

    @property
    def ok(self) -> bool:
        return self.status == "ok"

    @property
    def warnings(self) -> list[CompileIssue]:
        return [issue for issue in self.issues if issue.severity == "warning"]

    @property
    def errors(self) -> list[CompileIssue]:
        return [issue for issue in self.issues if issue.severity == "error"]

    def to_dict(self) -> dict[str, Any]:
        return {
            "testcaseId": self.testcaseId,
            "caseName": self.caseName,
            "reqId": self.reqId,
            "status": self.status,
            "sourcePath": self.sourcePath,
            "compilerVersion": self.compilerVersion,
            "issues": [issue.to_dict() for issue in self.issues],
            "case": self.case,
        }


__all__ = [
    "ACTION_ALIASES",
    "ACTION_KINDS",
    "ACTION_LABELS",
    "ASSERTION_ALIASES",
    "ASSERTION_KINDS",
    "CompileResult",
    "DEFAULT_RECORDS",
    "PLANNED_ACTION_MAP",
    "RECORDS_BY_ACTION",
    "TARGETLESS_ACTIONS",
    "TARGET_REQUIRED_ACTIONS",
    "UNSUPPORTED_ASSERTION_KINDS",
    "VALUE_REQUIRING_ASSERTIONS",
]
