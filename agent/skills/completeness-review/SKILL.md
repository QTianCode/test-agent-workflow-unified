---
name: 4-code-completeness
description: 用例评审代码完成度工具：按测试用例逐条核对代码实现，评审实现是否满足用例、存在哪些逻辑问题。
---

# 用例评审代码完成度（工具 ④）

## 职责

输入测试用例 + 代码，逐条把用例映射到代码路径，评审实现是否满足用例、存在哪些逻辑问题，
产出评审结论（`REV-`）。

## 输入（最小可独立运行）

- 测试用例：`requirements/<REQ-xxx>/testcases/`，或手写 `TC-` 文件
- 代码仓库路径
- 可选：`impact/IMP-xxx`（联动时引用，用于聚焦变更点）

## 步骤

1. 读测试用例，提取每条用例的步骤与预期。
2. **用例 → 代码路径映射**：用符号搜索工具定位实现（减少 AI 搜索成本）。
3. 逐条判定 `verdict`：`pass` / `risk` / `gap` / `not-covered`。
4. 记录逻辑问题，`confidence` 诚实标注 `静态推断` 或 `已验证`。
5. 对代码风险或现有用例未覆盖的场景生成 `supplementalTestSuggestions`；这是补全建议，不是正式测试用例。

## 输出（写入 `requirements/<REQ-xxx>/review/`）

- `REV-xxx-中文标题.yaml`（机读）
- `REV-xxx-中文标题-汇总.md`（完整完成度评审主报告）

## 输出契约

- 遵循 `schema/review.schema.json`。
- 人读汇总和 Agent 汇报中的结论必须使用中文：`pass`=通过、`risk`=有风险、`gap`=能力缺失、`not-covered`=未覆盖；风险等级使用“高/中/低”。机读 YAML 保留 schema 英文枚举。
- `testcaseIds` 关联被评审的用例；`impactId` 可选（联动时引用变更评审）。
- `verdict` 语义：`pass` 满足 / `risk` 有隐患 / `gap` 能力缺失 / `not-covered` 未定位到实现。
- 发现补全场景时写入 `supplementalTestSuggestions`，至少包含场景、原因、优先级和 `status: proposed`。
- 工具④默认只提出补全建议，不直接生成 `TC-`；审核汇报时必须询问用户是否回到工具②。
- 用户同意后由工具②消费建议并生成正式 `TC-`；用户拒绝时保留建议，不得静默丢弃。
- 汇总 MD 必须汇总所有 REV 的 TC→代码路径追踪、结论、逻辑问题、证据、风险、缺口、待确认项和校验结论；它是人工优先阅读的交付主件，不能只是链接索引。
- `risk`（可选）：与其它资产同构的四维风险画像（`businessImpact`/`failureProbability`/
  `changeSensitivity`/`dataSensitivity` + 可选 `score`/`rationale`）。
  `findings[].issues[].severity: high` 与 `verdict: risk` 会被 `workflow/risk.py` 采作高风险信号，
  计入 `DELIVERY.md` 的高风险覆盖统计——评审看到的高风险，不应该在交付报告里消失。

## 归属

- 逻辑判断：本 skill（AI 语义判断）。
- 用例 → 代码检索：符号搜索工具（确定性检索）。
