# Test Agent Workflow Unified

统一收纳五个可以独立调用的测试工具：

1. PRD 分析
2. 测试用例生成
3. 代码库评审
4. 用例评审代码完成度
5. UI 自动化

工具可以单独调用，也可以在后续组合成部分流程或完整流程。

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
阅读 agent/AI_GUIDE.md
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

三种入口共用 `app/workflow/service.py`，不会分别实现业务逻辑。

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
manifest.yaml      # 需求索引
```

单独调用工具先生成工具级报告；后续组合流程时创建新的 WorkflowRun，
复用已有 ToolRun，不改写历史工具报告。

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

## 证据边界

报告会区分静态分析、离线编译、本地 fixture 浏览器执行、本地浏览器执行和真实站点执行。
本地测试或 fixture 通过不会被描述为真实业务站点已验证。
