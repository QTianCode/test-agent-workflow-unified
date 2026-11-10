# PRD 分析：证据包 + Agent 终稿分层设计（工具①）

- 日期：2026-11-10
- 范围：工具①（`prd-analysis`）的语义分析层、产物契约与质量门禁
- 状态：待实施
- 取代：`docs/superpowers/plans/2026-11-10-prd-semantic-analysis-plan.md`（该计划把语义分析实现为 `semantic_assets.py` 内的确定性关键词规则，是本设计要修掉的问题来源）

## 1. 背景

同一份语雀 Axure PRD（锁单履约状态与赔偿）在两个项目里跑出质量差距明显的结果：

| | 旧项目 `auto-test-agent-workflow` | 新项目 `test-agent-workflow-unified` |
|---|---|---|
| 需求资产 | 4 份，含可判定验收标准 | 3 份，`acceptance` 是 claim 原文 |
| 汇总报告 | 业务归纳：状态流转链、金额口径表、异常边界表、7 条待确认 | 事实罗列：claim 逐条堆叠 |
| 需求背景 | 由 PRD 归纳 | `semantic_assets.py:486-496` 硬编码锁单文案 |

**输入完全一致**：两侧 `source/prd/*.facts.yaml` 同长度（1507 行）、`claims: []`、连画布外图片注释都逐字相同；`fact_model.py`、`prd_gate.py` 函数名与行号对齐。差异全部产生在下游综合层。

根因有四处：

1. **调用链没有 Agent 环节**。`app/workflow/service.py:65-91` 只要存在 `source/prd.pages.yaml` 就直接调用 `build_semantic_assets()` 返回，整条路径无模型推理，返回值却标注 `needs_agent_review`。
2. **报告正文由模板拼接**。`semantic_assets.py:455-546` 的 `_summary()`：背景与核心功能为硬编码；交互流程由 `" -> ".join()` 把含状态关键词的任意文本首尾相接（`:502`），UI 标签因此混入状态机；场景矩阵按关键词把 claim 分入四类（`:507-518`），正常规则被误判为异常场景。
3. **结论层直接复用原文**。`_acceptance_from_claims()`（`:290-301`）把 claim 文本原样提升为验收标准，`【弹窗：锁单保障履约中 >】` 这类 UI 标签因而成为"验收标准"。
4. **Agent 契约被抽空**。旧 `1-prd-analysis/SKILL.md` 180 行（角色定位、8 章输出契约、图片事实协议、禁止事项、交付自查）；新 `agent/skills/prd-analysis/SKILL.md` 仅 9 行 bullet。

**门禁为什么没拦住**：新资产使用 `asset-` 前缀，走 `schemas/asset.schema.json`（`additionalProperties: true`，仅要求 4 个字段），`acceptance: []` 合法；`requirement.schema.json` 的 `acceptance.minItems: 1` 从未生效。`prd_gate._asset_fact_items()` 把 acceptance 映射为 `evidence: []`，只触发 advisory。模板总能生成全部章节名，`summary_chapters` 也恒过。旧项目同一份门禁有效，是因为报告由 Agent 撰写。

### 1.1 事实层漏句（实施期发现的第五个根因）

`fact_model._line_is_noise()` 原先把所有 `#` 开头的行判为噪声丢弃。该 PRD 有 11 条实质业务语句写在标题层级里，全部丢失——包括 `写在前面` 的整段需求描述与 `完结详情总览` 的状态机步骤：

```
## 1、商家有责取消/未按时送达，先进入“履约中”状态
## 2、申诉完成或申诉期结束后，写入“已完结”状态和具体的完结详情
## 3、对应完结详情，触发打款
```

后果是证据包里这些句子没有 claim ID。Agent 即使按 SKILL 核对归一化原文后写进终稿，也会因无法锚定而拉低 `anchoring_coverage`；不写则丢掉状态机。**Agent 写作无法弥补事实层漏句**，因此这是必须先修的独立缺陷。

