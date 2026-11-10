# `requirements/` 需求工作区规则

本目录是**所有业务产物的唯一根目录**。代码、Agent 规则、测试代码都不放在这里。

## 一个需求一个目录

```text
requirements/REQ-20261110-order_lock/
```

- 新建需求由系统生成 `REQ-YYYYMMDD-名称`（`名称` 是用户给的 suffix，如 `order_lock`）；
  用户不自己指定完整 `REQ-*` ID。
- 目录名只允许 `[A-Za-z0-9-]`。
- 没有需求归属的临时运行放在 `requirements/RUN-<runId>-<用途>/`。

## 固定子目录

| 子目录 | 放什么 | 谁写 |
|---|---|---|
| `source/` | 原始 PRD、原型图、仓库引用（`prd/`、`prototype/`、`references/`） | 人工放入 |
| `requirement/` | 需求与页面元素资产 + 需求分析汇总；`.draft/` 是证据包与骨架，**不是交付物** | 工具① |
| `testcase/` | 测试用例资产 + 测试设计汇总 | 工具② |
| `review/` | 代码评审、完成度评审资产与汇总 | 工具③④ |
| `automation/` | 编译出的 `case-*.yaml`、`compile-report.yaml`、执行产物 | 工具⑤ |
| `coverage/` | 覆盖矩阵 | 工具⑤ |
| `runs/tools/<tool>/<toolRunId>/` | 工具级运行记录与 `REPORT.md` | 全部工具 |
| `runs/workflows/<workflowRunId>/` | 流程级运行记录与报告 | 编排层 |
| `manifest.yaml` | 资产索引（`assets`）+ 可选运行字段 | 各工具与编排层 |

## manifest.yaml

它永远是**需求资产索引**，运行层只在其上追加可选字段 `run` / `stages` / `approvals` /
`failures` / `history`：

- 旧 manifest 没有这些字段是正常的，**不要迁移、不要重编号、不要补写**；
- 写状态时**不得删除任何既有字段**（含不认识的字段）；
- 每个工具写完资产必须把路径登记进 `assets`，否则 `workflow status`、`workflow report`
  和 `DELIVERY.md` 看不到该产物；
- 阶段判定只用 `inputHash` 与 `outputHash` 两个指纹；两者都没变才算 `reusable`；
- 审核有效性绑定 `outputHash`：产物一变旧批准即失效；
- **密钥永不进入指纹，也不写进日志。**

## 旧格式资产

历史目录（`testcases/`、`impact/`，以及 `TC-`/`IMP-`/`REV-`/`COV-` 前缀）继续可读、可校验：

```powershell
python validate.py --req-dir requirements/<REQ>
python -m workflow migrate requirements/<REQ>
```

迁移只做格式归一，不改业务内容；迁移前请先提交一次 Git，便于对比。
