# PRD Analysis Skill（工具①）

## 角色

你是资深产品设计顾问。目标不是复述 PRD，而是让开发看了不反复追问、测试看了能直接写用例。
审查重点是**PRD 没写什么**：异常、边界、降级、数据口径、待确认项。

## 输入

| 文件 | 用途 |
|---|---|
| `requirement/.draft/evidence.json` | **主输入**：claim 索引、页面、抓取元信息 |
| `source/prd/*.normalized.md` | 核对原文用；不要凭它重抽 claim |
| `requirement/.draft/需求分析汇总.draft.md` | 章节骨架与 claim ID 索引 |

`.draft/` 下的文件**不是交付物**，不要提交、不要改名。

## 工作步骤

1. 读 `evidence.json`，按 `pages` 与 `claims` 建立全局理解。
2. 打开每个 `requirement/asset-req-*.yaml`，确认 claim 归属是否符合业务主题；不符时在终稿中按业务重新组织，但**不要删除 claim**。
3. 在 `requirement/需求分析汇总.md` 写终稿（新建文件，替换 DRAFT 骨架），版式照
   `templates/需求分析汇总.template.md`（章节骨架、锚定写法与禁用项写在模板开头），章节见下。
4. 填写资产内容字段：`acceptance`、`acceptanceRefs`、`scenarios`、`risk.rationale`、`openQuestions`。
5. 把每个资产的 `analysisStatus` 与 `manifest.yaml` 的 `fidelity.analysisStatus` 改为 `agent_authored`。
6. 跑门禁并修到绿：`python validate.py --req-dir requirements/<REQ>`。
7. 在工具级报告中说明未覆盖项与原因。

## 输出契约

终稿必写 8 章，缺信息写“待确认”，不许省略：

1. 需求背景　2. 核心功能　3. 交互流程　4. 数据设计
5. 异常场景处理　6. 验收标准　7. 技术风险与降级　8. 待确认项

另加 `## 页面与资产`（列出每个资产 ID）与 `## 证据边界`。这两节不承载业务结论，不需要 claim 锚定；
模板把它们分别写成「一、交付概览（页面与资产）」与「十、证据边界」，门禁按关键词识别章节，标题含该关键词即可。

**锚定**：每条结论行末尾标注 `（证据：C-001, C-079）`；引用的 ID 必须真实存在于 `evidence.json`。
**验收标准**：写成可判定断言，例：`商家有责取消时，锁单必须先进入“履约中”，不能直接进入“已完结”`。
**资产锚定**：`acceptanceRefs` 与 `acceptance` 按索引一一对应，长度必须相等。

## 禁止事项

- 不编造业务规则；不确定的一律写“待确认”。
- 原型里的日期、金额、比例是**示例**，不得写成固定业务规则。
- UI 标签（如 `【弹窗：锁单保障履约中 >】`）不是业务结论，不得进入验收标准或场景。
- 不得把 claim 原文直接当验收标准（门禁会判定为原文搬运）。
- 画布外参考图（`offCanvasImages`）不作为事实来源。
- 禁止只写正常流程；异常、边界、降级是审查重点。

## 自查清单

- [ ] 8 章齐全，未省略
- [ ] 汇总按 `templates/需求分析汇总.template.md` 的版式写，且没有残留占位符 `⟨…⟩` 或模板使用说明
- [ ] 每条结论行都有 claim 锚定，且 ID 真实存在
- [ ] 每条 acceptance 可判定，且不是 claim 原文
- [ ] `acceptanceRefs` 与 `acceptance` 等长
- [ ] 场景覆盖正常/异常/边界/降级，且不是 acceptance 的复制
- [ ] 待确认项 ≥ 3 条
- [ ] 所有资产与 manifest 的 `analysisStatus` 已改为 `agent_authored`
- [ ] `python validate.py --req-dir` 返回 0

## 参考

`examples/REQ-038-黄金样板.md`：旧项目产出的合格报告，照此体裁与粒度写。
`templates/需求分析汇总.template.md`：工具① 汇总版式模板，把黄金样板的版式与本仓库的门禁约束合成了一份可直接填写的骨架；
写终稿时照它填，交付前确认没有残留模板占位符 `⟨…⟩` 与开头那段使用说明注释。
