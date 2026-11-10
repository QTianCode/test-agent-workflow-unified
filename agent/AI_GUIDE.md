# Unified Test Agent Workflow Agent Guide

本项目包含五个可以独立调用的工具，也可以组合成部分流程或完整流程。

## 使用入口

- **Agent**：阅读本文件和对应工具的 `SKILL.md`，用自然语言引导用户。
- **CLI**：调用统一命令行入口。
- **向导**：运行 `python -m workflow`，交互式选择工具和需求。

三种入口必须调用同一个 Workflow Service，不得各自实现一套业务逻辑。

## 五个工具

1. `prd-analysis`：PRD、原型和事实证据分析。
2. `testcase-generation`：需求到测试用例生成。
3. `code-review`：代码变更影响评审。
4. `completeness-review`：用例和代码完成度评审。
5. `ui-automation`：测试用例编译、浏览器执行和覆盖回写。

每个工具都支持独立调用，不要求按 1、2、3、4、5 顺序执行。
工具有前置输入要求时，必须明确说明缺少什么；不能伪造上游产物。

## 产物

所有业务产物写入 `requirements/REQ-xxx/`。

创建新需求时，用户只提供最后的名称 suffix，例如 `order_lock`；系统自动生成
`REQ-YYYYMMDD-order_lock`，日期使用当前 Asia/Shanghai 日期。用户不得在新建入口
自行指定完整 `REQ-*` 或 `RUN-*` ID。已有完整需求 ID 仅用于继续处理已有目录。

- `requirement/`：需求分析；
- `testcase/`：测试用例；
- `review/`：代码评审和完成度评审；
- `automation/`：自动化 case、编译和执行产物；
- `coverage/`：覆盖结果；
- `runs/tools/`：工具级运行记录；
- `runs/workflows/`：流程级运行记录。

## 报告

每次工具调用先生成不可变的**工具级报告**。
只有用户明确组合工具、使用向导创建流程、调用流程命令或请求总览时，才生成**流程级报告**或 `DELIVERY.md`。

如果用户先独立调用工具 2，之后想继续工具 4、5：

1. 复用工具 2 已生成的产物；
2. 创建新的 WorkflowRun；
3. 在流程报告中记录 `sourceToolRunId`；
4. 不修改原工具 2 报告。

## 审核和证据

产物生成后按工具规则等待人工审核。
必须区分静态分析、离线执行、fixture 执行、本地浏览器执行和真实站点执行。
没有真实 UI 执行证据时，不能报告为真实 UI 通过。
