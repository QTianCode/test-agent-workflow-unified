import type { BenchmarkTask } from "../types.js";

export const task10CrossPageSwitch: BenchmarkTask = {
  id: "10-cross-page-switch", name: "Cross Page Switch", stage: "M1.1",
  description: "在两个 tab 独立操作并切换验证", fixtureUrl: "http://localhost:3000/fixtures/counter.html",
  initialState: "计数器页面", goal: "页面 A 计数 2，页面 B 计数 1，切回 A 仍为 2",
  success: { description: "A 页计数为 2", assertions: [{ kind: "text", locator: { kind: "role", role: "status" }, expected: "2" }] },
};
