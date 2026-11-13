# Test Agent Workflow Unified 项目结构说明

本文档是项目结构总览，描述**仓库里实际存在**的目录与文件。
新成员、用户或 Agent 应先读本文档，再读 `README.md`、`agent/AI_GUIDE.md` 和对应工具的 `SKILL.md`。

## 一、顶层结构

```text
D:\test-agent-workflow-unified\
│
├── app/                     # 项目运行代码，不存放业务产物
├── agent/                   # Agent 使用说明和行为规则
├── schemas/                 # 统一资产结构定义
├── requirements/            # 所有需求业务产物的唯一根目录
├── tests/                   # 项目自动化测试代码
├── docs/                    # CLI 参考、排障、迁移与设计文档
├── workflow/                # 兼容入口：python -m workflow
├── config.example.yaml      # 配置模板，不含密钥
├── config.yaml              # 本机配置，不提交到 Git
├── pyproject.toml           # Python 项目、依赖和 pytest 配置
├── package.json             # Node.js 依赖、构建与测试脚本
├── package-lock.json        # Node.js 依赖锁定文件
├── install.ps1              # Windows 一键安装脚本
├── install.sh               # Linux/macOS 一键安装脚本
├── validate.py              # schema 校验 + 五道交付质量门禁的统一入口
├── README.md                # 普通用户使用说明
└── PROJECT_STRUCTURE.md     # 本文件：项目结构和职责说明
```

## 二、代码目录 `app/`

`app/` 只放项目代码，不放某个具体需求的业务产物。

```text
app/
├── workflow/                     # 统一运行层
│   ├── cli.py                    # 命令行入口：五个工具子命令 + 旧命令转发
│   ├── service.py                # Agent / CLI / 向导共用的唯一服务层
│   ├── wizard.py                 # 无参数时的交互式菜单
│   ├── reporting.py              # 工具级与流程级报告渲染
│   ├── run_store.py              # ToolRun / WorkflowRun 归档
│   ├── requirement_ids.py        # REQ-YYYYMMDD-名称 生成规则
│   ├── compat/                   # 旧版运行层（阶段编排、审核、恢复、报告），
│   │                             # 由 cli.py 按命令名转发；行为与原项目一致
│   ├── errors.py                 # 统一错误对象
│   ├── fingerprints.py           # 输入/输出指纹
│   ├── attribution.py            # 失败归因
│   ├── ui_agent.py               # UI Harness 装配
│   ├── ui_execution.py           # UI 执行编排
│   └── ui_workspace.py           # Harness 工作区
│
├── assets/                       # 统一资产管理
│   ├── models.py                 # Asset 对象模型
│   ├── store.py                  # 需求目录与资产路径解析
│   ├── manifest.py               # manifest 读取与资产索引
│   └── migration.py              # 旧格式资产迁移
│
├── prd_analysis/                 # 工具 1：PRD 需求分析
│   ├── prd_fetch.py              # 语雀 / Axure 抓取编排
│   ├── prd_normalize.py          # HTML → 结构化 Markdown
│   ├── fact_model.py             # Axure 事实/claim 模型
│   ├── vision_extract.py         # 原型图视觉理解
│   ├── semantic_validate.py      # 语义冲突检查
│   ├── generate_assets.py        # 资产生成与交付汇总
│   ├── evidence_pack.py          # 证据包（Agent 的主输入）
│   ├── semantic_assets.py        # 语义资产骨架
│   ├── prd_gate.py               # 交付质量门禁
│   └── vendor/                   # 语雀镜像脚本（Node）
│
├── testcase_generation/          # 工具 2：测试用例生成
│   ├── generator.py              # 按验收条目生成用例骨架
│   └── testcase_gate.py          # 用例质量门禁
│
├── code_review/                  # 工具 3：代码库变更评审
│   ├── analyzer.py               # 分支 diff 证据收集
│   └── impact_gate.py            # 变更影响门禁
│
├── completeness_review/          # 工具 4：用例评审代码完成度
│   ├── analyzer.py               # 用例 → 代码检索证据
│   └── review_gate.py            # 评审门禁
│
└── ui_automation/                # 工具 5：UI 自动化
    ├── compiler/                 # TC → case.v1 确定性编译器（Python）
    ├── automation_gate.py        # 编译/执行结论自洽门禁
    └── packages/                 # 内化 TypeScript UI Harness 工作区
        ├── driver-contract/      # 动作、断言、定位和错误契约
        ├── harness/              # 流程、重试、报告和证据
        ├── web-driver/           # Playwright 浏览器驱动
        ├── mcp-server/           # MCP 协议适配层
        ├── security-policy/      # URL、域名、子请求和脱敏策略
        ├── session-store/        # 浏览器会话存储
        ├── observability/        # Trace 和执行观测
        ├── locator-resolver/     # 语义定位解析
        ├── automation-script/    # 录制脚本与回放
        ├── agent-skill/          # Harness 自带的 Agent 说明
        ├── cli/ benchmarks/ fixtures/ mcp-client/
        └── README.md
```

