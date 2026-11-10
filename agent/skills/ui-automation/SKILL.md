# UI 自动化（工具⑤）

## 职责

输入测试用例，编译为 Harness 的 `case.v1`，执行后回写覆盖矩阵（`COV-`）与报告引用。

## 接入方式（关键）

Harness **已内化在本仓库**，不再通过外部 `ui-auto-agent` 路径或 MCP 配置接入：

- 契约源：`app/ui_automation/packages/driver-contract/src/`
- case schema 与静态校验：`app/ui_automation/packages/harness/src/{case-schema,dry-run}.ts`
- 定位与执行：`app/ui_automation/packages/{locator-resolver,web-driver,mcp-server}`
- 编译器：`app/ui_automation/compiler/`（纯离线 Python，不调模型、不写死选择器）

调用入口：`python -m workflow automate-ui --input <含 testcase 的 yaml>`，加 `--execute` 才走真实执行。

## 步骤

1. **testcase → case 编译**（确定性代码，纯离线）。`nl` target 不由编译器伪造——静态 case
   装不下 `nl`，编译器把它降级或直接判 `CASE_COMPILE_FAILED`，交还 Harness 的运行时定位能力。
2. **执行**（可选）：走内部 Harness MCP（`get_capabilities` → dry-run → 执行 → 读报告）。
3. **回写覆盖矩阵**：`coverage/COV-xxx.yaml`，`attribution` 复用 Harness 归因枚举。

## 编译契约（对外部契约逐条核对，非推测）

| 事实 | 契约来源（本仓库内） |
|---|---|
| 动作枚举 | `packages/driver-contract/src/actions.ts` → `ACTION_KINDS` |
| 断言枚举 | `packages/driver-contract/src/assertions.ts` → `AssertionKind` |
| 静态 case 可用 locator | `packages/driver-contract/src/locator.ts` → `CASE_LOCATOR_KINDS` |
| case.v1 结构 | `packages/harness/src/case-schema.ts` |
| 静态校验规则 | `packages/harness/src/dry-run.ts` |
| `target` → `locator` 归一化 | `packages/web-driver/src/harness-adapter.ts` |

### 已核对的常见误读（不要再踩）

- **`retry` 不是必填**。`RetryConfigSchema` 带 `.default({})`，zod 视为可选；编译器刻意**不写** `retry`，
  显式写死默认值等于把外部默认重试策略钉死在本仓库。
- **`css` / `xpath` 在真实契约里合法**。编译器拒绝它们是**本项目约定**（用例必须用语义 locator），
  不是契约差异，别当 bug 修。
- **`nl` 会被真实 dry-run 挡下（`ILLEGAL_LOCATOR`）**。因此"不把 `nl` 写进静态 case"是唯一正确做法，
  不是保守。

### 动作映射（输入别名 → case.v1）

| 输入动作 | case.v1 | 说明 |
|---|---|---|
| `navigate` | `navigate` | 必须是绝对 http(s) URL |
| `click` | `click` | |
| `type` / `fill` / `input` | `type` | 变量引用 `value: {kind: input, name: ...}` |
| `select` | `select` | `value: {kind: option, value: ...}` → `values: [...]` |
| `toggle` | `toggle` | `checked` 缺省 `true` |
| `wait` | `wait` | 语义 locator → `condition: {type: locator-visible}` |
| `clear` | `type` + `value: ""` | 契约无 `clear` |
| `upload` | `upload` | 需 `filePath` |
| `reload` / `back` / `forward` | `navigation_history` + `direction` | 是导航方向，不是独立动作 |

**硬失败**（`CASE_COMPILE_FAILED`）：未知动作、复合自然语言动作、缺 target、`css`/`xpath`、`drag`、
`scroll*`/`key_sequence` 缺契约字段。理由：少一个步骤会改变执行语义，让用例在错误位置显示"通过"
比编译失败危险得多。

### 断言映射

| 输入 kind | case.v1 | 说明 |
|---|---|---|
| `visible` / `exists` / `enabled` | 同名 + `expected: true` | |
| `hidden` / `disabled` | `visible` / `enabled` + `expected: false` | 语义等价，契约无 hidden |
| `text` / `value` / `url` | 同名 + `expected` | **必须显式给期望值** |
| `count` | — | 契约无计数能力 → 丢弃并记警告，不伪造近似断言 |

降级为 `needs-review`：断言缺期望值、`count` 断言、`nl` locator。`expectedResult` 是自然语言，
**只进人读报告，绝不用于推断机器断言期望值**。

### locator 策略

