import type { BenchmarkTask } from "../types.js";

export const task07AssertStateChange: BenchmarkTask = {
  id: "07-assert-state-change",
  name: "Assert Page State Change",
  stage: "M1",
  description: "点击 toggle 按钮切换状态，用 assert 验证状态变化",
  fixtureUrl: "http://localhost:3000/fixtures/toggle.html",
  initialState: "页面有一个 toggle 按钮，当前 OFF；旁边有一个 status 文本显示 'OFF'",
  goal: "点击 toggle 切到 ON，验证 status 文本变成 'ON'；再点一次切回 OFF",
  success: {
    description: "最终 status 显示 OFF（两次切换后）",
    assertions: [
      {
        kind: "text",
        locator: { kind: "role", role: "status" },
        expected: "OFF",
      },
    ],
  },
};
