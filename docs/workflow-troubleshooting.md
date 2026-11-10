# `workflow` 故障排查

> 目标：让人**不打开任何原始报告**就能判断问题类型、知道该敲什么命令。
> 所有错误码、影响说明与建议动作均取自 `app/workflow/compat/errors.py` 的 `ERROR_CATALOG`，
> 有回归测试保证不漂移。
>
> 本文件只讲**出了事怎么办**。命令用法、参数与 JSON 字段见
> [`workflow-cli-reference.md`](workflow-cli-reference.md)（完整退出码表也在那边维护唯一一份）。

---

## 1. 三步定位

```powershell
python -m workflow doctor                # 1. 环境到底缺什么（必需 vs 可选）
python -m workflow status <REQ_DIR>      # 2. 卡在哪一步、下一步该干什么
python -m workflow <命令> ... --json     # 3. 拿到稳定 code，交 CI 或做精确处理
```

**先看退出码再看细节**：`2` 是参数写错了（什么都没执行），`3` 是环境/配置阻断（本地产物完好），
`1` 是阶段真的失败了，`4` 是**在等你审核**（不是错误）。`0` 是成功。

```powershell
$r = python -m workflow run requirements/REQ-023-user-lock-order-gpt5-6 --offline --json | ConvertFrom-Json
if (-not $r.ok) { $r.error.code; $r.error.impact; $r.error.suggestedActions; $r.error.resumeFrom }
```

## 2. 环境与配置类（退出码 `3`，本地产物未被破坏）

### `CDP_NOT_AVAILABLE`

- **影响**：浏览器远程调试不可用，**PRD 抓取被阻断**；其余阶段不受影响。
- **降级路径**：没有已抓取的 PRD 时无法替代；若 `source/` 已有产物，直接跳过抓取继续。
- **修复**：在 `chrome://inspect/#remote-debugging` 勾选 *Allow remote debugging*，或在
  `config.yaml` 的 `prdFetch.browser` 改用本机可用的浏览器。
- **恢复**：`python -m workflow doctor` 确认通过，再 `python -m workflow resume <REQ_DIR>`。

### `VISION_NOT_CONFIGURED`

- **影响**：未配置视觉模型，原型图视觉理解**降级为文本驱动**（不是失败，是能力降级）。
- **降级路径**：继续用文本 PRD 生成 REQ/UI；相关 UI 资产需标注 `待核对原图`。
- **修复**：在 `config.yaml` 的 `vision` 段填 `apiKey`，或设置 `DASHSCOPE_API_KEY` 环境变量。
- **恢复**：`python -m workflow resume <REQ_DIR>`（可用 `rerun --stage compile` 只重跑下游）。

### `MCP_CALL_FAILED`

- **影响**：MCP 调用失败，**UI 能力不可用**；本地产物未被破坏。
- **降级路径**：`--offline` 完成到 `compile`；UI 阶段记为 `skipped`，**不会伪造为成功**。
- **修复**：确认 MCP server 已启动——默认使用本仓库内化 Harness
  （`app/ui_automation/packages/mcp-server/dist/src/index.js`，用 `install.ps1`/`install.sh` 构建）；
  只有改用外部 `ui-auto-agent` 时才需要检查 `config.yaml` 的 `uiAutoAgent.mode` / `workspaceRoot`。
- **恢复**：`python -m workflow doctor` → `python -m workflow rerun <REQ_DIR> --failed`。

### `OUTPUT_NOT_WRITABLE`

- **影响**：输出目录不可写，产物无法落盘；**已有产物未被修改**。
- **降级路径**：改用 `--output` 指定可写目录（仅 `demo` 支持）。
- **修复**：检查目录权限 / 去掉只读属性 / 换目录。常见于产物被编辑器或网盘客户端占用。
- **恢复**：重跑同一命令。写入是原子的，不会留下半截文件。

### 其余环境类（同属退出码 `3`）

