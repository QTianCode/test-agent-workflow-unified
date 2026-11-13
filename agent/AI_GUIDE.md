# AI_GUIDE — 统一测试 Agent 工作流（Agent 入口）

> 给在本仓库干活的 AI 看的入口文件。回答三个问题：**这个项目是什么、资产和目录怎么摆、接手一个需求该怎么做**。
> 人读总入口见 [`README.md`](../README.md)；CLI 与退出码见
> [`docs/workflow-cli-reference.md`](../docs/workflow-cli-reference.md)；排障见
> [`docs/workflow-troubleshooting.md`](../docs/workflow-troubleshooting.md)。

---

## 1. 项目是什么

五个**可独立调用**的测试工具，同一套 Service、资产模型、校验和运行记录：

| 工具 | 代码 | Agent 规则 | 输入 → 产物 | 谁判断 |
|---|---|---|---|---|
| ① 需求分析 | `app/prd_analysis/` | `agent/skills/prd-analysis/SKILL.md` | PRD/Axure → 需求 + 页面元素资产 | 代码出证据包，Agent 写结论 |
| ② 测试用例 | `app/testcase_generation/` | `agent/skills/testcase-generation/SKILL.md` | 已审核需求 → 用例资产 | 代码出骨架，Agent 写步骤断言 |
| ③ 代码评审 | `app/code_review/` | `agent/skills/code-review/SKILL.md` | git 分支 → 变更影响资产 | 代码出 diff 证据，Agent 判影响 |
| ④ 完成度评审 | `app/completeness_review/` | `agent/skills/completeness-review/SKILL.md` | 用例 + 代码 → 评审资产 | 代码出检索证据，Agent 判结论 |
| ⑤ UI 自动化 | `app/ui_automation/` | `agent/skills/ui-automation/SKILL.md` | 用例 → case.v1 → 执行 → 覆盖 | 编译器确定性，执行交 Harness |

承接链：① →（人工审核）→ ②；②完成后 ③/④/⑤ 是**可选分支**，必须让用户选择，不得默认连跑。
除非用户预先授权"无需审核/直接连续跑"并明确顺序，否则不得从②直接跳到⑤，也不得默认跳过③/④。

### 1.1 三种入口与两类报告

- **Agent**：读本文件 + 对应 `SKILL.md`，用自然语言引导用户；
- **CLI**：`python -m workflow <command>`（见 §7）；
- **向导**：`python -m workflow`（无参数）交互式选择工具与需求。

三个入口共用 `app/workflow/service.py`，不各自实现一套业务逻辑。每次工具调用先生成不可变的
**工具级报告**（`runs/tools/<tool>/<toolRunId>/REPORT.md`）；只有用户明确组合工具、使用向导、
调用流程命令或请求总览时，才生成**流程级报告**或 `DELIVERY.md`。

如果先独立调用工具②、之后想继续③/④/⑤：复用工具②已生成的产物，新建 WorkflowRun，
在流程报告里记录 `sourceToolRunId`，**不修改原工具级报告**。

---

## 2. 核心约定（一切操作的地基）

1. **工具独立**：每个工具有最小可独立运行的输入；跨工具引用字段（`requirementId`、`sourceAssetIds`、`caseName`）全部可选，联动时才填。
2. **声明式产权**：资产的 `type` 字段 + 所在目录共同决定它是什么；历史 `REQ-`/`TC-`/`UI-`/`IMP-`/`REV-`/`COV-` 前缀仍可读写，新资产用 `asset-<type>-<短码>`。
3. **一次需求一个目录**：`requirements/<REQ-xxx>/` 下按分类存放，不在代码目录写业务产物。
4. **实现分层**：能确定性实现的写成 `app/` 下的 Python；需要语义判断的写进 `SKILL.md`；两者之间用**证据包 + DRAFT 骨架 + 门禁**衔接。判断标准：**能写代码就不让 AI 每次猜**。
5. **不依赖外部源码路径**：UI Harness 已内化在 `app/ui_automation/packages/`，语雀抓取脚本在 `app/prd_analysis/vendor/`；只有需要复用外部 `ui-auto-agent` 时才在 `config.yaml` 的 `uiAutoAgent` 段声明。
6. **复用不改原**：包装/适配外部能力，不修改原工具；去掉包装层，原工具照常独立可用。
7. **逐工具审核门禁（默认）**：每个工具产物过门禁并登记 `manifest.yaml` 后，必须**停下汇报、等用户审核**，用户重新下达指令后才进入下一个工具。汇报须含：产物清单 + 门禁结论 + 下一步方案 + 待确认项。
   - 放行条件：用户明确同意（「继续」「可以」「按推荐方案来」「无需审核」等），或本轮指令预先声明"无需审核/直接连续跑"。
   - 含糊回复（如「嗯」）不算放行，应重申摘要与方案再确认。
   - 门禁位置：工具之间，含可选分支（③/④/⑤）的进入前；批量编排除外，但需预先授权。

