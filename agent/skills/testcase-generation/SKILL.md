---
name: testcase-generation
description: 测试用例生成工具：把已审核通过的需求文档（REQ-）拆解为测试用例（TC-）。
---

# 生成测试用例（工具 ②）

## 职责

输入**已经人工审核通过的需求文档**（新资产 `asset-req-*`，旧 `REQ-`），产出测试用例
（新资产 `asset-tc-*`，旧 `TC-`）。
前置：需求由工具 ①（`agent/skills/prd-analysis/`）产出并经人工审核；若需求有重大缺漏，先回工具 ① 补全再进本工具。

## 角色定位

以测试设计者视角把需求转成可执行用例：每条用例要有可量化预期、语义 locator、
场景归类（正常/异常/边界/降级）。目标是让工具 ④（用例评审）和工具 ⑤（UI 自动化）
能直接消费。

## 输入（最小可独立运行）

- 需求文档：`requirements/<REQ-xxx>/requirement/REQ-xxx.yaml`（工具 ① 产出）
- 可选：页面元素清单 `UI-xxx.yaml`（辅助语义 locator）
- 可选：工具④ `REV-xxx.yaml` 中的 `supplementalTestSuggestions`（补充用例来源）

## 工作流程

1. **读需求**：提取每个 REQ 的功能点、验收标准、字段、异常场景处理。
2. **场景拆解**（强制）：对每个 REQ 先列场景表（场景类型｜具体场景｜PRD 是否已提供｜
   风险等级），正常/异常/边界/降级四类都要过一遍，再据此写用例。
3. **用例生成**（AI 语义判断）：输出受 schema 约束，非法由 `validate.py` 退回重生成。
4. **交付前自查**（强制）：按「输出契约」的自查清单逐项勾选，未覆盖项标"待确认"或回补。

当输入包含 `supplementalTestSuggestions` 时，仅针对建议场景生成新增或明确要求修订的 `TC-`，保留已有用例，不重编号、不删除；新增用例可用 `derivedFrom.reviewIds` 和 `derivedFrom.impactIds` 追踪来源。

## 输出（写入 `requirements/<REQ-xxx>/testcase/`）

| 分类 | 文件 | 说明 |
|---|---|---|
| `testcase/` | `<需求标题>-<场景>.yaml` | 测试用例资产（`id: asset-tc-*`），`requirementId` 上溯需求 |
| `testcase/` | `测试用例设计汇总.md` | 完整测试设计主报告 |

## 输出契约

- 遵循 `schema/testcase.schema.json`。
- 机读 YAML 的 `type` 继续使用 schema 规定的英文枚举；所有人读汇总 Markdown、场景表、清单和 Agent 汇报必须显示中文：`functional`=功能、`boundary`=边界、`negative`=异常、`regression`=回归。
- 报告中的“类型”列不得直接输出 `functional`、`boundary`、`negative`、`regression`；如需同时展示原始值，使用“功能（functional）”格式，中文必须在前。
- 测试用例 `target` 用**语义 locator**（`role`/`text`/`label`/`nl`），不写死 `css`/`xpath`。
- 机读文件是唯一事实源，人读 Markdown 由机读派生。
- 不为每个 TC YAML 生成同名 MD；生成一份完整汇总 MD，完整呈现场景矩阵、每条 TC 的前置/步骤/预期、REQ→TC 追踪、覆盖统计、待确认项和校验结论。汇总 MD 是人工优先阅读的主交付件，不得只列 TC ID。
- **场景覆盖自检**：每个 REQ 至少有正向用例；含"仅/前置/满足/校验"等限定词的需求必须补
  逆向或边界用例（限定条件的逆否、端口/范围不满足、配置缺失、无效输入、历史数据回归）。
  负向+边界占比过低（如 < 20%）视为覆盖不足，需回补后再交付。
- **交付自查清单**（逐项勾选，未勾项必须说明原因）：
  - [ ] 场景拆解表四类（正常/异常/边界/降级）均已过
  - [ ] 限定词需求已补逆否用例
  - [ ] 负向+边界占比 ≥ 20%
  - [ ] 不确定项已标"待确认"，无编造规则
  - [ ] `validate.py` 全部通过
  - [ ] 补充用例保留 `REV-`/`IMP-` 来源追踪，且未自动进入工具⑤

### 可选：风险画像与自动化豁免

- `risk`（可选）：`businessImpact` / `failureProbability` / `changeSensitivity` / `dataSensitivity`
  四维取 `low|medium|high`；不填 `score` 时按四维求和（1–12），填了则以显式值为准。
  **缺省档位是 `medium` 而不是 `low`**——不声明不等于没风险，默认低会把风险悄悄抹平。
- `automationException`（可选）：高风险用例**有意不自动化**时必须显式声明
  `status: exempted` + `reason`，并尽量带 `approvedBy` / `approvedAt`
  （缺审批人无法审计，报告会把缺失标出来）。`status` 只有 `exempted` 一个合法值——
  豁免是显式声明，不是悄悄跳过。

风险覆盖与豁免由 `workflow/risk.py` 汇总进 `DELIVERY.md`：数量覆盖、风险覆盖、已执行覆盖、
豁免**分开显示**，不会把"有 TC"当成"已验证"。

## 禁止事项

- 不编造业务规则；不确定的地方必须标"待确认"，宁可记"未记录"也不杜撰。
- 不允许只写正常流程用例；异常/边界/降级用例是审查重点。

## 本项目落地方式（骨架 → 撰写 → 门禁）

工具② 的产物分两步产生，不要跳过第一步直接手写：

1. **代码产骨架**：`python -m workflow generate-testcases --requirement-id <REQ> --input <含 requirementAsset 的 yaml>`
   会按该需求资产的 `acceptance` 逐条产出用例骨架，落在 `testcase/`，字段为
   `expectedResult: ""`、`steps: []`、`expected: []`、`analysisStatus: draft`。
   骨架自带 `acceptanceIndex` / `acceptanceText` / `acceptanceRefs`，指明它对应哪条验收。
2. **Agent 撰写**：逐条补齐 `scenarioType`、`priority`、`steps`（语义 locator）、
   `expected`（机读断言）、`expectedResult`（一句可判定的预期），然后把 `analysisStatus`
   改为 `agent_authored`。同时写 `testcase/测试用例设计汇总.md`，含场景矩阵、REQ→TC 追踪、覆盖统计。
3. **跑门禁**：`python validate.py --req-dir requirements/<REQ>`，修到退出码 0。

门禁红线（阻断）：用例仍为 draft、`steps`/`expected`/`expectedResult` 为空、
用例无法反查验收条目、`expectedResult` 是 claim 原文拼接、负向+边界占比 < 20%、
验收含「仅/前置/满足/校验」限定词却没有负向用例、缺少汇总 MD。
告警（不阻断）：验收覆盖未达 100%、汇总缺推荐章节。

`testcase/.draft/` 下是代码生成的骨架汇总，不是交付物。

## 归属

- 需求 → 用例生成：本 skill（AI 语义判断）。
