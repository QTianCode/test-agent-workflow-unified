# `workflow` CLI 参考

> 版本：`workflow 0.1.0`。本文件描述**已实现**的行为。
> 命令、参数与 JSON 字段均与 `app/workflow/cli.py`、`app/workflow/compat/commands.py` 逐条核对；
> `tests/workflow/test_cli_reference.py` 会在两者不一致时失败，防止文档漂移。

---

## 1. 谁负责什么

四层职责必须分清，否则出了问题会找错地方：

| 层 | 负责 | 不负责 |
|---|---|---|
| **Skill**（`agent/skills/*/SKILL.md`） | Agent 的行为规范与语义判断（怎么写用例、怎么评审） | 阶段顺序、状态持久化 |
| **Service/Orchestrator**（`app/workflow/`） | 阶段依赖、审核门禁、恢复与局部重跑、运行状态 | 各工具的业务逻辑、浏览器执行 |
| **MCP**（内化 `app/ui_automation/packages/mcp-server/`） | 调用边界与能力发现（`get_capabilities` / `flow dry-run` / 执行 / 取报告） | 阶段调度、业务判断 |
| **Harness**（内化 `app/ui_automation/packages/harness/` + `web-driver/`） | 真实执行、证据采集、失败归因、重试策略 | 需求与用例的语义 |

一句话：**Skill 决定"怎么想"，Service/Orchestrator 决定"到哪一步"，MCP 决定"怎么调"，Harness 决定"怎么跑"。**
`workflow` 不复制任何一层的实现，它只是入口与状态。外部 `ui-auto-agent` 仅在
`config.yaml` 的 `uiAutoAgent` 段显式配置时才会被使用；默认走内化 Harness。

## 2. 全局契约

### 2.1 退出码（固定，不随命令变化）

| 退出码 | 含义 | 典型场景 |
|---|---|---|
| `0` | 成功 | 校验通过、阶段推进完成 |
| `1` | 校验或阶段失败 | schema 不过、编译失败 |
| `2` | 参数错误（**未执行任何阶段**，也没产生产物） | 命令写错、缺必填参数、目录不存在 |
| `3` | 环境或配置阻断 | 缺依赖、缺 `config.yaml`、外部能力不可用 |
| `4` | 等待人工审核 | 阶段产出就绪，等 `approve` / `reject` |

CI 里直接判退出码即可；需要细节时读 `--json` 的 `error.code`。

### 2.2 输出模式

- **默认**：人读中文。
- `--json`：**stdout 只输出 JSON**，诊断信息一律走 stderr。12 个命令全部实测满足
  （有回归测试守着），可直接管道给 `ConvertFrom-Json` / `jq`。
- `--ascii`：把 `✓/✗` 换成 `[PASS]`/`[WARN]`/`[FAIL]`/`[SKIP]`，并**保留控制台原生编码**。
  面向 Windows GBK 控制台——它既不会因符号崩溃，也不会把中文变成乱码。
- 两个开关写在命令前或后等价：`workflow --json validate X` ≡ `workflow validate X --json`。

### 2.3 失败对象（`--json`）

任何失败都返回同一形状，且带可执行的下一步：

```json
{
  "ok": false,
  "error": {
    "code": "CASE_COMPILE_FAILED",
    "stage": "compile",
    "message": "TC-9003 的 locator 无法映射",
    "impact": "TC → case.v1 编译失败，该用例无法执行；其他用例不受影响。",
    "recoverable": true,
    "suggestedActions": ["查看编译错误中的 testcaseId 与字段路径", "修正 TC 的 locator/step 后重跑 compile"],
    "resumeFrom": "workflow resume <REQ_DIR>",
    "details": {}
  }
}
```

`impact` / `suggestedActions` 由错误目录统一定义（`app/workflow/compat/errors.py`），
所以**不会出现"只说失败了、不说该敲什么"**的情况。

## 3. 命令一览

