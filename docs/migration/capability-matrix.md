# Unified Workflow Capability Matrix

## 状态含义

| 状态 | 含义 |
|---|---|
| `migrate` | 原实现可以直接迁入并按新目录调整 |
| `reimplement` | 只迁移行为契约，按新架构重新实现 |
| `wrap-internal` | 保留实现，但由新项目内部 Service 统一调用 |
| `compatibility-only` | 只用于读取旧资产或旧命令，不作为新实现主路径 |
| `pending` | 需要进一步确认来源、许可证或运行证据 |

## Tool 1: PRD analysis

| 能力 | 当前来源 | 新目标 | 处理 |
|---|---|---|---|
| HTML/Markdown 归一化 | `1-prd-analysis/prd_normalize.py` | `app/prd_analysis/parser/` | `migrate` |
| 语雀/Axure 获取 | `1-prd-analysis/prd_fetch.py`、`vendor/` | `app/prd_analysis/axure/` | `migrate` |
| Axure 事实模型 | `fact_model.py`、`axure_dump.js` | `app/prd_analysis/axure/` | `migrate` |
| 视觉响应规范化 | `vision_extract.py`、`vision_schema.json` | `app/prd_analysis/vision/` | `migrate` |
| 需求生成和质量门禁 | `generate_assets.py`、`prd_gate.py` | `app/prd_analysis/generator/` | `migrate` |
| Agent 语义规则 | `1-prd-analysis/SKILL.md` | `agent/skills/prd-analysis/` | `migrate` |

## Tool 2: Testcase generation

| 能力 | 当前来源 | 新目标 | 处理 |
|---|---|---|---|
| 测试用例 schema | `2-testcase-gen/schema/` | `schemas/` | `migrate` |
| 用例设计规则 | `2-testcase-gen/SKILL.md` | `agent/skills/testcase-generation/` | `migrate` |
| 示例和兼容输入 | `2-testcase-gen/examples/` | `tests/fixtures/` | `migrate` |
| 语义生成 | Agent + Skill | `app/testcase_generation/service.py` | `wrap-internal` |

## Tool 3: Code review

| 能力 | 当前来源 | 新目标 | 处理 |
|---|---|---|---|
| 分支 diff | 外部 `branch-diff-impact-review` | `app/code_review/git_diff/` | `pending` |
| 调用链追踪 | 外部 Skill 规则 | `app/code_review/call_chain/` | `pending` |
| 风险和测试建议 | 外部 Skill 规则 | `app/code_review/risk/`、`suggestions/` | `pending` |
| IMP 结构化适配 | `3-code-review/SKILL.md`、schema | `app/code_review/` | `migrate` |
| 外部 Skill 读取 | 用户级 Skill 路径 | 无 | `compatibility-only` |

## Tool 4: Completeness review

| 能力 | 当前来源 | 新目标 | 处理 |
|---|---|---|---|
| 完成度评审规则 | `4-code-completeness/SKILL.md` | `agent/skills/completeness-review/` | `migrate` |
| 评审 schema | `4-code-completeness/schema/` | `schemas/` | `migrate` |
| 符号搜索和代码映射 | Agent + Skill | `app/completeness_review/` | `wrap-internal` |
| 补充用例建议 | Skill 规则 | `app/completeness_review/` | `migrate` |

## Tool 5: UI automation

| 能力 | 当前来源 | 新目标 | 处理 |
|---|---|---|---|
| TC → case 编译 | `5-ui-automation/compiler/` | `app/ui_automation/compiler/` | `migrate` |
| case.v1 局部 schema | `5-ui-automation/schema/` | `schemas/case.schema.json` | `migrate` |
| Driver 契约 | `ui-auto-agent/packages/driver-contract/` | `app/ui_automation/driver/contract/` | `pending` |
| Harness 执行 | `ui-auto-agent/packages/harness/` | `app/ui_automation/harness/` | `pending` |
| Playwright Driver | `ui-auto-agent/packages/web-driver/` | `app/ui_automation/driver/` | `pending` |
| 会话和运行存储 | `session-store/`、`observability/` | `app/ui_automation/harness/storage/` | `pending` |
| 安全策略和脱敏 | `security-policy/`、当前 workflow | `app/assets/redaction/`、`app/ui_automation/` | `wrap-internal` |
| MCP 接口 | `ui-auto-agent/packages/mcp-server/` | `app/ui_automation/protocol/` | `wrap-internal` |
| COV 回写和归因 | 当前 `workflow/`、`5-ui-automation/SKILL.md` | `app/ui_automation/`、`app/workflow/` | `migrate` |

## Shared workflow capabilities

| 能力 | 当前来源 | 新目标 | 处理 |
|---|---|---|---|
| CLI | `workflow/cli.py`、`commands.py` | `app/workflow/cli/` | `migrate` |
| 状态编排 | `workflow/orchestrator.py`、`stages.py` | `app/workflow/orchestrator/` | `migrate` |
| ToolRun/WorkflowRun | `workflow/run_store.py`、`manifest_store.py` | `app/workflow/run_store/` | `migrate` |
| 审核门禁 | `workflow/approval.py` | `app/workflow/orchestrator/` | `migrate` |
| 报告 | `workflow/report.py` | `app/workflow/reports/` | `migrate` |
| 失败归因 | `workflow/attribution.py` | `app/workflow/reports/` | `migrate` |
| 指纹和脱敏 | `workflow/fingerprints.py` | `app/assets/redaction/` | `migrate` |
| 离线 Demo | `workflow/demo.py` | `app/workflow/demo/` | `migrate` |
| 旧前缀资产读取 | 当前 schemas 和 manifest | `app/assets/migration/` | `compatibility-only` |

## Acceptance coverage

迁移完成前必须有测试或运行证据覆盖：

- 五个工具各自单独调用；
- 工具 2 独立调用后再被工具 4、5 复用；
- 工具级报告不可变；
- WorkflowRun 只在明确组合时创建；
- `not_run`、`reused`、`blocked`、`skipped`、`passed`、`failed`、`awaiting_review` 状态；
- Agent、CLI、向导共用 Service；
- 离线模式不启动浏览器、不调用 MCP、不伪造 UI 通过；
- 新项目运行时不依赖外部源码路径；
- 旧 `TC-`、`IMP-`、`REV-`、`COV-` 资产可读取。
