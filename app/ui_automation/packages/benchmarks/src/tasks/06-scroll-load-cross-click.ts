import type { BenchmarkTask } from "../types.js";

export const task06ScrollLoadCrossClick: BenchmarkTask = {
  id: "06-scroll-load-cross-click",
  name: "Scroll Load + Cross-screen Click",
  stage: "M1",
  description: "滚动加载更多项，点击视口外的按钮，验证结果",
  fixtureUrl: "http://localhost:3000/fixtures/infinite-list.html",
  initialState: "无限滚动列表，初始 20 条，滚动到底部加载更多；底部有一个 'Load All' 按钮",
  goal: "滚动到底部触发加载，再点击 'Load All'，验证列表超过 20 条",
  success: {
    description: "列表项数 > 20",
    assertions: [
      {
        kind: "text",
        locator: { kind: "role", role: "status" },
        expected: "All items loaded",
      },
    ],
  },
};
