# UI Automation Skill

工具 5：将测试用例编译为自动化 case，调用内部 Harness 执行并回写覆盖结果。

- 可独立调用，可直接输入已有 testcase 或 case；
- 默认调用项目内 UI Harness，不依赖外部源码目录；
- MCP 仅作为可选兼容适配层；
- 没有浏览器或测试环境时必须明确标记 `blocked` 或 `skipped`；
- 不得把编译成功、fixture 执行或离线模拟报告成真实站点通过。
