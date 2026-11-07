# Test Agent Workflow Unified 项目结构说明

本文档是项目结构总览。新成员、用户或 Agent 应先阅读本文档，再阅读
`README.md`、`agent/AI_GUIDE.md` 和对应工具的 `SKILL.md`。

## 一、顶层结构

```text
D:\test-agent-workflow-unified\
│
├── app/                              # 项目运行代码，不存放业务产物
├── agent/                            # Agent 使用说明和行为规则
├── schemas/                          # 统一资产结构定义
├── requirements/                     # 所有需求业务产物的唯一根目录
├── tests/                            # 项目自动化测试代码
├── config.example.yaml               # 配置模板，不含密钥
├── config.yaml                       # 本机配置，不提交到 Git
├── pyproject.toml                    # Python 项目、依赖和工具配置
├── package.json                      # Node.js 项目、依赖和脚本
├── package-lock.json                 # Node.js 依赖锁定文件
├── requirements.lock.txt             # Python 依赖锁定文件
├── install.ps1                       # Windows 一键安装脚本
├── install.sh                        # Linux/macOS 一键安装脚本
├── README.md                         # 普通用户使用说明
├── PROJECT_STRUCTURE.md              # 本文件：项目结构和职责说明
└── LICENSE                           # 项目许可证
```

## 二、代码目录 `app/`

`app/` 只放项目代码，不放某个具体需求的业务产物。

```text
app/
│
├── workflow/                         # 统一工作流运行层
│   ├── cli/                          # 命令行入口和命令解析
│   ├── wizard/                       # 交互式命令行向导
│   ├── orchestrator/                 # 阶段编排、依赖和审核门禁
│   ├── service/                      # Agent、CLI、向导共用的服务接口
│   ├── run_store/                    # 运行状态、失败、恢复和审计记录
│   └── reports/                      # 交付报告和运行报告生成
│
├── assets/                           # 统一资产管理
│   ├── models/                       # 需求、用例、评审、覆盖等对象模型
│   ├── schemas/                      # 资产结构校验入口
│   ├── migration/                    # 旧格式资产迁移和兼容读取
│   ├── index/                        # manifest 和资产索引
│   └── redaction/                    # URL、账号、Token 等敏感信息脱敏
│
├── prd_analysis/                     # 工具 1：PRD 需求分析
│   ├── parser/                       # HTML、Markdown、文档解析
│   ├── axure/                        # Axure 页面和事实抽取
│   ├── vision/                       # 图片理解和视觉事实校验
│   └── generator/                    # 需求和页面元素产物生成
│
├── testcase_generation/              # 工具 2：测试用例生成
│   ├── scenario/                     # 正常、异常、边界、降级场景拆解
│   ├── generator/                    # 测试用例生成
│   └── validator/                    # 用例完整性和质量检查
│
├── code_review/                      # 工具 3：代码库变更评审
│   ├── git_diff/                     # 分支差异分析
│   ├── call_chain/                   # 调用链和影响范围追踪
│   ├── risk/                         # 业务和技术风险分析
│   └── suggestions/                  # 测试建议生成
│
├── completeness_review/              # 工具 4：用例评审代码完成度
│   ├── testcase_mapper/              # 用例到代码路径映射
│   ├── symbol_search/                # 符号、函数和实现搜索
│   ├── logic_review/                 # 逻辑完整性评审
│   └── finding_generator/            # 问题和评审结论生成
│
└── ui_automation/                    # 工具 5：UI 自动化
    ├── compiler/                     # 测试用例编译为自动化 case
    ├── harness/                      # 流程执行、重试、断言和证据
    ├── driver/                       # 浏览器驱动和元素操作
    ├── browser/                      # Playwright 和浏览器生命周期
    ├── locator/                      # 语义定位和视觉定位
    ├── protocol/                     # 可选 MCP 兼容层
    └── packages/                     # 内部 TypeScript UI Harness 工作区
        ├── driver-contract/          # 动作、断言、定位和错误契约
        ├── harness/                   # 流程、重试、报告和证据
        ├── web-driver/                # Playwright 浏览器驱动
        ├── security-policy/           # URL、域名、子请求和脱敏策略
        ├── session-store/             # 浏览器会话存储
        ├── observability/             # Trace 和执行观测
        ├── locator-resolver/          # 语义定位解析
        └── mcp-server/                # 内部 MCP 兼容适配层
```