| 命令 | 需要 `REQ_DIR` | 会写产物 | 一句话 |
|---|---|---|---|
| `doctor` | 否 | 仅在 `--fix` 时 | 环境自检，区分必需依赖与可选能力 |
| `init` | 否 | 是（`config.yaml`） | 生成本地配置，已存在时只报差异 |
| `demo` | 否 | 是（输出目录） | 离线跑通整条链路 |
| `validate` | 是 | 否 | schema 校验 + 交付质量硬门禁 |
| `compile` | 是 | 是（`automation/`） | TC → `case.v1` |
| `run` | 是 | 是 | 按黄金路径执行 |
| `resume` | 是 | 是 | 从断点恢复 |
| `status` | 是 | **否**（只读） | 当前状态与下一步 |
| `approve` | 是 | 是（审核记录） | 批准门禁 |
| `reject` | 是 | 是（审核记录） | 驳回门禁（原因必填） |
| `rerun` | 是 | 是 | 只重跑受影响的部分 |
| `report` | 是 | 是（`DELIVERY.md`） | 生成需求目录总报告 |
| `tool` | 是 | 是（工具运行归档） | 单独调用工具并生成 `ToolRun` 记录与报告 |

### 3.1 统一入口：五工具子命令

新增的五个子命令直接调用 `app/workflow/service.py`，与 Agent、向导共用同一服务层；
输出始终是 JSON（因此 `--json` 对它们是无害的兼容参数）。

| 子命令 | 对应工具 | 关键参数 | 产物 |
|---|---|---|---|
| `analyze-prd` | ① 需求分析 | `--requirement-id <suffix>` `--input <html/md/yaml>` `--title` | `requirement/` 资产 + `.draft/` 证据包 |
| `generate-testcases` | ② 测试用例 | `--requirement-id <REQ>` | `testcase/` 资产 + 汇总骨架 |
| `review-code` | ③ 代码评审 | `--repo` `--base` `--head` | `review/` 变更影响资产 + diff 证据 |
| `review-completeness` | ④ 完成度评审 | `--requirement-id <REQ>` | `review/` 评审资产 + 检索证据 |
| `automate-ui` | ⑤ UI 自动化 | `--requirement-id <REQ>` `--execute` | `automation/` case 与编译报告 |
| `migrate` | 兼容 | `<REQ_DIR>` | 把旧前缀资产迁移为统一格式 |

```powershell
python -m workflow analyze-prd --requirement-id order_lock --input .\prd.html
python -m workflow generate-testcases --requirement-id REQ-20261110-order_lock
python -m workflow review-code --requirement-id REQ-20261110-order_lock --repo D:\svc --base main --head HEAD
python -m workflow automate-ui --requirement-id REQ-20261110-order_lock --execute
python -m workflow migrate requirements\REQ-026-user-lock-order
```

`analyze-prd` / `generate-testcases` 只产出**证据包与 DRAFT 骨架**，终稿由 Agent 按
`agent/skills/*/SKILL.md` 撰写后过门禁；子命令返回 `awaiting_review` 属正常结果，
不代表交付已完成。

## 4. 逐命令参考

### `doctor`

```powershell
python -m workflow doctor            # 人读
python -m workflow doctor --fix      # 低风险修复
python -m workflow doctor --json
```

参数：`--fix` 只做两件低风险的事——按 `config.example.yaml` 生成缺失的 `config.yaml`、创建需求根目录。
它**不会**写入 API Key、启动浏览器、修改外部项目或删除任何产物。

检查分三档，**只有必需项缺失才会阻断**（退出码 `3`）：

| 档位 | 内容 | 缺失后果 |
|---|---|---|
| 必需 | Python ≥ 3.10、PyYAML、jsonschema、仓库根、需求根 | 退出码 `3`，`availableModes` 为空 |
| 可选 | `config.yaml`、Node.js、CDP 端口、vision、内化 UI Harness（或外部 `uiAutoAgent`） | 不阻断，仅对应能力不可用 |
| 建议 | Git 状态、控制台编码 | 不影响 `ok` |

JSON 字段：`command` `ok` `summary` `checks` `availableModes` `availableCapabilities` `unavailableCapabilities` [ `fixes` ]。

典型用途是回答"我现在能跑到哪一步"：`offline` / `text` / `validate` 三种模式在**没有浏览器、没有
MCP、没有视觉模型、没有 API Key** 时依然可用。

### `init`

```powershell
python -m workflow init                                   # 交互式（TTY 下逐项询问）
python -m workflow init --non-interactive                 # 全程默认值
python -m workflow init --config D:\cfg\config.yaml
```

