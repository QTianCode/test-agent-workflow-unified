# 五工具质量平权追踪（新项目 vs 旧项目）

- 建立日期：2026-11-10
- 目标：统一项目五个工具的产出质量达到并稳定不劣于旧项目 `auto-test-agent-workflow`
- 判定方式：同一份 PRD（语雀 Axure 锁单原型）分别用两套工具链产出，逐项对照

## 总览

| 工具 | 旧项目机制 | 新项目机制 | 对照状态 |
|---|---|---|---|
| ① `prd-analysis` | 180 行 SKILL，Agent 撰写 | 证据包 + DRAFT 骨架 + Agent 撰写 + 门禁 | ✅ 已对齐（见 §1） |
| ② `testcase-generation` | 81 行 SKILL，Agent 撰写 | 验收驱动骨架 + Agent 撰写 + 用例门禁 | ✅ 已对齐（见 §2） |
| ③ `code-review` | SKILL + Agent | 待对照 | ⬜ 未开始 |
| ④ `completeness-review` | SKILL + Agent | 确定性分析器（存在历史失败用例） | ⬜ 未开始 |
| ⑤ `ui-automation` | SKILL + 编译器 + Harness | 内化编译与执行链 | ⬜ 未开始 |

## §1 工具① 对照结论

同输入（4 个 Axure 页面、91 条 claim）下的差异与修复：

| 问题 | 旧项目 | 修复前新项目 | 当前新项目 |
|---|---|---|---|
| 语义归纳 | Agent 按 180 行契约撰写 | `semantic_assets._summary()` 模板拼接，背景硬编码 | Agent 撰写，代码只产证据包与骨架 |
| 事实层完整性 | Agent 直接读归一化文本 | `_line_is_noise` 丢弃标题行，漏 11 条业务语句 | 标题层级按普通文本提取，claim 91 条 |
| 结论可追溯 | claim evidence | 无锚定机制 | 结论行 claim 锚定率 1.0（55/55） |
| 门禁 | 章节 + 证据门禁 | 模板自己生成自己过检 | 5 阻断 + 3 告警，draft/锚定/碎片/编造 ID 全部拦 |

产出对照：旧项目报告 110 行、25 条验收（4 个 REQ）；新项目报告 94 行、25 条验收（4 个资产）、55 条锚定结论。

## §2 工具② 对照结论

用例数量与密度（同一份 PRD 的同一批验收）：

| 指标 | 旧项目 | 新项目 | 判断 |
|---|---|---|---|
| 用例数 | 25 | 26 | ✅ 持平 |
| 功能/异常/边界/回归 | 16/5/4/0 | 15/5/5/1 | ✅ 四类齐全且多回归 |
| 负向+边界占比 | 36% | 38% | ✅ |
| 平均步骤 | 2.8 | 2.4 | ⚠️ 略低 |
| 平均断言 | 1.9 | 1.8 | ✅ 持平 |
| 平均前置条件 | 1.0 | 1.4 | ✅ |
| 汇总文档 | 554 行 | 709 行 | ✅ |
| 严格 schema | 25/25 通过 | 5 类不符（A 方案设计取舍） | ⚠️ 由门禁承接 |

已修复的差距：

1. 生成器不读验收 → 改为按 `acceptance` 逐条产骨架，25 条验收 → 25 条用例 1:1。
2. `expectedResult` 是 claim 拼接 → 门禁 `testcase_claim_dump` 阻断。
3. 空 `steps`/`expected` 可过检 → 门禁 `testcase_draft_residue` 阻断。
4. 用例动作不可编译（`open`/`call`）→ 门禁 `testcase_step_vocabulary` 阻断，按编译契约枚举校验。
5. 跨资产生成时用例 ID 撞车 → ID 加入资产短码，并新增 `testcase_duplicate_id` 阻断。
6. 缺前置条件、汇总过薄 → 骨架含 `preconditions` 字段，门禁告警；汇总补"用例详情"章节（门禁校验该章节存在）。

未闭合项：平均步骤数 2.4 vs 2.8。属颗粒度差异，不为凑指标填充步骤。

## §3 下一步

1. 工具④ `completeness-review`：先修历史失败用例（`tests/unit/test_completeness_analyzer.py`），再与旧项目 `4-code-completeness/SKILL.md` 做同输入对照。
2. 工具③ `code-review`：用同一仓库同一分支对做 A/B。
3. 工具⑤ `ui-automation`：需可访问站点，先做离线编译层对照，真实执行另记。