修正方式：`_strip_markdown_heading()` 剥掉前导 `#` 后按普通文本提取，空标题与分隔行仍作噪声丢弃。真实 PRD 上 claim 数 82 → 91。

## 2. 目标与非目标

**目标**

1. 语义归纳由 Agent（LLM）完成，代码只负责证据装配与确定性校验。
2. 代码产出与 Agent 产出物理隔离，模板产物不可能被误当交付物。
3. 团队场景一致：同一 PRD 由不同人、不同会话产出，质量由契约 + 门禁收敛，而非依赖临场发挥。
4. 所有业务结论可追溯到 claim，且引用的 claim ID 真实存在。
5. CI 门禁只阻断确定性项，语义判断项仅告警。

**非目标**

- 不在项目内配置或调用任何模型（无新增 `analysis` 配置段；`vision` 段维持可选）。
- 不改动抓取与归一化链路（`prd_fetch.py`、`prd_normalize.py`）。
- 事实抽取保持既有行为，**唯一例外**是 §1.1 的标题行漏句修正：标题层级按普通文本提取，其余抽取规则不动。
- 不生成测试用例，不自动推进工具②。
- 不重构工具②的生成逻辑（其 `generator.py:33` 同样存在 claim 原文直填 `expectedResult` 的问题，另行处理）。

## 3. 架构

```
source/prd/*.normalized.md + *.facts.yaml        （已有，不变）
        │
        ├── fact_model.extract_claims()          （已有，不变）
        ▼
evidence_pack.build()                            纯函数：无网络、无模型、无业务结论
        │
        ├── requirement/.draft/evidence.json     证据索引，Agent 主输入
        ├── requirement/.draft/需求分析汇总.draft.md   章节骨架，标 DRAFT
        └── requirement/asset-req-*.yaml         外壳，内容字段置空，analysisStatus=draft
        │
        ▼  Agent 按 SKILL.md 工作
requirement/需求分析汇总.md                       唯一终稿（Agent 撰写）
requirement/asset-req-*.yaml                      内容字段由 Agent 填写
        │
        ▼
validate.py --req-dir  →  app/prd_analysis/prd_gate.py   （本地自查与 CI 同一份代码）
        │
        ├── 0  通过
        └── 1  阻断
```

状态机（`manifest.fidelity.analysisStatus` 与每个 requirement 资产的 `analysisStatus` 同步）：

```
draft ──Agent 填完并自查通过──> agent_authored ──CI 门禁通过──> validated
legacy_baseline    迁移前存量目录，新规则仅告警（见 §6.4）
```

组件边界：

| 单元 | 职责 | 输入 | 输出 | 禁止 |
|---|---|---|---|---|
| `app/prd_analysis/evidence_pack.py`（新增） | 装配证据索引与 DRAFT 骨架 | `req_dir`（只读 `source/`） | `requirement/.draft/evidence.json`、`requirement/.draft/需求分析汇总.draft.md` | 不写任何业务结论、不引用未在 claims 中出现的内容 |
| `app/prd_analysis/semantic_assets.py`（收缩） | 生成资产外壳与 claim 归属 | 同上 | `requirement/asset-{req,ui}-*.yaml` | 不生成 `acceptance`/`scenarios`/`summary`/`risk.rationale`/`openQuestions` 的文案 |
| `app/prd_analysis/prd_gate.py`（扩展） | 判定 Agent 产出是否合格 | 全部产物 | `{status, metrics, issues, advisories}` | 不生成、不修补内容 |
| `agent/skills/prd-analysis/SKILL.md`（重写） | 定义 Agent 的角色、步骤与输出契约 | 证据包 | 终稿与资产内容 | 不得省略章节、不得编造规则 |

模块间只通过文件交换数据，三个 Python 单元均可单测。

## 4. 产物契约

### 4.1 `requirement/.draft/evidence.json`

由代码生成，Agent 只读。目的：让 Agent 不必通读 1507 行 `facts.yaml`，降低"读不完就开始编"的动机。