| 错误码 | 影响 | 修复 |
|---|---|---|
| `PYTHON_DEPENDENCY_MISSING` | 校验与编译不可用 | `pip install -r requirements.txt` |
| `NODE_NOT_FOUND` | MCP server 与 PRD 抓取不可用；离线阶段不受影响 | 安装 Node.js ≥ 22 |
| `CONFIG_NOT_FOUND` | 依赖外部能力的阶段无法读配置 | `python -m workflow init` |
| `CONFIG_INVALID` | 相关外部能力被阻断，离线阶段仍可执行 | 对照 `config.example.yaml` 检查字段 |
| `REQUIREMENTS_ROOT_INVALID` | 无法创建/读取需求产物 | 确认 `config.yaml` 的 `requirementsRoot` |
| `BROWSER_NOT_LOGGED_IN` | 抓取会得到无权限页面 | 在默认浏览器登录目标站点后重试 |
| `UI_AUTO_AGENT_NOT_CONFIGURED` | UI 执行不可用；可停在 `compile` | 在 `config.yaml` 填 `uiAutoAgent` |
| `UI_VISUAL_CONFIRMATION_REQUIRED` | 有 case 停在视觉定位待人工确认（`visual_required`）；**不是失败**，也不能自动确认 | `get_visual_request` 看待确认信息；人工确认后 `workflow resume <REQ_DIR>` |
| `UI_EXECUTION_NOT_AVAILABLE` | **保留码**：真实执行链路已接入，新运行不会再出现；保留只为让旧 manifest 仍可解析 | 无需处理；`workflow report <REQ_DIR>` 看待当前状态 |
| `AGENT_STAGE_REQUIRED` | 该阶段没有确定性实现，需由 Agent/人工按 SKILL 完成 | 查看对应工具目录的 `SKILL.md`；`workflow status <REQ_DIR>` 看缺哪些产物 |
| `NOT_IMPLEMENTED` | **保留码**：当前 12 个命令全部已实现，它只在将来新增命令、尚未实现时出现 | 查看计划文档确认该命令属于哪个里程碑 |

### 参数类（退出码 `2`，什么都没执行）

| 错误码 | 影响 | 修复 |
|---|---|---|
| `INVALID_ARGUMENT` | 参数不合法，未执行任何阶段，也没产生任何产物 | 看 `details.usage`；`workflow --help` |
| `OUTPUT_NOT_FOUND` | 工具输出索引包含不存在或越界路径，运行未关闭 | 先生成承接目录内的产物，再执行 `workflow tool finish` |
| `UNKNOWN_COMMAND` | 命令不存在 | `details.available` 列出全部可用命令 |
| `REQ_DIR_NOT_FOUND` | 指定的需求目录不存在 | 确认 `REQ_DIR` 拼写；`workflow status <REQ_DIR>` |

这类错误**不改动任何产物**，修好参数直接重跑即可，不需要 `resume`。

## 3. 阶段失败类（退出码 `1`）

### `CASE_COMPILE_FAILED`

- **影响**：**该条**用例无法执行；其他用例不受影响。
- **降级路径**：修复前可先跑其余用例；`needsReview` 的用例交 Harness 的 AI 定位，不算失败。
- **修复**：按报错里的 `testcaseId` 与字段路径修正 TC 的 `locator` / `step`；
  **不要**为了通过而伪造 `css`/`xpath` 选择器——静态 case 装不下 `nl`，编译器会如实拒绝。
- **恢复**：`python -m workflow compile <REQ_DIR>` 或 `python -m workflow rerun <REQ_DIR> --stage compile`。

### 其余阶段失败

| 错误码 | 影响 | 修复 / 恢复 |
|---|---|---|
| `SOURCE_MISSING` | 需求分析无法保真完成，下游用例不可信 | 补齐 `source/`；重跑 `app/prd_analysis/prd_fetch.py`；`resume` |
| `ASSET_SCHEMA_INVALID` | 下游工具不能安全消费该资产 | `python validate.py <asset.yaml>`；改资产；`resume` |
| `MANIFEST_INVALID` | 运行状态与资产索引不可信 | 从备份或产物重建 `manifest.yaml`；`workflow status` 复核 |
| `PRD_NORMALIZE_FAILED` | 事实层不可用，无法生成 REQ/UI | 检查 `source/prd` 镜像完整性；重跑 `prd_normalize.py` |
| `VISION_RESPONSE_INVALID` | 识图结果不可采信 | 重试识别；或改用文本驱动并在 UI- 标注 `待核原图` |
| `UI_RUN_FAILED` | UI 执行失败，**需按归因决定是否重试** | 见下一节 |

