# PRD Semantic Analysis Integration Design

## Goal

让统一项目的工具一在保留 `asset-req-*` / `asset-ui-*` 格式和证据链的同时，接入旧项目的业务语义拆解能力，生成更完整的需求、验收、风险、异常和待确认分析。

## Scope

- 只改工具一的语义资产生成层及其测试。
- 不改变 Axure/Yuque 抓取链路。
- 不改变统一项目的 `ToolRun`、需求目录和报告格式。
- 不生成测试用例，不自动推进工具二。

## Architecture

`source/prd/*.facts.yaml` 与归一化 Markdown 继续作为唯一事实输入。新增语义分析阶段在事实抽取之后运行：

1. 事实索引：按页面、主题关键词和业务实体归并 claim。
2. 业务主题拆解：生成履约状态、赔偿/金额、取消违约金等 `asset-req-*` 需求资产。
3. 页面语义整理：生成带业务名称、类型和 evidence 的 `asset-ui-*` 页面元素资产。
4. 分析补充：从明确证据生成验收条件、正常/异常/边界场景、风险和待确认项。
5. 汇总报告：分别标识事实、语义归纳、推断和待确认内容。

## Output Contract

保留现有 ID 前缀和文件布局：

- `requirement/asset-req-*.yaml`
- `requirement/asset-ui-*.yaml`
- `requirement/需求分析汇总.md`

需求资产可增加以下结构化字段：

- `scenarios`
- `risk`
- `analysis`
- `openQuestions`

所有新增业务结论必须能通过 claim ID 或 evidence 回溯到源页面。日期、金额和比例示例不得自动升级为固定规则；无法确认的规则必须进入 `openQuestions`。

## Compatibility

- 现有事实 claim、页面元素、`analysisStatus` 和 `ToolRun` 保持兼容。
- 下游工具继续消费 `asset-req-*` / `asset-ui-*`。
- 旧项目的 `REQ-038` 等编号不直接写入新资产，必要时作为 `legacyMapping` 元数据保存。

## Error Handling

- 无法归并主题时保留通用需求资产，不丢弃事实。
- 只有事实没有足够证据时，验收和场景标记为待 Agent 审核。
- 视觉图片没有视觉模型结果时，继续保留 `visual_required`，不根据图片猜测业务规则。

## Testing

测试覆盖：

- 业务主题拆解为多个需求资产；
- 状态流转、金额/责任分支和取消场景的证据保留；
- 异常、边界、风险和待确认项生成；
- 页面元素从原始文本升级为语义名称且不丢失 evidence；
- 原有 asset 格式和 ToolRun 报告兼容。