```json
{
  "reqId": "REQ-20261110-lock_order_test",
  "generatedAt": "2026-11-10T12:00:00+08:00",
  "factsHash": "sha256:...",
  "fetchStats": {"pages": 4, "claims": 58, "images": 3, "offCanvasImages": 1,
                 "indexUrl": "https://axure.nlark.com/...", "fetchedAt": "2026-11-10T11:17:01+08:00"},
  "pages": [{"title": "c端", "claimCount": 38, "imageRefs": ["..."], "offCanvasImages": ["..."]}],
  "claims": [
    {"id": "C-002", "text": "…", "page": "c端", "classification": "fact",
     "quotes": [{"page": "c端", "source": "source/prd/c端.normalized.md", "quote": "…"}]}
  ],
  "conflicts": []
}
```

- `fetchStats` 的字段以 `source/prd.pages.yaml` 实际记录为限（`pages`、`claims`、`images`、`offCanvasImages`、`indexUrl`、`fetchedAt`）。旧项目报告里的"113 个资源、5 个失败、missing_html_refs"在本项目没有任何地方记录，不编造这些数字。
- `factsHash` 为该需求 `source/` 内容哈希，用作重跑缓存键。
- 该文件纳入 `.gitignore`（瞬态、可重建）；门禁不得依赖其存在。

### 4.2 `requirement/.draft/需求分析汇总.draft.md`

只有章节标题、每节的归纳提示、可用 claim ID 索引。**不含任何业务文案**。硬编码文案全部删除。

必须位于 `.draft/` 子目录：`prd_gate._summary_text()` 用 `requirement_dir.glob("*.md")`（非递归），放在子目录才不会污染终稿的章节检查。

### 4.3 资产外壳

保持现有 `asset-req-*` / `asset-ui-*` 的 ID 与结构，`claims` 归属沿用现有分组。内容字段置空：

```yaml
id: asset-req-fulfillment-status
type: requirement
requirementId: REQ-...
title: 履约中状态与锁单履约生命周期
source: {...}
claims: [...]            # 保留，供工具②与门禁使用
acceptance: []           # 由 Agent 填写
acceptanceRefs: []       # 与 acceptance 按索引对齐，见 §4.4
scenarios: []
risk: {…}                # 四维与 rationale 由 Agent 补
openQuestions: []
analysisStatus: draft
pendingAgent: ["acceptance", "scenarios", "summary", "risk.rationale", "openQuestions"]
```

`title` 与 `id` 的主题划分仍由代码给出（词表见 `TOPIC_SPECS`），但词表缺失的主题不得吞掉 claim：无法归入任何主题的 claim 进入兜底资产 `asset-req-general`，并在 `pendingAgent` 标注需 Agent 重新划分。

**状态推进**：`analysisStatus` 由 Agent 负责推进。Agent 填完内容并按 §4.4 补齐锚定后，必须把该资产与 `manifest.fidelity.analysisStatus` 一并改为 `agent_authored`。门禁对 `draft` 一律阻断——代码不会代 Agent 改这个字段。

### 4.4 锚定格式

- 终稿正文：结论行末尾附 `（证据：C-002, C-079）`。
- 资产内：`acceptanceRefs: [["C-002","C-079"], ["C-014"]]`，与 `acceptance` 按索引一一对应。
- `acceptance` 字符串保持干净，不内嵌 ID，避免污染工具②读取的 `expectedResult`。

claim ID 格式固定为 `C-\d{3,}`（`fact_model._claim_id()`）。

### 4.5 终稿章节

沿用旧项目推荐章节，缺信息写"待确认"而非省略：

1. 需求背景　2. 核心功能　3. 交互流程　4. 数据设计　5. 异常场景处理
6. 验收标准　7. 技术风险与降级　8. 待确认项

另加 `## 页面与资产`、`## 证据边界` 两节（现有门禁的 `summary_completeness` 需要资产 ID 出现在终稿中）。

