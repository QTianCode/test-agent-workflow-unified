# Migration Source Baseline

记录日期：2026-11-07（Asia/Shanghai）

## 1. Current workflow project

```text
Path:   D:\auto-test-agent-workflow
Branch: main
HEAD:   3ad19300e643c4ee9cb3d421fff0671d495356cf
Short:  3ad1930
```

当前工作区存在未提交修改，这些修改属于源项目，迁移时必须保留并作为迁移输入：

```text
 M 1-prd-analysis/SKILL.md
 M 1-prd-analysis/prd_fetch.py
 M 1-prd-analysis/prd_normalize.py
?? 1-prd-analysis/tests/test_offcanvas_images.py
```

源项目的迁移基线提交为 `3ad1930`，但实际迁移应以当前工作区文件为准，不能假设未提交修改已经包含在该提交中。

## 2. UI automation project

```text
Path:   D:\ui-auto-agent
Branch: master
HEAD:   f1bdf79d0cf2d00341c934665d0abf68301ad477
Short:  f1bdf79
```

当前工作区存在未跟踪内容：

```text
?? cases/test34-order-query-20260902/
?? docs/ROADMAP.md
```

该项目是 pnpm monorepo，根目录主要包含：

```text
packages/
├── agent-skill
├── automation-script
├── benchmarks
├── cli
├── driver-contract
├── fixtures
├── harness
├── locator-resolver
├── mcp-client
├── mcp-server
├── observability
├── security-policy
├── session-store
└── web-driver
```

与本次 UI 自动化内聚直接相关的核心包：

```text
driver-contract   # 动作、断言、locator、能力和错误契约
harness           # case 校验、流程执行、重试、报告和归因
web-driver        # Playwright 浏览器驱动
mcp-server        # MCP 协议适配和工具暴露
```

核心包的依赖还包括：

```text
automation-script
agent-skill
locator-resolver
observability
security-policy
session-store
fixtures
```

根 `package.json` 声明：

```text
Node.js >= 20
TypeScript 5.5
Vitest 2
Playwright 1.60.0
```

根目录未发现名为 `LICENSE`、`NOTICE` 或 `COPYING` 的标准许可证文件。迁移前必须进一步确认源码许可和可再分发边界；在确认前，新项目只记录来源，不把外部源码标记为已完成内置。

## 3. Source preservation rules

- 不在 `D:\auto-test-agent-workflow` 执行重置、清理、移动或覆盖。
- 不在 `D:\ui-auto-agent` 执行重置、清理、移动或覆盖。
- 不复制 `node_modules`、Python 缓存、运行报告、账号认证目录或本机配置密钥。
- 只迁移已确认属于项目能力的源代码、测试、schema、文档和锁文件。
- 外部项目的未跟踪业务案例和本机配置默认不作为迁移输入。
- 每个迁移切片都必须有源文件清单、目标文件清单和回归验证结果。
