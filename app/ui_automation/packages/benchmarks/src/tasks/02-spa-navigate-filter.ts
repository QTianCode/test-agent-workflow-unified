import type { BenchmarkTask } from "../types.js";

export const task02SpaNavigateFilter: BenchmarkTask = {
  id: "02-spa-navigate-filter",
  name: "SPA Navigate + List Filter",
  stage: "M1",
  description: "在 SPA 中导航到列表页，输入筛选条件，验证列表项数量变化",
  fixtureUrl: "http://localhost:3000/fixtures/spa-list.html",
  initialState: "SPA 首页，顶部导航有 Products 链接，列表页含搜索框和 10 条产品",
  goal: "导航到 Products，在搜索框输入 'phone'，验证列表只剩 3 条",
  success: {
    description: "列表只显示 3 条包含 phone 的产品",
    assertions: [
      { kind: "url", expected: "http://localhost:3000/products" },
      {
        kind: "value",
        locator: { kind: "role", role: "textbox", name: "Search" },
        expected: "phone",
      },
    ],
  },
};