## 5. 门禁规则

`prd_gate.evaluate_quality()` 新增检查，遵循"确定性阻断、语义告警"。

### 5.1 阻断项

| kind | 判据 | 说明 |
|---|---|---|
| `draft_residue` | 终稿 `.md` 不存在；或含 `DRAFT`/`TODO`/`待 Agent`；或任一 requirement 资产 `analysisStatus: draft` | 物理事实 |
| `acceptance_empty` | requirement 资产 `acceptance` 为空数组 | 补 `requirement.schema.json` 未生效的约束 |
| `anchoring_coverage` | 终稿结论行命中 claim ID 的比例 < `anchoringThreshold`（默认 0.8） | 结论行定义见下 |
| `unknown_claim_ref` | 终稿或 `acceptanceRefs` 引用了 `_fact_claims(req_dir)` 中不存在的 ID | 防编造证据 |
| `anchor_arity` | `acceptanceRefs` 存在时长度不等于 `acceptance` 长度 | 索引对不齐会让锚定形同虚设 |
| `fragment_in_conclusion` | acceptance/scenarios 条目命中碎片特征 | 见下 |

**结论行**：按行扫描，跳过代码块（``` 围栏内）、`#` 标题行、表格分隔行（`|---`）、空行，以及 `页面与资产`／`证据边界`／`可用 claim ID` 这三个记账章节（这些行不承载业务结论，要求锚定只会诱导编造 ID）；以 `- `、`* ` 或 `|` 开头的行为结论行。

**碎片特征**（任一命中即阻断）：

- 长度 ≤ 6 字符；
- 含 `【` 或 `》`；
- 以 `\d{4}\.\d{2}\.\d{2}` 开头且无判定动词；
- 不含判定/动作词：`应|必须|不得|需|展示|进入|生成|触发|校验|返回|禁止|仅`。

**指纹校验**：`acceptance` 条目与同一资产内任一 claim 的 `text` 完全相同时，记为"原文搬运"计入 `fragment_in_conclusion`。

### 5.2 告警项（不阻断）

| kind | 判据 |
|---|---|
| `summary_chapters` | 现有项，保留 |
| `scenario_balance` | 某场景类型 0 条；或某条场景文本与任一 acceptance 完全相同（说明只搬运未归纳） |
| `open_questions_thin` | `openQuestions` 少于 `minOpenQuestions`（默认 3） |
| `evidence_advisory` | 现有项，保留 |

### 5.3 配置

`config.yaml` 新增：

```yaml
qualityGate:
  anchoringThreshold: 0.8
  minOpenQuestions: 3
  claimIdPattern: 'C-\d{3,}'   # 行内抽取用，不加首尾锚定
```

缺省值写在代码内，配置仅覆盖；`config.example.yaml` 同步。

### 5.4 存量目录降级

**判定方式**：只有资产 `analysisStatus` 属于新写作流程状态机（`draft`／`agent_authored`／`validated`）时才算 Agent 目录；空值、以及迁移期遗留的 `needs_agent_review` 一律判为 legacy。不写入任何标记字段，存量文件保持原样。

legacy 目录跳过 §5.1 新增项，降级为 advisory。用途：

- CI 不因存量产物变红；
- 三个存量目录保留为**反例样本库**，单元测试直接把它们的真实碎片（`【弹窗：锁单保障履约中 >】`、`履约中`）喂给碎片规则，断言必须触发。

## 6. 错误处理与降级

| 情形 | 行为 |
|---|---|
| `source/prd.pages.yaml` 缺失 | 保持现有行为：要求用户先抓取，不生成空资产 |
| 缺 `evidence.json` 但产物齐全 | 门禁不依赖该文件；仅缺锚定所需 claim 时，锚定检查改用 `_fact_claims()` 从 `source/` 重抽 |
| Agent 只写了终稿、未填资产 | `draft_residue` 阻断 |
| 资产已填、终稿缺失 | `draft_residue` 阻断（终稿是主要交付件） |
| 工具②在 `draft` 状态下被调用 | `run_testcase_generation` 直接抛错并提示先完成工具① |
| 无 `vision` 配置 | 沿用 `visual_required` 降级，不影响语义分析 |
| claim 无法归入任何主题 | 进入 `asset-req-general`，不丢弃 |