## 4. UI 执行失败：按归因排查

**先看归因，再决定动作**——否则容易出现"重跑十遍仍失败"或"把站点故障当成用例 bug 去改"。
归因写在 `DELIVERY.md` 的「失败归因」章节与 COV 的 `results[].attribution`，
口径与内化 Harness 的 `run-archive.v2` 报告**完全一致**（外部 `ui-auto-agent` 接入时口径相同）。

| 归因 | 含义 | 该找谁修 |
|---|---|---|
| `assertion` | 断言不符 | 可能是真 bug，也可能是断言过严 → **先复现再定** |
| `site` | 站点问题 | 等站点/环境恢复，**不是产品缺陷** |
| `locator` | 定位失效 | 改自动化用例的定位写法 |
| `harness` | 工具缺陷 | 修驱动或工具链 |
| `cancelled` | 已取消 | 外部中断，**不计入质量统计** |
| `unknown` | 未分类 | 证据不足 → 先补证据再定论 |

### `ELEMENT_NOT_FOUND`（harness 侧错误码是 `NOT_FOUND`）

注意：它**不是** `workflow` 的错误码，而是 Harness 报出来的失败码，归到 `locator`。

- **影响**：该步骤找不到目标元素，用例在此中断。
- **降级路径**：`NOT_FOUND` 会触发 Harness 的视觉兜底与 AI 定位；静态 case 里的 `nl` 定位
  由 Harness 解析——所以**不要**因为一次定位失败就写死 `xpath`。
- **修复**：看 `failedStep` 与 `evidence`（截图/快照路径）确认页面结构是否变化；
  修 TC 的 locator。
- **恢复**：`python -m workflow rerun <REQ_DIR> --failed`。

### `FRAME_CONTENT_UNAVAILABLE`

- **影响**：跨域 iframe 内容取不到，步骤定位失败（归到 `locator`）。
- **降级路径**：Harness 会重试该瞬时错误码；仍失败则记为本归因，**不要**据此判断"元素不存在"。
- **修复**：确认 iframe 是否跨域/延迟注入；必要时改为先进 frame 再定位。
- **恢复**：`python -m workflow rerun <REQ_DIR> --failed`。

### `unknown` 该怎么处理

`unknown` **不代表"未知错误"**，而是「现有结构化证据不足以判定该找谁修」。
报告会同时给出 `missingEvidence`，例如：

- 步骤错误码（`steps[].error.code` / `failureSummary.code`）
- `handoff` 结构（`lastSuccessfulStepId` / `locator.state`）
- 证据引用（截图 / 快照 / diagnostics 路径）
- 网络摘要（HTTP 状态码；**当前 harness 只提供 `net::ERR_*` 失败串**，没有 HTTP 状态码）

先补证据再定论。**不要**把 `unknown` 当成"可以忽略"——它是一条待处理项。

### 重试的归属

重试由 **Harness** 负责（`maxAttemptsPerStep: 3`，只重试瞬时错误码；`NOT_FOUND` 被**有意排除**，
因为它要触发视觉兜底）。`workflow` 只**记录**已发生的重试，不实现第二套策略。

所以：

- 报告里的 `retry.attemptCount` 是**真实执行次数**（= 失败尝试数 + 1）；
- 看到"重试 2 次"不等于"跑了 2 次"；
- 想改重试策略要改 Harness，改 `workflow` 没有用。

## 5. 审核与状态

### 一直返回退出码 `4`

这不是错误，是**在等人审核**。看 `approvalsNeeded`：

```powershell
python -m workflow status <REQ_DIR> --json | ConvertFrom-Json | Select-Object -ExpandProperty approvalsNeeded
```

批准后 `python -m workflow resume <REQ_DIR>`。CI 里想跳过人工，用 `--auto-approve`
（**来源会记入 manifest**，不会伪装成人工批准）。

### 批准了又变成 `needsReapproval`

产物指纹变了 —— 这是设计如此：审核**绑定产物版本**，产物一变旧批准立即失效。
`needsReapproval` 的取值：