- 放行：`role` / `text` / `label`
- 拒绝：`css` / `xpath`（契约支持，本项目约定禁用）
- 不落盘：`nl`（`CASE_LOCATOR_KINDS` 排除，静态 case 装不下；必须由 Harness 在真实页面定位后回填）

### URL 校验强度

`urlsplit` 只看 scheme/netloc 不够：`http://foo bar/path` 在 Python 侧能过，harness 的
`z.string().url()` 判非法。编译器额外拒绝：空白与控制字符、非法主机名/端口、缺失主机、
编造域名（`.example` / `placeholder` / `your-`）、待确认或占位标记（如 `待确认-订单详情页`）。

### 命名与稳定性

- 文件名 `automation/case-<name>.yaml`，`<name>` 由 testcaseId 派生，**只允许 ASCII `[a-z0-9-]`**
  （不能用 `str.isalnum()`，它对中文返回 `True`）；无可用 ASCII 时退回稳定 hash；过长截断并附 hash。
- 同一 TC + 同一编译器版本 + 同一输入 → 逐字节相同输出（可重复、可 diff）。

### 编译报告

一次编译产出 `automation/compile-report.yaml`（`compile-report.v1`），含每 TC 的
`status` / `caseName` / `casePath` / `issues` / `failures`。case 自身的 `status`
只能说明"有问题"，报告才能回答"哪里有问题"。报告**不写时间戳、不写绝对路径**。

## 输出

| 分类 | 文件 | 说明 |
|---|---|---|
| `automation/` | `case-<name>.yaml` | 编译出的 `case.v1` |
| `automation/` | `compile-report.yaml` | 编译状态与问题清单 |
| `automation/execution/` | 执行产物 | 由内部 Harness 产生 |
| `coverage/` | `COV-xxx.yaml` | 覆盖矩阵，`results[].testcaseId` 关联用例 |
| `coverage/` | `COV-xxx-汇总.md` | 执行与覆盖主报告（人工优先阅读） |

## 输出契约

- 遵循 `schemas/coverage.schema.json`。
- `attribution` 复用 Harness 枚举：`locator` / `assertion` / `site` / `harness` / `cancelled` / `unknown`。
- 失败项尽量填齐 `failedStep` / `error` / `retry` / `evidence` / `environment` / `frame`，
  报告要能回答"该找谁修、断在哪一步"。
- 归因口径以 Harness 为准（`app/workflow/attribution.py` 镜像 `ATTRIBUTION_BY_CODE`）；
  证据冲突时降级 `unknown` 并写 `attributionConflicts`，不静默采信一侧。
- **脱敏强制**：URL query/hash、token、cookie、手机号、订单号、API Key 一律走
  `app/workflow/fingerprints.py` 的 `redact()`，不另起一套。
- 重试策略属于 Harness（本仓库只记录 `retry.owner = harness`，不实现第二套重试引擎）。

## 禁止事项

- 禁止伪造 selector 或猜 locator。
- 禁止把 `nl` 直接写进静态 case 充数。
- 禁止在无执行产物时声称"已验证"（门禁会拦）。
- 禁止把人类可读的"预期"当成机器断言期望值。

## 门禁红线（`automation_gate`）

阻断：有 case 却没编译报告；`status: ok` 却仍带问题或没有 `casePath`；声称已验证但无执行产物。
告警：需要实时定位的用例（`blocked`/`needs-review`）——这些不得计入已自动化覆盖。

## 契约一致性回归

改了编译器之后必须跑：

1. `packages/harness/tests/dry-run.test.ts` 与 `packages/mcp-server/tests/dry-run-tools.test.ts`（pnpm test）；
2. **契约校验脚本**（旧项目 `verify_against_harness.mjs` 的等价物）：

```bash
node app/ui_automation/tools/verify_against_harness.mjs <REQ>/automation/cases
```

它用本仓库内化的**真实** `parseCaseDefinition` + `dryRunCase` 校验产物：退出码 `0` 全部通过、
`1` 有失败、`2` Harness 未构建（明确跳过，不假装通过）。Harness 位置可用 `UI_HARNESS_DIST` 覆盖。

已核对的跨工具契约：编译器的用例 ID 约定为 `^TC-[0-9]+$` **或** `asset-tc-*`——工具② 产出的
`asset-tc-*` 属于后者，不再被判 `TESTCASE_ID_NOT_SCHEMA_CONFORMANT`。这条差异是真实踩到的：
修复前工具② 的每条用例都会被工具⑤ 标成 `needs-review`，导致自动化永远到不了 `ok`。
