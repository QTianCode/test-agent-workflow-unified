# 工具②：验收驱动的用例生成层设计

- 日期：2026-11-10
- 范围：工具②（`testcase-generation`）的生成器、门禁与 SKILL 落地说明
- 状态：已实施

## 1. 背景

工具②的 `agent/skills/testcase-generation/SKILL.md` 与旧项目**逐字节相同**（81 行契约完整保留），但落地层有四处缺口：

| 缺口 | 证据 |
|---|---|
| 生成器是桩 | `generator.py:33` 的 `expectedResult` 直接把 claim 原文拼成一串，`steps: []`、`expected: []` |
| 不读验收标准 | `generator.py` 只消费 `claims`，完全忽略 `acceptance` |
| 严格 schema 被绕过 | 生成物 `id: asset-tc-*` 命中 `asset-` 前缀 → 走宽松的 `asset.schema.json`；`--schema testcase` 手工校验时 5 项全红（`schemaVersion` 缺失、`steps`/`expected` 空、id 不匹配、`type` 枚举错） |
| 用例不进任何门禁 | `validate.py:137` 只扫 `requirement/`，`testcase/` 从不校验 |
| 缺 few-shot | 旧项目有 `examples/testcase.example.yaml`（42 行），本项目没有 |
| 目录命名分歧 | SKILL 写 `testcases/`，代码写 `testcase/`，`AI_GUIDE.md` 写 `testcase/` |

## 2. 目标与非目标

**目标**

1. 一条验收标准至少产出一条用例，且用例可反查验收条目（解决 `risk.py:495` 记录的"TC 无法映射回 acceptance"）。
2. 生成器只出骨架，内容由 Agent 按 SKILL 撰写；骨架与终稿可区分。
3. 用专用门禁补回旧项目的红线（步骤/断言非空、逆否用例、负向+边界占比）。

**非目标**

- 不改工具④、⑤ 的消费方式。
- 不引入模型调用。
- 不迁移历史用例 ID，不重编号已有产物。

## 3. 决策：保留 `asset-tc-*` + `testcase/`

不回到旧项目的 `TC-xxx` + `testcases/`。理由：下游工具④/⑤ 已按 `asset-` 体系消费；改 ID 方案的代价大于收益。严格 schema 的约束改由专用门禁承担，与工具① 的做法一致。

## 4. 产物契约

**用例骨架**（代码产出，`testcase/*.yaml`）：

```yaml
id: asset-tc-<req>-001
type: testcase
requirementId: REQ-xxx
requirementAssetId: asset-req-xxx
title: <需求标题>-验收01
scenarioType: functional        # 初值，Agent 必须复核
priority: P1                    # 初值
expectedResult: ""              # Agent 填
steps: []                       # Agent 填
expected: []                    # Agent 填
acceptanceIndex: 0              # 对应验收条目下标
acceptanceText: <验收原文>
acceptanceRefs: [C-001, C-002]  # 该验收锚定的 claim
sourceClaimIds: [C-001, C-002]
analysisStatus: draft
pendingAgent: [scenarioType, priority, steps, expected, expectedResult]
```

需求无 `acceptance` 时（旧资产），回退为四个场景骨架并标注"需回工具① 补验收标准"。

**状态推进**：Agent 填完内容后必须把 `analysisStatus` 改为 `agent_authored`；代码不代改。

**汇总**：终稿 `testcase/测试用例设计汇总.md` 由 Agent 撰写；代码产出的骨架放在 `testcase/.draft/测试用例设计汇总.draft.md`，不交付。

## 5. 门禁规则

**阻断**

| kind | 判据 |
|---|---|
| `testcase_draft_residue` | `analysisStatus == draft`，或 `steps`／`expected`／`expectedResult` 任一为空 |
| `testcase_unmapped` | 缺 `acceptanceIndex`（或越界）、或 `acceptanceRefs` 为空 |
| `testcase_claim_dump` | `expectedResult` 中命中 ≥3 条 requirement claim 原文（判定为原文拼接，非可判定预期） |
| `testcase_negative_ratio` | （负向 + 边界）占比 < `testcaseNegativeRatio`（默认 0.2） |
| `testcase_limiting_inverse` | 验收标准含「仅/前置/满足/校验」等限定词，但整批用例没有一条负向用例 |
| `testcase_step_vocabulary` | 步骤 `action` 不在 `navigate/click/type/select/toggle/wait`，`navigate` 缺 `url`，`target`/`locator` 的 `kind` 不在语义 locator 集合，或断言 `kind` 不在 `visible/enabled/text/exists/value/url` |

**告警**

| kind | 判据 |
|---|---|
| `acceptance_coverage` | 已被用例覆盖的验收条目比例 < 1.0 |
| `testcase_summary_chapters` | 终稿汇总缺少 场景矩阵／覆盖统计／REQ→TC 追踪 章节 |

配置写入 `config.yaml` 的 `qualityGate.testcaseNegativeRatio`，缺省值写在代码内。

## 6. 测试与验收

- 单元：生成器按验收逐条产出、`acceptanceIndex` 正确、无验收时回退；门禁 5 条阻断 + 2 条告警各有反例。
- 集成：骨架 → Agent 填写 → `validate.py --req-dir` 由红转绿。
- 存量目录（无 `testcase/`）门禁自动跳过，不阻断。