| 取值 | 含义 | 处理 |
|---|---|---|
| `missing` | 该门禁阶段还没审核过 | `approve` |
| `rejected` | 被驳回且未重新通过 | 按 `reason` 修改后重新 `run`/`resume` |
| `stale` | 产物已变，旧批准失效 | 复核产物后重新 `approve` |
| `unbound` | 旧 manifest 的无指纹批准 | 重新 `approve`（无法证明版本一致） |
| `unverified` | **取不到当前产物指纹**，无法确认版本 | 确认产物是否被删除或路径变更 |

## 6. 五个常见误读

1. **`run.status = partial` 不是失败**：表示「本地离线阶段已完成，外部阶段有意跳过」。
   `DELIVERY.md` 会固定显示四行结论（本地离线阶段 / 真实 UI 执行 / COV 回写 / 整体状态），
   只有 `ui_automation` 真的 `passed` 才算真实执行过。
2. **`attempts` 与 `reuseCount` 是两件事**：前者是真正推进过的次数（复用与跳过不计入），
   后者是复用次数。混在一起会同时污染成本基线与审计记录。
3. **`skipped` 不是 `failed`**：离线模式下的外部阶段是有意跳过，`rerun --failed` 不会重跑它们。
4. **有 TC ≠ 已验证**：`DELIVERY.md` 的「风险与覆盖」把数量覆盖、风险覆盖、已执行覆盖和豁免
   **分开显示**；算不出来的指标写"算不出来 + 原因"，**不填 0**（填 0 会被读成"测过了"）。
5. **报告可复现**：`DELIVERY.md` 不含时间戳与机器路径，同一目录重复生成逐字节相同。
   如果它变了，说明**产物真的变了**，不是环境差异。

## 7. 真实 UI 执行：接了什么、还没验证什么

执行链路**已接入**：`ui_automation` 会经 MCP 装配工作区 → `dry_run_flow` 预检 → `start_flow` 执行，
并把结果**自动**回写成覆盖矩阵（`coverage/COV-*.yaml`），随后 `coverage` 阶段观测它。
但**尚未在真实站点上跑过一次**——所以现在只能确认"链路可达、契约一致"，
不能宣称"真实执行已验证"。诚实的边界：

| 能确认 | 不能确认 |
|---|---|
| 离线状态机可用（`run`/`approve`/`resume`/`rerun` 全链路） | **真实站点执行尚未验证**：需要本机 MCP + 可达站点 + 有效账号 |
| `TC → case.v1` 编译契约与外部 Harness 一致 | 真实执行的稳定性、耗时与视觉兜底触发率（未测量） |
| 门禁与 schema 校验可用（含真实资产回归） | 真实环境下失败归因的准确率（归档验证 ≠ 在线验证） |
| **失败归因映射已在真实归档上验证一致**（见下） | — |
| 报告、风险覆盖的计算与渲染；COV 自动回写 | — |

### 归因映射的真实数据验证

`app/workflow/compat/attribution.py` 的错误码→归因映射已用真实 Harness 归档交叉验证：

```powershell
python -m pytest -q tests/workflow/test_real_harness_archive.py
```

做法：读 Harness `reports/` 下的 `run-archive.v2` 归档（`manifest.json` +
`evidence/analysis.json` + `evidence/attempt-NNN/report.json`；归档根可用环境变量
`UI_AUTO_AGENT_REPORTS` 指向），经
`attribution.cov_entry_from_archive()` 转成 COV 条目，断言**本地算出的归因等于 harness
自己写在报告里的归因**。实测在 23 个真实失败归档上全部一致，覆盖 `locator` / `assertion` /
`site` / `harness` 四类。

真实数据还暴露了一个 fixture 覆盖不到的形态：**`attribution: harness` 的归档没有 `failedStep`**
——harness 级故障发生在步骤之外（驱动/会话层），此时"断在哪一步"这个问题本身不成立。
所以报告不会硬编一个失败步骤，也不会因此丢掉归因。

> 这验证的是**转换与归因的正确性**，不是自动化链路。从"harness 报告 → COV"这段是纯转换，
> 接 MCP 适配器时要调用的就是它；但"调用 MCP 拿到报告"这一步仍未实现。

真实 UI 执行需要可访问的站点与已配置的外部能力；`python -m workflow doctor` 会明确告诉你
当前哪些能力可用。