## 7. 兼容性与迁移

- 现有三个需求目录（`requirements/order_lock`、`REQ-20261110-lock_order_test`、`REQ-20261108-yuque-test`）**保留不动**：不改内容、不加标记字段。门禁按 §5.4 的"无 `analysisStatus`"规则自动识别为 legacy。
- `ToolRun`、`manifest.yaml`、`runs/` 结构不变；`service.run_prd_analysis` 仍产出 `awaiting_review`，但额外产出 DRAFT 与 `draft` 状态。
- 下游工具②继续消费 `claims`（list of dict）与 `acceptance`（list of str），字段语义不变；`acceptanceRefs` 为新增可选字段，工具②忽略。
- 旧资产（无 `analysisStatus`）按 legacy 处理，不迁移、不改 ID。

## 8. 测试策略

**单元**

1. `evidence_pack`：claims 全部进入且 ID 稳定；`factsHash` 随 `source/` 变化而变；不产生业务结论（断言输出中不含 acceptance 类文案）。
2. 门禁五条阻断项各一反例；`legacy_baseline` 目录同样输入下只出 advisory。
3. 碎片规则用现存真实碎片做参数化用例。
4. `unknown_claim_ref`：构造引用 `C-999` 的终稿，断言阻断。

**集成**

1. 黄金样板对比：重跑溯源的同一语雀 PRD，Agent 写终稿后 `python validate.py --req-dir` 返回 0。
2. 硬事实断言（少量、只断言不可替代的业务事实）：终稿必须命中「申诉期」「先进入履约中」「30%」「100%」「24 小时」「1-3 个工作日」，且这些行均带 claim 锚定。
3. 反例回归：对改造前存量报告跑门禁，断言 `fragment_in_conclusion` 与 `anchoring_coverage` 均触发。

**CI**

`python validate.py --req-dir requirements/<REQ>`，退出码即门禁结论；本地与 CI 同一份代码，不另写检查。

## 9. 验收标准

1. 同一 PRD 重跑后，终稿不再出现 UI 标签充当结论、日期示例充当固定规则、硬编码业务背景。
2. 人工按五维对比旧项目报告：章节完整、状态机正确、金额口径、异常边界、待确认项——五项均不低于旧报告。
3. 门禁对存量反例报告为红，对新终稿为绿。
4. 全套 pytest 通过；`git diff --check` 干净。
5. 三个存量目录内容未被修改。

## 10. 风险与未决

| 风险 | 应对 |
|---|---|
| Agent 写得敷衍（只改几个字仍不达语义质量） | 锚定率 + 指纹校验只能拦住搬运式敷衍；语义质量仍靠 golden 样板 few-shot 与人工评审。`open_questions_thin` 是弱信号，不作为唯一依据。 |
| 不同会话措辞差异导致 diff 噪音 | 接受；锚定与章节结构由门禁固定，措辞不作约束 |
| `TOPIC_SPECS` 词表仍偏锁单场景 | 兜底资产 `asset-req-general` 保证不丢 claim；主题划分可由 Agent 在终稿中重述 |
| 三种场景分类仍为关键词规则 | 暂由代码给初值、Agent 可覆写；不据此设阻断 |
| 碎片规则对"极短但合法"的断言可能误报 | 契约要求验收标准写成完整判定句，短句本就该改写；不放宽门禁，只在报错信息里提示改写方式 |

**CI 接入点已定**：仓库当前没有任何 CI 配置。以 `python validate.py --req-dir requirements/<REQ>` 为唯一门禁入口，实施时同步在 `README.md` 写明该命令与退出码语义；后续接入任意流水线只需调用这一条命令，不新增第二套检查逻辑。
