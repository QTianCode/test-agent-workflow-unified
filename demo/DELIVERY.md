# 示例：订单查询 — 交付总览（离线 Demo）

> 由 `python -m workflow demo --offline` 生成。**不联网、不启动浏览器、不需要 API Key。**
> 其中的执行结果是**模拟**的，不代表真实站点的行为。

## 1. 结论速览

- 本地离线阶段：`not_started`（未开始）
- 真实 UI 执行：`not-executed`（未执行）
- COV 回写：`not-executed`（未执行）
- 整体状态：`not_started`（未开始）

> `partial` 不是失败，也不代表真实 UI 验证成功：它表示**本地离线阶段已完成，外部阶段有意跳过**。
>
> 本目录是离线 Demo：产物已生成，但**尚未运行编排**（运行状态为未开始）。
> 下文「执行结果」来自模拟，不代表真实执行。

## 2. 运行概况

- 需求 ID：`REQ-900`
- 运行状态：`not_started`
- 当前阶段：`—`
- runId：`—`

## 3. 阶段状态

尚无阶段记录（该需求还没跑过 `workflow run`）。

## 4. 审核记录

暂无审核记录。

## 5. 失败与阻断

无。

## 6. 待重新审核

无。所有已审核阶段的产物指纹均与批准时一致。

## 7. 下一步

```powershell
workflow run .
```

原因：该需求尚未开始编排

## 8. 产物索引

共 12 个产物文件。

### 原始输入（`source/`）

- `source/order-query.html`
- `source/prd.pages.yaml`
- `source/prototype/order-query.svg`

### 需求与页面元素（`requirement/`）

- `requirement/REQ-900-订单查询-需求分析汇总.md`
- `requirement/REQ-900-订单查询.yaml`
- `requirement/UI-900-订单查询页面.yaml`

### 测试用例（`testcases/`）

- `testcases/TC-9001-按手机号查询订单.yaml`
- `testcases/TC-9002-手机号格式非法时提示.yaml`

### 自动化 case（`automation/`）

- `automation/case-tc-9001.yaml`
- `automation/case-tc-9002.yaml`
- `automation/compile-report.yaml`

### 覆盖矩阵（`coverage/`）

- `coverage/COV-900-订单查询覆盖矩阵.yaml`

## 9. 执行结果

> 以下为**离线模拟**结果，用于演示链路，不代表真实执行。

| 用例 | case | 状态 | 归因 | runId |
|---|---|---|---|---|
| `TC-9001` | `tc-9001` | `passed` | — | `RUN-DEMO-OFFLINE-1` |
| `TC-9002` | `tc-9002` | `passed` | — | `RUN-DEMO-OFFLINE-1` |

## 10. 风险与覆盖

> **有 TC ≠ 已验证。** 四类覆盖分开显示：数量覆盖说明「写了用例」，风险覆盖说明「高风险场景真有用例」，已执行覆盖说明「真的跑过」。

| 覆盖维度 | 值 | 明细 |
|---|---|---|
| 需求覆盖 | 100.0% | 1 个 REQ 资产中有 TC 的占比 |
| 高风险覆盖 | 0.0% | 0/0 个高风险信号被用例覆盖 |
| 已自动化覆盖 | 100.0% | 2/2 个 TC 已编译出 case |
| 已执行覆盖 | 100.0% | 2/2 个 TC 出现在覆盖矩阵中 |
| 负向+边界占比 | 50.0% | 1/2，下限 20% |

> 判据：需求覆盖=有 TC 的 REQ 资产占比；高风险覆盖=高风险信号中「存在用例，其 reqId 命中该信号资产且用例文本含信号关键词」的占比（**文本级弱判据，可能漏判**）；已自动化覆盖=已编译出 case 的 TC 占比；已执行覆盖=出现在 COV 里的 TC 占比

以下指标**算不出来**（不填 0，免得被当成「测过了」）：

- `acceptanceCoverage`：真实 TC 没有 derivedFrom 字段，无法把用例映射回 acceptance 条目
- `branchCoverage`：用例与分支之间没有结构化关联字段，无法判定分支是否被覆盖

## 11. 链路与 ID 约定

```text
source/prd.pages.yaml + source/order-query.html
  → requirement/（REQ-900 需求 / UI-900 页面元素）
  → testcases/（TC-9001 正向 / TC-9002 异常）
  → automation/compile-report.yaml（编译报告）
  → automation/case-*.yaml（case.v1，由 5-ui-automation/compiler 生成）
  → coverage/（COV-900 覆盖矩阵，模拟执行结果）
```

Demo 使用预留的 **9xx 数字区间**（`REQ-900`/`TC-9001`）：四个资产 schema 都把 ID 约束为 `^(REQ|UI|TC|COV)-[0-9]+$`，带字母段的 ID 无法通过校验；9xx 与真实业务序列（001–026 / TC-0xxxx）结构上不可能碰撞。

---

在本目录（`DELIVERY.md` 所在目录）执行：

```powershell
python validate.py --req-dir .        # schema + 交付质量硬门禁
python -m workflow status .           # 查看编排状态与下一步
python -m workflow run . --offline    # 走一遍状态编排（会写入 manifest 运行状态）
```