---

## 3. 目录结构

```text
app/                     # 运行代码（不放业务产物）
  workflow/              # 统一运行层：cli / service / orchestrator / run_store / reports
  assets/                # 资产模型、存储、迁移、manifest
  prd_analysis/          # ① 代码：归一化 / Axure 事实 / 视觉 / 证据包 / 生成 / 门禁
  testcase_generation/   # ② 代码：骨架生成 + 用例门禁
  code_review/           # ③ 代码：diff 证据 + 影响门禁
  completeness_review/   # ④ 代码：检索证据 + 评审门禁
  ui_automation/         # ⑤ 代码：Python 编译器 + 内化 TypeScript Harness
agent/                   # 只放 Agent 规则
  AI_GUIDE.md            # 本文件
  skills/<tool>/SKILL.md # 五份工具规则
  skills/prd-analysis/templates/需求分析汇总.template.md  # 工具① 汇总版式模板
schemas/                 # 资产结构定义（requirement/testcase/case/...）
requirements/            # 所有业务产物（见 §5）
tests/                   # 项目测试（unit / integration / workflow / ui / compatibility）
validate.py              # schema 校验 + 五道交付质量门禁的统一入口
config.example.yaml      # 配置模板 → 复制为 config.yaml（gitignore）
```

---

## 4. 资产与 schema（机读文件是唯一事实源）

机读 YAML 是唯一事实源；人读交付是每个工具一份**完整汇总 Markdown**，必须汇总该工具全部资产，不能只列 ID 或路径。

| 资产 | 新 ID 约定 | schema | 产出工具 |
|---|---|---|---|
| 需求 | `asset-req-*`（旧 `REQ-`） | `schemas/requirement.schema.json` | ① |
| 页面元素 | `asset-ui-*`（旧 `UI-`） | `schemas/asset.schema.json` | ① |
| 测试用例 | `asset-tc-*`（旧 `TC-`） | `schemas/testcase.schema.json` | ② |
| 变更影响 | `asset-imp-*`（旧 `IMP-`） | `schemas/code-review.schema.json` | ③ |
| 用例评审 | `asset-rev-*`（旧 `REV-`） | `schemas/completeness-review.schema.json` | ④ |
| case.v1 | 由 `testcaseId` 派生 | `schemas/case.schema.json` | ⑤ |
| 覆盖矩阵 | 旧 `COV-` | `schemas/coverage.schema.json` | ⑤ |

统一入口（schema + 五道门禁）：

```powershell
python validate.py --req-dir requirements/<REQ>   # 交付前必跑
python validate.py <asset.yaml>                  # 单资产严格校验
python validate.py --dir <dir>                   # 目录宽松校验
```

退出码：`0` 通过 / `1` 存在阻断项 / `2` 用法错误。**schema 通过 ≠ 语义、视觉或真实执行通过。**

---

## 5. 需求工作区（`requirements/<REQ-xxx>/`）

| 子目录 | 内容 | 产出工具 |
|---|---|---|
| `source/` | 原始 PRD、原型图、仓库引用 | 人工放入 |
| `requirement/` | 需求资产 + 页面元素资产 + 汇总（`.draft/` 是骨架，不是交付物） | ① |
| `testcase/` | 测试用例资产 + 设计汇总 | ② |
| `review/` | 代码评审 + 完成度评审资产与汇总 | ③④ |
| `automation/` | 编译出的 case、编译报告、执行产物 | ⑤ |
| `coverage/` | 覆盖矩阵 | ⑤ |
| `runs/tools/<tool>/<toolRunId>/` | 工具级运行记录与报告 | 全部 |
| `runs/workflows/<workflowRunId>/` | 流程级运行记录与报告 | 编排 |
| `manifest.yaml` | 资产索引（`assets`）+ 可选运行字段（`run`/`stages`/`approvals`/`failures`/`history`） | 各工具与编排器 |

规则：

