# Unified Test Agent Workflow Design

## 目标

在 `D:\test-agent-workflow-unified` 建立一个独立、可交付的单仓库项目，内置完整的五个测试工具和统一运行层。

目标是简化安装、调用和维护流程，同时不削减现有项目能力。

## 非目标

- 不修改或删除现有 `D:\auto-test-agent-workflow`。
- 不要求第一阶段实现完全离线运行。
- 不取消浏览器、Playwright、Node.js 或视觉模型等运行时依赖。
- 不通过模拟结果冒充真实 UI 执行。

## 核心原则

1. 五个工具的代码、协议适配和运行编排全部进入新仓库。
2. Agent、CLI、交互式向导共用同一个 Workflow Service。
3. UI 自动化默认直接调用内部 Harness，不依赖 `D:/ui-auto-agent`。
4. MCP 保留为可选兼容层，不作为项目内部默认调用路径。
5. 现有业务能力、审核门禁、失败归因、脱敏、报告和离线模式全部保留。
6. `requirements/` 是业务产物唯一根目录。
7. `REQ-xxx` 只表示需求工作区；新资产通过目录和 `type` 字段区分类型。
8. 旧的 `TC-`、`IMP-`、`REV-`、`COV-` 资产可以读取并可显式迁移。

## 总体架构

```text
Agent / CLI / Wizard
          |
          v
    Workflow Service
          |
          v
  Tool Services 1..5
          |
          v
Internal implementations
          |
          +-- UI Harness -> Driver -> Playwright -> Browser
```

## 五个工具

### 工具 1：PRD 分析

保留 PRD 解析、Axure 事实抽取、图片理解、证据校验、冲突检查、需求资产生成和质量门禁。

### 工具 2：测试用例生成

保留需求到测试场景和测试用例的生成，覆盖正常、异常、边界和降级场景，并保留人工审核门禁。

### 工具 3：代码库评审

将原外部 `branch-diff-impact-review` 的核心流程收回项目内部，保留分支差异、调用链、风险和测试建议能力。

### 工具 4：代码完成度评审

保留用例到代码路径映射、符号检索、逻辑核对、缺陷发现和评审报告生成。

### 工具 5：UI 自动化

将用例编译器、Harness、Driver、定位、浏览器生命周期、断言、重试和证据归档收回项目内部。

## 业务产物

每个需求使用一个目录：

```text
requirements/REQ-026/
├── source/
├── requirement/
├── testcase/
├── review/
├── automation/
├── coverage/
├── runs/
└── manifest.yaml
```

新资产示例：

```yaml
id: asset-026-001
type: testcase
requirementId: REQ-026
title: 订单详情页正常展示
```

旧资产保留 `legacyId`，以便迁移和审计：

```yaml
id: asset-026-001
legacyId: TC-02601
type: testcase
requirementId: REQ-026
```

## 三种入口

### Agent 入口

保留根级 `agent/AI_GUIDE.md` 和五个工具的 `SKILL.md`。Agent 仍然可以通过自然语言引导用户，执行工具、暂停审核、汇报结果和继续流程。

### CLI 入口

保留现有命令兼容性，并提供更直观的命令别名：

```text
python -m workflow run <REQ_DIR>
python -m workflow compile <REQ_DIR>
python -m workflow report <REQ_DIR>
python -m workflow analyze-prd
python -m workflow generate-testcases
python -m workflow review-code
python -m workflow automate-ui
```

### 交互式向导

```text
python -m workflow
```

向导只负责收集参数和展示进度，业务逻辑全部调用 Workflow Service。

## 工具调用和流程报告

五个工具既可以独立调用，也可以在后续被组合成部分流程或完整流程。
系统不根据工具未来是否会继续调用来猜测报告类型。

### 工具级报告

每次工具调用都先生成不可变的工具级报告，记录：

- 本次调用的输入；
- 工具名称和版本；
- 实际生成的产物；
- 校验结果；
- 执行状态；
- 未执行的内容；
- 证据和失败原因；
- `toolRunId`。

单独调用工具 2 时，默认只生成工具级报告：