### `app/workflow/` 的职责

它负责"什么时候执行哪个工具"，不重复实现五个工具的业务逻辑：

- 接收 Agent、CLI 或向导的请求；
- 检查输入和前置阶段；
- 执行或观测对应阶段；
- 管理审核、暂停、恢复和重跑；
- 写入运行记录；
- 生成工具级与流程级报告。

### `app/assets/` 的职责

它负责"产物是什么、如何保存和关联"：

- 统一资产对象；
- 新旧格式兼容与迁移；
- 资产校验；
- 需求目录索引与 `manifest.yaml` 登记；
- 资产 ID 与关联关系。

## 三、Agent 目录 `agent/`

`agent/` 不存放业务产物，只存放给 Agent 阅读的规则。

```text
agent/
├── AI_GUIDE.md                      # Agent 总入口和完整工作流规则
└── skills/
    ├── prd-analysis/
    │   ├── SKILL.md                 # 工具 1 的语义分析规则
    │   ├── examples/REQ-038-黄金样板.md
    │   └── templates/需求分析汇总.template.md  # 工具 1 人读汇总版式模板
    ├── testcase-generation/
    │   ├── SKILL.md                 # 工具 2 的测试设计规则
    │   └── examples/testcase.example.yaml
    ├── code-review/SKILL.md         # 工具 3 的代码评审规则
    ├── completeness-review/SKILL.md # 工具 4 的完成度评审规则
    └── ui-automation/SKILL.md       # 工具 5 的自动化规则
```

Agent 使用方式：

1. 用户把项目提供给 Agent；
2. Agent 阅读 `agent/AI_GUIDE.md`；
3. Agent 根据任务阅读对应的 `SKILL.md`；
4. Agent 调用内部 Workflow Service（或五个 CLI 子命令）；
5. Agent 按审核门禁汇报并等待用户确认。

## 四、统一结构定义 `schemas/`

`schemas/` 定义机器可读文件的结构，不存放具体需求数据。

```text
schemas/
├── requirement.schema.json
├── asset.schema.json              # 需求/页面元素等统一资产
├── testcase.schema.json
├── code-review.schema.json
├── completeness-review.schema.json
├── case.schema.json               # UI 自动化 case.v1
└── coverage.schema.json
```

Schema 只负责结构合法性。结构通过不等于业务语义、视觉事实或真实 UI 执行已经通过。

## 五、业务产物目录 `requirements/`

`requirements/` 是所有需求业务产物的唯一根目录。规则详见 `requirements/README.md`：

- 一个需求一个 `REQ-xxx/` 目录；
- 同一需求的所有输入、分析、用例、评审、自动化和运行记录都放在该目录下；
- 代码目录、Agent 规则和测试代码不放在这里；
- 生成的报告也必须能在该目录内找到或通过相对路径引用。