参数：`--config PATH`（默认仓库根 `config.yaml`）、`--non-interactive`。

**已存在时只报告差异，绝不覆盖。** 非 TTY（CI、管道）会自动退化为非交互，不会卡住。

JSON 字段：`command` `ok` `path` `action`（`created` / `exists`） `overwritten` `message`
`template` `overrides` `skippedOverrides`。

模板锚点变化导致某项无法自动填写时，会出现在 `skippedOverrides` 里（而不是写出一份错位配置）。

### `demo`

```powershell
python -m workflow demo --offline
python -m workflow demo --offline --output D:\tmp\demo
```

参数：`--offline`（不联网）、`--output DIR`（默认仓库根 `demo/`）。

三条硬约束，都有回归测试守着：**绝不联网**、**绝不启动浏览器**、**只写 `--output` 目录**。

JSON 字段：`command` `mode` `status` `runId` `outputDir` `files` `assets` `execute`。

产物 `DELIVERY.md` 由**报告渲染器**生成（与 `workflow report` 同一个生产者），
其中执行结果明确标注为**模拟**。

### `validate`

```powershell
python -m workflow validate requirements/REQ-023-user-lock-order-gpt5-6
python -m workflow validate <REQ_DIR> --json
```

等价于 `python validate.py --req-dir <REQ_DIR>`；`validate.py` 保持向后兼容（旧的
`--dir` / 位置参数用法不变），新增了 `--json` 与 `--ascii`。

JSON 字段：`command` `ok` `reqDir` `schema{ok,assetsSeen}` `gate{status,metrics,issues,advisories}`。

门禁 `status` 为 `ready` 才表示页面覆盖、证据、汇总与源完整；阻断项在 `gate.issues[]`。

### `compile`

```powershell
python -m workflow compile <REQ_DIR>
python -m workflow compile <REQ_DIR> --base-url http://localhost:8080/
```

参数：`--base-url URL`（用例里导航地址为相对路径时的基准地址）。

纯确定性、离线可跑、不调 MCP、不调模型。产出的 `case.v1` 由 Harness 消费，两边只以契约耦合。

JSON 字段：`command` `ok` `reqDir` `outputDir` `total` `compiled` `failed` `needsReview`
`written` `results` `report` `compilerVersion`。

`needsReview` 不是失败：静态 case 装不下 AI 定位（`nl`），编译器**不伪造选择器**，
而是交还给 Harness 的定位能力。单条用例失败不影响其余用例。

### `run` / `resume`

```powershell
python -m workflow run <REQ_DIR> --offline
python -m workflow run <REQ_DIR> --auto-approve
python -m workflow resume <REQ_DIR> --offline
```

参数：`--offline`（不调外部能力）、`--auto-approve`（自动批准门禁，**来源会记入 manifest**）、
`--base-url URL`、`--non-interactive`（兼容保留：编排器遇门禁一律返回退出码 `4`，本就不做交互提示）。

黄金路径：`source_check → prd_analysis → testcase_generation → compile → ui_automation → coverage`。
其中 `prd_analysis` / `testcase_generation` 对应的工具是纯 SKILL，编排器只**观测**产物与门禁，
不执行、不伪造；离线可真执行的只有 `source_check` 与 `compile`。

JSON 字段：`command` `ok` `reqDir` `runId` `run` `stages` `executed` `reused` `skipped`
`approvals` `approvalsNeeded` `failures` `needsReapproval` `nextAction` `exitCode`。

**计数语义**（三个字段不要混用）：

| 字段 | 含义 |
|---|---|
| `run.runId` | 同一条需求工作流的生命周期。显式 `run` → 新 ID；`resume` / `rerun` → 沿用 |
| `stages.<name>.attempts` | **真正推进过**该阶段的次数（执行或观测）。复用与跳过**不计入** |
| `stages.<name>.reuseCount` | 被复用次数（未做实际工作） |
| `executed` / `reused` / `skipped` | **本轮**这三类动作各涉及哪些阶段 |

### `status`

```powershell
python -m workflow status <REQ_DIR>
python -m workflow status <REQ_DIR> --json
```

**只读：不修改任何文件。** 反复调用不会让 `attempts` / `reuseCount` 漂移。