### `app/workflow/` 的职责

它负责“什么时候执行哪个工具”，不重复实现五个工具的业务逻辑：

- 接收 Agent、CLI 或向导的请求；
- 检查输入和前置阶段；
- 执行或观测对应阶段；
- 管理审核、暂停、恢复和重跑；
- 写入运行记录；
- 生成最终交付报告。

### `app/assets/` 的职责

它负责“产物是什么、如何保存和关联”：

- 统一资产对象；
- 新旧格式兼容；
- 资产校验；
- 需求目录索引；
- 资产 ID 和关联关系；
- 敏感数据清理。

## 三、Agent 目录 `agent/`

`agent/` 不存放业务产物，只存放给 Agent 阅读的规则。

```text
agent/
├── AI_GUIDE.md                      # Agent 总入口和完整工作流规则
└── skills/
    ├── prd-analysis/
    │   └── SKILL.md                 # 工具 1 的语义分析规则
    ├── testcase-generation/
    │   └── SKILL.md                 # 工具 2 的测试设计规则
    ├── code-review/
    │   └── SKILL.md                 # 工具 3 的代码评审规则
    ├── completeness-review/
    │   └── SKILL.md                 # 工具 4 的完成度评审规则
    └── ui-automation/
        └── SKILL.md                 # 工具 5 的自动化规则
```

Agent 使用方式仍然保留：

1. 用户把项目提供给 Agent；
2. Agent 阅读 `agent/AI_GUIDE.md`；
3. Agent 根据任务阅读对应的 `SKILL.md`；
4. Agent 调用内部 Workflow Service；
5. Agent 按审核门禁汇报并等待用户确认。

## 四、统一结构定义 `schemas/`

`schemas/` 定义机器可读文件的结构，不存放具体需求数据。

```text
schemas/
├── requirement.schema.json            # 需求分析资产
├── testcase.schema.json               # 测试用例资产
├── review.schema.json                 # 代码评审和完成度评审资产
├── case.schema.json                   # UI 自动化 case
└── coverage.schema.json               # 自动化覆盖结果
```

Schema 只负责结构合法性。结构通过不等于业务语义、视觉事实或真实 UI 执行已经通过。

## 五、业务产物目录 `requirements/`

`requirements/` 是所有需求业务产物的唯一根目录。

规则是：

- 一个需求一个 `REQ-xxx/` 目录；
- 同一需求的所有输入、分析、用例、评审、自动化和运行记录都放在该目录下；
- 代码目录、Agent 规则和测试代码不放在这里；
- 生成的报告也必须能在该目录内找到或通过相对路径引用。

```text
requirements/
└── REQ-026/                         # 一个完整需求的工作区
    ├── source/                      # 原始输入
    │   ├── prd/                     # 原始 PRD、HTML、Markdown 等
    │   ├── prototype/               # 原型图、Axure 文件和页面资源
    │   └── references/              # 代码仓库、接口、外部资料引用
    │
    ├── requirement/                 # 工具 1：需求分析产物
    │   ├── order-detail.yaml        # 结构化需求资产
    │   ├── page-elements.yaml       # 页面元素资产
    │   └── summary.md               # 需求分析汇总
    │
    ├── testcase/                    # 工具 2：测试用例产物
    │   ├── order-detail.yaml        # 结构化测试用例资产
    │   └── summary.md               # 测试设计汇总
    │
    ├── review/                      # 工具 3、4：评审产物
    │   ├── code-impact.yaml         # 代码变更影响评审
    │   ├── completeness.yaml        # 用例代码完成度评审
    │   └── summary.md               # 评审汇总
    │
    ├── automation/                  # 工具 5：自动化中间和执行产物
    │   ├── cases/                   # 编译后的自动化 case
    │   ├── compile-report.yaml      # 编译报告
    │   └── execution/               # UI 执行报告、截图和证据
    │
    ├── coverage/                    # 工具 5：最终覆盖产物
    │   ├── coverage.yaml            # 覆盖矩阵
    │   └── summary.md               # 自动化覆盖汇总
    │
    ├── runs/                        # 运行记录
    │   ├── tools/                  # 工具级运行记录
    │   └── workflows/              # 工作流级运行记录
    │
    └── manifest.yaml                # 需求资产索引、阶段状态和关联关系
```

