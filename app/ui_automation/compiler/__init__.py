"""case.v1 编译器：把测试用例（``TC-``）确定性编译为 ``ui-auto-agent`` 的 ``case.v1``。

编译器是**纯确定性代码**：不联网、不调 MCP、不启动浏览器、不依赖大模型判断。
`nl` 这类"需要 AI 在 live page 上定位"的目标不会被伪造，而是显式标记 `needs_review`。

## 契约来源（2026-09-11 已逐份核对外部仓库源码）

| 事实 | 来源 |
|---|---|
| 动作 15 种 | `packages/driver-contract/src/actions.ts` → `ACTION_KINDS` |
| 断言 6 种 | `packages/driver-contract/src/assertions.ts` → `AssertionKind` |
| 静态 case 可用 locator | `packages/driver-contract/src/locator.ts` → `CASE_LOCATOR_KINDS` |
| case.v1 结构 | `packages/harness/src/case-schema.ts` → `CaseDefinitionSchema` |
| 静态校验规则 | `packages/harness/src/dry-run.ts` |
| `target` → `locator` 归一化 | `packages/web-driver/src/harness-adapter.ts` |

核对结论：本地 `schema/case-v1.schema.json` 与上述外部契约一致（同为 `case.v1`），
因此它不是"退而求其次的临时边界"，而是可直接被 Harness 消费的输出契约。
"""

from pathlib import Path

# 编译器版本：进入 case.metadata 不落盘（case.v1 无 metadata 字段），
# 但会写入编译报告，保证"同一输入 + 同一版本 → 同一输出"可审计。
COMPILER_VERSION = "case-compiler/1"
CASE_SCHEMA_VERSION = "case.v1"

SCHEMA_DIR = Path(__file__).resolve().parents[3] / "schemas"
CASE_SCHEMA_PATH = SCHEMA_DIR / "case.schema.json"

__all__ = ["CASE_SCHEMA_PATH", "CASE_SCHEMA_VERSION", "COMPILER_VERSION"]
