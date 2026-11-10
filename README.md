# Test Agent Workflow Unified

统一收纳五个可以独立调用的测试工具：

1. PRD 分析
2. 测试用例生成
3. 代码库评审
4. 用例评审代码完成度
5. UI 自动化

工具可以单独调用，也可以在后续组合成部分流程或完整流程。
五个工具的产物流水线、质量门禁和 UI Harness 都在本仓库内，不依赖外部源码路径。

## 安装

Windows：

```powershell
.\install.ps1
```

Linux/macOS：

```bash
./install.sh
```

安装脚本会安装 Python、Node.js、pnpm 项目依赖，构建内部 UI Harness，并安装 Playwright Chromium。

## 三种入口

Agent 使用：

```text
阅读 agent/AI_GUIDE.md，再按任务读 agent/skills/<tool>/SKILL.md
```

CLI 使用：

```powershell
python -m workflow analyze-prd --help
python -m workflow generate-testcases --help
python -m workflow review-code --help
python -m workflow review-completeness --help
python -m workflow automate-ui --help
```

交互式向导：

```powershell
python -m workflow
```

三个入口共用 `app/workflow/service.py`，不会分别实现业务逻辑。

## 兼容命令

旧项目 `auto-test-agent-workflow` 的命令在新项目里全部保留，语义一致：

```text
doctor  init  demo  status  validate  compile  report
run  resume  approve  reject  rerun  tool
```

```powershell
python -m workflow doctor
python -m workflow status requirements/<REQ>
python -m workflow run requirements/<REQ> --offline
python -m workflow tool run --help
python -m workflow --json status requirements/<REQ>
```

`--json`、`--ascii`、`--version` 等全局参数在命令前后都可用。
完整参数、退出码和输出契约见 [docs/workflow-cli-reference.md](docs/workflow-cli-reference.md)；
出错时按 [docs/workflow-troubleshooting.md](docs/workflow-troubleshooting.md) 定位。

## 产物位置

所有需求产物位于：

```text
requirements/REQ-xxx/
```

新建需求时只指定名称 suffix，例如 `order_lock`；统一入口会自动生成
`REQ-YYYYMMDD-order_lock`。已有完整 `REQ-*` ID 仅用于引用已有需求目录。

```text
requirement/       # PRD 分析
testcase/          # 测试用例
review/            # 代码评审和完成度评审
automation/        # case、编译报告和执行产物
coverage/          # 覆盖结果
runs/tools/        # 工具级运行和报告
runs/workflows/    # 流程级运行和报告
manifest.yaml      # 需求索引（资产清单，run/report/status 都读它）
```

单独调用工具先生成工具级报告；后续组合流程时创建新的 WorkflowRun，
复用已有 ToolRun，不改写历史工具报告。

旧格式资产（`TC-`、`IMP-`、`REV-`、`COV-`，以及 `testcases/`、`impact/` 目录）
仍可读取、校验和迁移：

```powershell
python -m workflow migrate requirements/<REQ>
python validate.py --req-dir requirements/<REQ>
```

## 配置

```powershell
copy config.example.yaml config.yaml
```

- `prdFetch`：语雀 / Axure 抓取使用的浏览器与 CDP 代理端口；
- `uiAutomation`：默认 `mode: internal`，使用本仓库内化 Harness；
- `uiAutoAgent`：仅当需要复用外部 `ui-auto-agent` 时配置，`mode: internal` 下不读取；
- `vision`：原型图视觉理解，未配置 apiKey 时自动降级为文本驱动；
- `qualityGate`：交付质量门禁阈值。

## UI 自动化

UI 自动化源码位于本项目：

```text
app/ui_automation/packages/
```

默认执行链为：

```text
case compiler
  -> internal MCP adapter
  -> internal Harness
  -> internal Playwright Driver
  -> Chromium
```

项目运行时不需要 `D:\ui-auto-agent` 或用户级外部 Skill 路径。
视觉模型 API、测试站点、账号和浏览器属于运行环境配置，仍需按实际环境提供。

## 工具① 交付门禁

工具① 分两步：代码先产出证据包与 DRAFT 骨架，Agent 再按
`agent/skills/prd-analysis/SKILL.md` 写终稿并填写资产内容。门禁只判"Agent 写的东西合不合格"：

```powershell
python validate.py --req-dir requirements/<REQ>
```

退出码 `0` 表示通过，`1` 表示存在阻断项。本地自查与 CI 使用同一条命令。

阻断项（会让 CI 变红）：draft 残留、验收标准为空、结论未锚定、引用不存在的 claim、
结论是原文碎片或原文搬运。告警项（不阻断）：章节缺失、场景覆盖不足、待确认项过少、
溯源仅到资产级。

存量需求目录按 legacy 处理——同样审查，但只出告警，不阻断交付。

## 测试

```powershell
python -m pytest
```

测试分层：`tests/unit`（单模块）、`tests/integration`（跨模块与门禁）、
`tests/workflow`（编排层回归）、`tests/ui`（TC→case 编译器）、
`tests/compatibility`（新旧资产格式）。真实浏览器与真实站点执行默认跳过，
需显式设置环境变量。

## 证据边界

报告会区分静态分析、离线编译、本地 fixture 浏览器执行、本地浏览器执行和真实站点执行。
本地测试或 fixture 通过不会被描述为真实业务站点已验证。

## 文档索引

- [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md)：目录职责与边界
- [agent/AI_GUIDE.md](agent/AI_GUIDE.md)：Agent 总入口
- [docs/workflow-cli-reference.md](docs/workflow-cli-reference.md)：CLI 与退出码
- [docs/workflow-troubleshooting.md](docs/workflow-troubleshooting.md)：错误码与排障
- [docs/workflow-usage-cost-baseline.md](docs/workflow-usage-cost-baseline.md)：调用成本基线（历史记录）
- [docs/migration/](docs/migration/)：从旧项目迁移的来源与能力矩阵