- 新需求 = 新目录。用户只给名称 suffix（如 `order_lock`），系统生成 `REQ-YYYYMMDD-order_lock`；用户不自己指定完整 `REQ-*`。
- **每个工具写完资产必须登记 `manifest.yaml` 的 `assets`**——`workflow status`、`workflow report`、`DELIVERY.md` 都读它；只写文件不登记等于产物不存在。
- 目录名只允许 `[A-Za-z0-9-]`；**资产文件名的 ASCII 限制不适用**，可用中文业务标题，只需避开空格与 `/:?`。
- 旧格式目录（`testcases/`、`impact/`、`review/` 里的 `TC-`/`IMP-`/`REV-`）继续可读，可用 `python -m workflow migrate <REQ_DIR>` 迁移。

### 5.1 运行状态字段

`manifest.yaml` 永远是**需求资产索引**，运行层只在其上追加 `run` / `stages` / `approvals` / `failures` / `history` 这几个**可选**字段：

- 旧 manifest 没有这些字段是正常的，**不要迁移、不要重编号、不要补写**；
- 写状态时**不得删除任何既有字段**（含不认识的字段）；
- 阶段判定只用两个指纹：`inputHash`（源文件 / 去密钥配置 / Prompt 版本 / 编译器版本）与 `outputHash`（产物）；两者都没变才算 `reusable`，变了只让该阶段及其下游失效；
- 审核有效性绑定 `outputHash`：产物一变旧批准即失效，**不得把上一版批准当成本版批准**；
- **密钥永不进入指纹**，也不要写进日志。

| 字段 | 含义 |
|---|---|
| `run.runId` | 同一条需求工作流的生命周期；显式 `run` → 新 ID，`resume`/`rerun` → 沿用 |
| `stages.<name>.attempts` | **真正推进过**该阶段的次数（执行或观测），复用与跳过不计 |
| `stages.<name>.reuseCount` | 被复用次数 |
| `history` | 追加式事件流（run/resume/rerun/approve/reject） |

`run.status = partial` 表示"本地离线阶段已完成、外部阶段有意跳过"，**不是失败，也不等于真实 UI 验证通过**。

---

## 6. 编排层：哪一步是我的活

`workflow run/resume` **只执行有确定性实现的阶段**，其余只观测：

| 类型 | 阶段 | 编排器做什么 | 谁产出 |
|---|---|---|---|
| 可执行 | `source_check`、`compile` | 真执行 | 代码 |
| 需 Agent/人工 | `prd_analysis`、`testcase_generation`、`code_review`、`completeness_review` | **只观测**产物 + 质量门禁 | **Agent 按对应 SKILL** |
| 需外部能力 | `ui_automation`、`coverage` | 能力不足时 `blocked`；离线时 `skipped` | 内化 Harness（或外部 MCP） |

关键含义（不要理解成"编排器会替我做"）：

1. 观测通过记 `stage-observed`，与"真执行"区分开。
2. `ui_automation` / `coverage` 任何情况下**都不允许写成 `passed`**：离线 → `skipped(offline_mode)`；未接入 → `blocked(UI_AUTO_AGENT_NOT_CONFIGURED)` / `blocked(UI_EXECUTION_NOT_AVAILABLE)`。
3. 审核门禁在 `prd_analysis` 与 `testcase_generation` 之后：`run` 在此返回退出码 `4`；只有显式 `--auto-approve`（会记 `source: auto`）才自动放行。
4. 编排器对 Agent 阶段是**观测**而非执行，所以改用例不会覆盖你手写的资产，但会让旧批准失效并要求重新审核。
5. 编排器的观测目录同时兼容新旧约定：`testcase/` 与 `testcases/`、`review/code-review*.yaml` 与 `impact/IMP-*.yaml`、`automation/cases/` 与 `automation/case-*.yaml`。

---

## 7. 工具链与命令

五个新子命令（输出 JSON）：

```powershell
python -m workflow analyze-prd         --requirement-id <suffix> --input <prd.html>
python -m workflow generate-testcases  --requirement-id <REQ>
python -m workflow review-code         --requirement-id <REQ> --repo <path|git-url> [--base auto] [--head <branch>] [--full]
python -m workflow review-completeness --requirement-id <REQ>
python -m workflow automate-ui         --requirement-id <REQ> [--execute]
```

`review-code` 的仓库准备（`app/code_review/repo_prepare.py`）：

