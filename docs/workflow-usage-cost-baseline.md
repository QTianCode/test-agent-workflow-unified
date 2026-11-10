# Workflow 使用成本基线（离线口径）

> 本文记录的是**实测**数字，不是估算。任何未实测的指标一律写 `null` 并说明原因——
> 把估算值当基线，比没有基线更糟：它会让后续优化失去可比性。

## 测量环境

| 项 | 值 |
|---|---|
| 模式 | `offline`（不联网、不启动浏览器、不需要 CDP / API Key / MCP） |
| 需求样本 | `workflow demo --offline` 生成的 Demo 需求（REQ-900 / 2 条 TC） |
| 平台 | Windows / Python 3.10.11 / PowerShell |
| 测量日期 | 2026-09-11 |
| 复现方式 | 见文末「如何复现」 |

## 基线

```yaml
baseline:
  # 从零到"确认安装可用"：doctor + demo --offline
  firstRunCommandsToVerifyInstall: 2

  # 从零跑通完整离线闭环（含两次人工审核）
  # run → approve → resume → approve → resume
  firstRunCommandsToFullOfflineLoop: 5

  # 离线闭环不需要改任何配置项（没有 config.yaml 也能跑）
  firstConfigSteps: 0

  # 从"源文件缺失导致阻断"恢复到继续推进所需命令数
  # run 阻断(exit 3) → 补上 source/ → resume
  recoveryCommands: 1

  # 重复运行：输入未变化时被复用的阶段（executed 为空）
  repeatedRunReusedStages:
    - source_check
    - prd_analysis
    - testcase_generation
    - compile
  repeatedRunExecutedStages: []

  # 计数口径（这两个数必须分开，否则"执行成本"与"复用收益"无法同时统计）
  # attempts   = 真正执行/观测过该阶段的次数；复用与跳过都不计入
  # reuseCount = 被复用的次数
  perStageFirstRunAttempts: 1      # 真实执行过的离线阶段，attempts 都是 1
  perStageReuseIncrement: 1        # 每次复跑，reuseCount +1 而 attempts 不变

  # 理解一次运行的结论所需打开的文件数：DELIVERY.md 一份即可
  # （其索引了全部资产；`workflow status --json` 可替代）
  humanOpenedFiles: 1

  # 未实测：需要真实 UI 执行才有失败样本
  unknownFailureRatio: null

evidence:
  mode: offline
  measuredAt: "2026-09-11"
  offlineAvailableModes: [offline, text, validate]
  unavailableCapabilities: [prd_fetch, vision, ui_automation]
  limitations:
    - 未包含真实 MCP / Harness / 浏览器执行成本
    - 未包含真实页面上的 locator、URL、assertion 行为
    - unknownFailureRatio 需要真实 UI 执行样本，本次未测
    - 样本是 Demo 规模（1 需求 / 2 用例），不代表大型需求的耗时
```

## 与目标的关系

| 目标 | 基线现状 |
|---|---|
| 降低上手成本 | 2 条命令确认安装可用；离线闭环 5 条命令，**0 项配置** |
| 降低日常操作成本 | 重复运行 `executed` 为空，4 个阶段全部复用 |
| 降低排障成本 | 阻断错误自带 code + 影响 + 建议动作；恢复只需 1 条 `resume` |
| 降低重复运行成本 | 输入未变即复用；只改一处只重跑受影响阶段及其下游 |

> 计数口径曾经是错的：单次执行被记成 2 次（`RUNNING` 与 `PASSED` 各加一次）、复用被记成执行、
> 连"什么都没做"的跳过也记了一次。那时的 `attempts` 既不能当成本基数，也不能当审计依据。
> 现在 `attempts` 只统计真实推进，复用单独记 `reuseCount`，并有不变量测试守着。

## 明确未达成 / 未测量的部分

- **真实 UI 执行成本**：链路已接入（MCP 装配工作区 → `dry_run_flow` 预检 → `start_flow`
  执行 → 结果自动回写 COV），但**本基线未在真实站点上跑过**，因此没有可信的耗时数字。
  离线模式下外部阶段记为 `skipped(offline_mode)`；未配置能力时记为
  `blocked(UI_AUTO_AGENT_NOT_CONFIGURED)`。**两种情况都不会写成 `passed`。**
- **真实资产回归耗时**：`REQ-022/023/025` 依赖本地生成、不入库的目录，
  需 `WORKFLOW_REAL_ASSETS=1` 才运行，未纳入本基线。
- **`prd_analysis` / `testcase_generation` 的耗时**：它们是 SKILL 驱动（Agent/人工完成），
  编排器只观测产物，因此没有可测的"执行耗时"。

## 如何复现

```powershell
# 1) 确认安装可用（2 条命令）
python -m workflow doctor --json | ConvertFrom-Json
python -m workflow demo --offline --json | ConvertFrom-Json

# 2) 完整离线闭环（5 条命令；用临时副本，避免污染仓库里的 demo/）
$T = "$env:TEMP\wf-baseline"
python -m workflow demo --offline --output $T
python -m workflow run        $T --offline --json   # exit 4（等待需求审核）
python -m workflow approve    $T --stage prd_analysis --json
python -m workflow resume     $T --offline --json   # exit 4（等待用例审核）
python -m workflow approve    $T --stage testcase_generation --json
python -m workflow resume     $T --offline --json   # exit 0（compile 执行，外部阶段 skipped）

# 3) 重复运行应全部复用
python -m workflow resume $T --offline --json       # executed = []
```

自动化验证见 `workflow/tests/test_integration.py`（17 项，覆盖闭环、幂等、局部重跑、
不联网、不写真实资产、JSON 纯净性）。