```text
requirements/REQ-026/
├── testcase/
│   ├── order-detail.yaml
│   └── testcase-report.md
└── runs/
    └── tools/
        └── testcase-generation/
            └── TOOLRUN-20261107-001/
                ├── input.yaml
                ├── run.yaml
                └── REPORT.md
```

工具级报告不因为后续流程建立而被改写。

### 流程级报告

只有用户明确组合多个工具、使用向导创建流程、或调用流程命令时，才创建流程级运行：

```text
requirements/REQ-026/
└── runs/
    └── workflows/
        └── WORKFLOWRUN-20261107-002/
            ├── run.yaml
            └── REPORT.md
```

流程级报告负责描述工具之间的组合关系、顺序、复用和整体状态。

### 后续追加流程

如果用户先独立调用工具 2，之后才决定继续工具 4 和工具 5，系统创建新的流程运行：

```yaml
workflowRunId: WORKFLOWRUN-20261107-002
selectedTools:
  - testcase_generation
  - completeness_review
  - ui_automation

stages:
  testcase_generation:
    status: reused
    sourceToolRunId: TOOLRUN-20261107-001
  completeness_review:
    status: awaiting_review
  ui_automation:
    status: not_run
```

流程报告必须说明：

```text
工具 2 的产物来自此前一次独立调用，本次复用，未重新生成。
```

工具运行状态和流程阶段状态必须区分：

| 状态 | 含义 |
|---|---|
| `not_run` | 用户没有选择或尚未执行 |
| `reused` | 复用既有工具产物，没有重新执行 |
| `blocked` | 用户选择了，但输入或环境不足 |
| `skipped` | 按离线或策略明确跳过 |
| `passed` | 实际执行并通过 |
| `failed` | 实际执行失败 |
| `awaiting_review` | 已生成产物，等待人工审核 |

### 总交付报告

`DELIVERY.md` 不是每次工具调用都自动生成。
以下情况可以生成总交付报告：

1. 用户明确要求查看当前需求的总交付情况；
2. 用户明确要求继续后续流程；
3. 交互式向导创建了流程；
4. 用户使用流程级 CLI 命令。

总交付报告只汇总已有工具运行和流程运行，不伪造未调用阶段的结果。

## 兼容性策略

- 旧项目保持不动。
- 新项目先建立迁移前后回归基线。
- 旧资产支持读取。
- 新格式通过显式迁移命令生成。
- 旧 CLI 命令保持兼容。
- 旧报告中的关键状态、错误码和覆盖信息不丢失。
- 新项目未完成真实 UI 执行验证时，不标记为真实执行通过。

## 运行时依赖

项目源码不再依赖外部 `ui-auto-agent` 或外部代码评审 Skill 路径。

仍可能需要安装或配置：

- Python；
- Node.js；
- Playwright 浏览器；
- 被测站点和账号；
- 视觉模型 API；
- Git。

这些属于运行环境依赖，不属于外部源码模块依赖。

## 迁移顺序

1. 建立新项目骨架和统一安装入口。
2. 迁移资产模型、Schema、校验、脱敏和报告。
3. 迁移 Workflow Service、CLI、向导和 Agent 文档。
4. 迁移工具 1、2、4 的本地实现和 Skill。
5. 将工具 3 的外部代码评审能力内置。
6. 将工具 5 的 Compiler、Harness、Driver 和浏览器层内置。
7. 增加旧资产迁移和兼容测试。
8. 运行离线、单元、集成和真实 UI 分层验证。
9. 对比新旧项目产物和报告，确认功能没有减少。

## 验收标准

- 新项目不读取 `D:/ui-auto-agent`。
- 新项目不读取外部 `branch-diff-impact-review` Skill。
- Agent、CLI、向导对同一输入调用相同服务层。
- 旧资产可以读取。
- 新资产不再要求 `TC-`、`IMP-`、`REV-`、`COV-` 前缀。
- 现有审核门禁、失败归因、报告、脱敏和覆盖能力可用。
- 无外部 UI Harness 时，项目明确报告能力不可用，不伪造通过。
- 现有项目目录、文件和未提交修改不受影响。