- `--repo` 可传本地路径或 Git URL；URL 会克隆/更新到 `~/.cache/dsh-review/`（可用 `--cache-dir` 或 `DSH_REVIEW_CACHE` 改）；
- 克隆先走 blobless（只落 commit+tree），**`.git` 体积小于 `--size-threshold-mb`（默认 150）时自动 `fetch --refetch --no-filter` 升格全量**，以拿到调用链（消费者搜索）证据；
- 超阈值仓库保持 blobless，消费者搜索降级并在 `analysisWarnings` 声明「调用链为推断」，需要时用 `--full` 强制升格；
- 分析前默认 `--fetch` 同步远端（`--no-fetch` 关闭）；`--base auto` 按 `dev→develop→master→main` 探测，`--head` 解析不到本地 ref 时自动回退 `origin/<ref>`；
- 资产会记录 `remoteUrl / cloneFilter / sizeMb / baseCommit / headCommit / fetchedAt`，结论可追溯到具体提交。

兼容命令（与旧项目同名同义）：`doctor` `init` `demo` `status` `validate` `compile` `run` `resume` `approve` `reject` `rerun` `report` `tool`。
`--json` / `--ascii` / `--version` 在命令前后都可用。

固定退出码：`0` 成功 / `1` 校验或阶段失败 / `2` 参数错误 / `3` 环境或配置阻断 / `4` 等待人工审核。
`--json` 时 stdout **只**输出 JSON（诊断走 stderr）。

纯 SKILL 工具需要留痕时用 `workflow tool start` → 执行 → `workflow tool finish`；
`compile`、`validate` 等确定性工具用 `workflow tool run` 一步执行。

**四层职责**：Skill 决定"怎么想"，Service/Orchestrator 决定"到哪一步"，MCP 决定"怎么调"，Harness 决定"怎么跑"。

常用确定性脚本：

```powershell
# 语雀/Axure 抓取（前置：Chrome/Edge 已登录语雀 + 开远程调试 + Node >= 22）
python app/prd_analysis/prd_fetch.py --url "<语雀预览链接>" --req order_lock [--browser edge]
python app/prd_analysis/prd_fetch.py --req <REQ> --skip-mirror   # 复用镜像只重归一化
```

输入链接优先级（实测）：**preview 链接 > Axure index.html 直链 > 文档页链接（不稳定，不推荐）**。

---

## 8. 配置

复制 `config.example.yaml` → `config.yaml`（已被 `.gitignore` 忽略），按本机改：

- `prdFetch`：抓取用浏览器与 CDP 代理端口；
- `uiAutomation`：默认 `mode: internal`（本仓库内化 Harness）；
- `uiAutoAgent`：仅在需要外部 `ui-auto-agent` 时配置，`mode: internal` 下不读取；
- `vision`：原型图视觉理解，未配置 apiKey 时自动降级为文本驱动；
- `qualityGate`：交付质量门禁阈值。

### 8.1 视觉能力引导（宿主 Agent 无视觉模型时）

1. **配置位置**：`config.yaml` 的 `vision` 段（模板见 `config.example.yaml`）；真实 `apiKey` 只在本机 `config.yaml`，不入库；或读 `apiKeyEnv` 指向的环境变量。
2. **调用方式**：DashScope OpenAI 兼容端点（`qwen3-vl-plus`），POST `{endpoint}/chat/completions`，图片用 `image_url` 传 base64。
3. **结果必须交叉验证**：识图输出与归一化文本（`source/prd/*.normalized.md`）矛盾的，一律不采信。
4. **质量底线**：UI 元素默认**文本驱动**；图上细节无法可靠提取时标 `notes: 待核对原图`，不编造。

---

## 9. 接手一个需求的标准动作

> 除用户预先声明"无需审核/直接连续跑"外，每一步完成即停下汇报（§2 第 7 条）。⛔ 即门禁点。

1. 确认/新建 `requirements/<REQ-xxx>/`，原始 PRD 放 `source/`。
2. 工具①：`analyze-prd`（或 `prd_fetch.py`）→ 代码产证据包与 DRAFT → Agent 按 SKILL 写终稿与资产 → `python validate.py --req-dir <REQ>` → ⛔ **停下汇报**。
3. 工具②：`generate-testcases` → 代码按验收条目产骨架 → Agent 写步骤/断言/汇总 → 门禁 → ⛔ **停下汇报**（场景矩阵 + 用例清单 + 负向/边界占比）。
4. 工具②审核通过后：**先询问用户选择下一工具**，不得默认进入⑤。可选 ③ / ④ / ⑤，或暂停、补充修改前序产物。
5. ③/④/⑤ 可按用户选择顺序执行；有依赖必须说明，不得把可选分支描述成固定流水线。
6. 每步产物过门禁并登记 `manifest.yaml`（**先落机读，再派生人读**）。