### 资产命名规则

`REQ-xxx` 只表示需求工作区编号。新格式不再要求用户记忆
`TC-`、`IMP-`、`REV-`、`COV-` 等前缀。

资产类型由目录和文件内的 `type` 字段共同表达：

```yaml
id: asset-026-001
type: testcase
requirementId: REQ-026
title: 订单详情页正常展示
```

历史的 `TC-`、`IMP-`、`REV-`、`COV-` 文件仍可以通过兼容读取和迁移工具处理。

## 六、测试目录 `tests/`

`tests/` 只存放项目测试代码，不存放实际需求产物。

```text
tests/
├── unit/                            # 单个函数或模块测试
├── integration/                     # 多模块集成测试
├── compatibility/                   # 新旧资产格式兼容测试
├── workflow/                        # CLI、向导、编排和审核测试
└── ui/                              # Harness、Driver、浏览器流程测试
```

UI 测试应区分：

- 不启动浏览器的契约测试；
- 使用 fixture 的 Harness 测试；
- 真实浏览器执行测试；
- 真实站点执行测试。

## 七、配置和安装文件

```text
config.example.yaml                  # 可提交的配置模板
config.yaml                          # 本机配置，含路径和运行参数，不提交
pyproject.toml                       # Python 版本、依赖、pytest 等配置
package.json                         # Node.js 依赖、构建和测试脚本
package-lock.json                    # Node.js 精确依赖版本
requirements.lock.txt                # Python 精确依赖版本
install.ps1                          # Windows 安装 Python、Node、Playwright 依赖
install.sh                            # Linux/macOS 安装脚本
```

配置中可以出现运行时依赖，例如浏览器路径、模型 API 地址和测试站点地址，
但不应再要求用户配置外部项目源码目录，例如 `D:/ui-auto-agent`。

## 八、三种使用入口

```text
Agent 入口：
    agent/AI_GUIDE.md
        ↓

CLI 入口：
    python -m workflow <command>
        ↓

交互式入口：
    python -m workflow
        ↓

统一 Workflow Service
        ↓

五个内部工具模块
        ↓

requirements/REQ-xxx/
```

三种入口共用相同的服务层、资产模型、校验、运行记录和报告生成逻辑，
避免 Agent、CLI 和向导各自维护一套行为。

## 九、目录职责速查

| 目录 | 作用 | 是否存放业务产物 |
|---|---|---|
| `app/` | 项目运行代码 | 否 |
| `agent/` | Agent 使用规则 | 否 |
| `schemas/` | 资产格式定义 | 否 |
| `requirements/` | 需求输入、资产、报告、运行记录 | 是 |
| `tests/` | 自动化测试代码 | 否 |
| `config.yaml` | 本机运行配置 | 否 |

`app/ui_automation/packages/` 是本项目内部源码，不是外部项目路径。
安装时由 `install.ps1` 或 `install.sh` 在该目录内安装 pnpm 依赖并构建。

最重要的边界是：

```text
app/          放代码
agent/        放 Agent 规则
schemas/      放格式定义
requirements/ 放用户业务产物
tests/        放测试代码
config/       放运行配置
```
