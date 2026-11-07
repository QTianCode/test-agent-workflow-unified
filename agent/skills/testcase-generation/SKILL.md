# Testcase Generation Skill

工具 2：根据已有需求或独立输入生成测试用例。

- 可独立调用，不强制先执行工具 1；
- 必须覆盖正常、异常、边界和降级场景；
- 输出写入 `requirements/<REQ>/testcase/`；
- 生成后先形成工具级报告；
- 后续可被工具 4、5 通过资产 ID 和 `sourceToolRunId` 复用。