### 9.1 PRD 保真生成顺序

涉及图片或多页面规则时固定顺序：抓取 → Axure 事实抽取 → 图片相关性与视觉抽取 → 跨页面冲突检查 → 资产生成 → schema 校验 → 交付状态汇总。质量汇总至少包含页面覆盖率、文本/图片 claim 覆盖率、未证实推断数、冲突数、阻断资产数和缺少 `sourceRef` 数。

### 9.2 风险驱动的用例补全回流

1. 工具③把风险对应的测试建议写入变更影响资产的 `testSuggestions`。
2. 工具④对照现有用例核对风险，必要时在 `supplementalTestSuggestions` 提补充场景（该字段不是正式用例）。
3. 工具④汇报时必须展示建议数量、场景、来源、优先级，并询问用户是否调用工具②补用例。
4. 用户同意后，工具②消费建议生成新用例，在 `derivedFrom` 保留 `REV-`/`IMP-` 来源；完成后仍停在审核门禁。
5. 用户拒绝后保留建议与未覆盖结论，不自动生成用例。
6. 补充用例审核通过后如需确认覆盖，再调用工具④；不得自动进入工具⑤。

### 9.3 机读枚举与人读中文

机读资产可保留英文枚举；所有汇总 Markdown、审核汇报、场景表、回复和用户可见表格**必须用中文**，不得直接把英文枚举当展示文案。需要审计时用"中文（英文）"格式，中文在前；机读 YAML 的原值不改写。

| 机读值 | 人读值 |
|---|---|
| `functional` / `boundary` / `negative` / `regression` | 功能 / 边界 / 异常 / 回归 |
| `pass` / `risk` / `gap` / `not-covered` | 通过 / 有风险 / 能力缺失 / 未覆盖 |
| `high` / `medium` / `low` | 高 / 中 / 低 |
| `passed` / `failed` / `skipped` | 通过 / 失败 / 跳过 |

---

## 10. 写机读资产时的硬性坑

- **YAML 1.1 布尔保留字**：字段名/值避免 `no`/`yes`/`on`/`off`。用例步骤序号用 **`step`（从 1 开始）**，不用 `no`——`no: 1` 会被解析成 `False`，数据损坏。
- **时间戳必须加引号**：`createdAt`/`reviewedAt` 写成 `"2026-08-31T22:30:00+08:00"`，否则被解析成 datetime，schema 校验失败。
- **`priority` 枚举**：`P0` 紧急 / `P1` 高 / `P2` 中 / `P3` 低。
- **用例双预期字段**：`expectedResult`（人读预期 string）+ `expected`（机读断言数组）。
- **用例 `target` 用语义 locator**（`role`/`text`/`label`/`nl`），不写死 `css`/`xpath`；`nl` 无法离线编译，需在真实页面定位后回填。
- **诚实标注结论**：`verification` / `confidence` 用 `静态推断` / `已验证` / `部分验证`，不夸大。
- **不编造**：不确定的规则标"待确认"，宁可记"未记录"也不杜撰。
- **文件编码统一 UTF-8**（仓库有回归测试守着 `.gitignore` 等文件）。

---

## 11. 快速定位索引

| 想找什么 | 去哪 |
|---|---|
| 项目总览与安装 | `README.md` |
| 目录职责与边界 | `PROJECT_STRUCTURE.md` |
| 需求目录规则 | `requirements/README.md` |
| 校验工具说明 | `validate.py` docstring |
| CLI 命令/退出码 | `docs/workflow-cli-reference.md` |
| 错误码与排障 | `docs/workflow-troubleshooting.md` |
| 各工具执行细节 | `agent/skills/<tool>/SKILL.md` |
| 工具规则黄金样本 | `agent/skills/prd-analysis/examples/REQ-038-黄金样板.md` |
| 工具① 汇总版式模板 | `agent/skills/prd-analysis/templates/需求分析汇总.template.md` |
| 资产格式定义 | `schemas/*.schema.json` |
| 从旧项目迁移了什么 | `docs/migration/capability-matrix.md` |
| 五工具质量对照 | `docs/superpowers/specs/2026-11-10-quality-parity-tracking.md` |
