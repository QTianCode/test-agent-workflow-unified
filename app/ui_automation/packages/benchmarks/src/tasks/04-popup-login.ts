import type { BenchmarkTask } from "../types.js";

export const task04PopupLogin: BenchmarkTask = {
  id: "04-popup-login", name: "Popup Login", stage: "M1.1",
  description: "在新 tab 完成登录并回到原页面", fixtureUrl: "http://localhost:3000/fixtures/popup-login.html",
  initialState: "Popup 登录按钮", goal: "新 tab 登录后原页面显示 Logout",
  success: { description: "原页面显示 Logout", assertions: [{ kind: "exists", locator: { kind: "role", role: "button", name: "Logout" }, expected: true }] },
};