```text
requirements/
└── REQ-20261110-order_lock/
    ├── source/                    # 原始输入（prd/、prototype/、references/）
    ├── requirement/               # 工具 1：需求与页面元素资产 + 汇总
    │   └── .draft/                # 证据包与骨架（不交付）
    ├── testcase/                  # 工具 2：用例资产 + 设计汇总
    ├── review/                    # 工具 3、4：评审资产与汇总
    ├── automation/                # 工具 5：case、编译报告、执行产物
    ├── coverage/                  # 工具 5：覆盖矩阵
    ├── runs/tools/                # 工具级运行记录
    ├── runs/workflows/            # 流程级运行记录
    └── manifest.yaml              # 资产索引、阶段状态与关联关系
```

### 资产命名规则

`REQ-xxx` 只表示需求工作区编号。新格式资产用 `asset-<type>-<短码>`，资产类型由目录与 `type` 字段共同表达：

```yaml
id: asset-026-001
type: testcase
requirementId: REQ-026
title: 订单详情页正常展示
```

历史的 `TC-`、`IMP-`、`REV-`、`COV-` 资产与 `testcases/`、`impact/` 目录仍可读取、校验和迁移：

```powershell
python -m workflow migrate requirements/<REQ>
```

## 六、测试目录 `tests/`

`tests/` 只存放项目测试代码，不存放实际需求产物。

```text
tests/
├── unit/                # 单个函数或模块测试
├── integration/         # 多模块集成、门禁与安装契约
├── compatibility/       # 新旧资产格式兼容测试
├── workflow/            # 编排层回归（阶段、审核、恢复、报告、错误码、文档契约）
├── ui/                  # TC → case.v1 编译器回归
├── migration/           # 迁移来源与清单校验
└── verification/        # 不依赖外部源码路径等全局约束
```

UI 相关测试区分四种证据层级：不启动浏览器的契约测试、fixture Harness 测试、
真实浏览器执行测试、真实站点执行测试。后两者默认跳过，需显式环境变量。

## 七、配置和安装文件

```text
config.example.yaml      # 可提交的配置模板（requirementsRoot / prdFetch / uiAutomation /
                         # uiAutoAgent / vision / qualityGate）
config.yaml              # 本机配置，含路径和运行参数，不提交
pyproject.toml           # Python 版本、依赖、pytest 配置
package.json             # Node.js 依赖、构建和测试脚本
package-lock.json        # Node.js 精确依赖版本
install.ps1              # Windows 安装 Python/Node/pnpm 依赖、构建 Harness、装 Playwright
install.sh               # Linux/macOS 安装脚本
```

配置中可以出现运行时依赖，例如浏览器路径、模型 API 地址和测试站点地址，
但不应再要求用户配置外部项目源码目录；外部 `ui-auto-agent` 只在
`uiAutoAgent` 段显式声明，且模板里不写死绝对路径。

## 八、三种使用入口

```text
Agent 入口：agent/AI_GUIDE.md
CLI 入口：  python -m workflow <command>
向导入口：  python -m workflow
        ↓
统一 Workflow Service（app/workflow/service.py）
        ↓
五个工具模块（app/prd_analysis、testcase_generation、code_review、
              completeness_review、ui_automation）
        ↓
requirements/REQ-xxx/
```

三种入口共用服务层、资产模型、校验、运行记录和报告生成逻辑，
避免 Agent、CLI 和向导各自维护一套行为。

## 九、目录职责速查

| 目录 | 作用 | 是否存放业务产物 |
|---|---|---|
| `app/` | 项目运行代码 | 否 |
| `agent/` | Agent 使用规则 | 否 |
| `schemas/` | 资产格式定义 | 否 |
| `requirements/` | 需求输入、资产、报告、运行记录 | 是 |
| `tests/` | 自动化测试代码 | 否 |
| `docs/` | CLI 参考、排障、迁移与设计文档 | 否 |
| `config.yaml` | 本机运行配置 | 否 |

`app/ui_automation/packages/` 是本项目内部源码，不是外部项目路径。
安装时由 `install.ps1` 或 `install.sh` 在该目录内安装 pnpm 依赖并构建。