JSON 字段：`command` `ok` `reqDir` `run` `stages` `approvals` `failures`
`needsReapproval` `nextAction`。

`needsReapproval` 只列出**当前不具备放行效力**的审核：`missing` / `rejected` / `unbound` /
`stale` / `unverified`。已批准且产物未变时它是空的——需要重新审核时才出现。

### `approve` / `reject`

```powershell
python -m workflow approve <REQ_DIR> --stage prd_analysis --comment "覆盖度可接受"
python -m workflow reject  <REQ_DIR> --stage testcase_generation --reason "边界用例不足"
```

参数：`--stage STAGE`（必填）；`approve` 的 `--comment` 可选；`reject` 的 `--reason` **必填**
（没有原因的驳回无法审计，也会让下一个人不知道要改什么）。

审核**绑定产物指纹**：产物一变，旧批准立即失效（状态 `stale`）。两者都不增加
`attempts` / `reuseCount`。

JSON 字段：`command` `ok` `reqDir` `approval`。

### `rerun`

```powershell
python -m workflow rerun <REQ_DIR> --stage compile
python -m workflow rerun <REQ_DIR> --asset TC-9001
python -m workflow rerun <REQ_DIR> --failed --offline
```

参数：`--stage STAGE`、`--asset ID`、`--failed`（三者**互斥**，同时传会得到 `INVALID_ARGUMENT`）。

按 `--stage` / `--asset` 重跑时会连带重跑**受影响的下游**——只改一处只重跑该处及其下游。

`--failed` 只挑 `failed` / `blocked` 的阶段。**离线模式下的 `skipped` 不是失败**，
不会成为重跑对象（那是"有意跳过"）；真实配置缺失导致的 `blocked` 会命中。

JSON 字段：在 `resume` 的基础上多一个 `rerun{origin,targets}`。

### `report`

```powershell
python -m workflow report <REQ_DIR>
python -m workflow report <REQ_DIR> --json
```

生成 `<REQ_DIR>/DELIVERY.md`。它与 `workflow demo` **共用同一个渲染器**，两条路径产出逐字节相同的
报告——同一份产物不会有两个内容。

报告**不含时间戳与机器路径**（连 `nextAction` 里的目录都归一化为 `.`），因此可 diff、可归档、
与位置无关。同样原因，报告在任何一台机器上重复生成都逐字节相同。

JSON 字段：`command` `ok` `reqDir` `written` `title` `reqId` `isDemo` `simulated` `run` `stages`
`approvals` `failures` `needsReapproval` `nextAction` `conclusion` `artifacts` `coverage` `risk`
`markdownPath`。

## 5. 资产与报告规则

**事实源与报告是两回事**，不要混：

| 类型 | 位置 | 角色 |
|---|---|---|
| 资产 YAML | 新：`requirement/` `testcase/` `review/` `automation/` `coverage/`；旧：`testcases/` `impact/` 仍可读 | **机器事实源**，schema 校验的对象 |
| 工具汇总 MD | 各工具目录内（如覆盖矩阵汇总） | **人读主报告**，由机读派生 |
| `DELIVERY.md` | 需求目录根 | **需求目录总入口**：状态、阶段、产物索引、失败归因、风险与覆盖 |

`manifest.yaml` 区分三类：**资产文件**（`assets`）、**工具汇总**（工具自产的 MD）、
**总报告**（`DELIVERY.md`）。规则是：**人读报告不得成为唯一事实源**——
任何结论都必须能回溯到机读资产。

`DELIVERY.md` 的章节固定包含：结论速览、运行概况、阶段状态、审核记录、失败与阻断、
待重新审核、下一步、产物索引、执行结果（含失败归因）、风险与覆盖。

## 6. 与其他入口的关系

- `python validate.py ...` —— 容器级胶水，只管 schema 与门禁；`workflow validate` 与它同源。
- 各工具的 `agent/skills/<tool>/SKILL.md` —— Agent 行为规范，不含命令编排。
- 五工具子命令（§3.1）—— 直达 `app/workflow/service.py`，与 Agent、向导共用服务层。
- `workflow` 是**可选**的运行层：不装它，五个工具照样独立可用；反过来它也不复制各工具逻辑。
