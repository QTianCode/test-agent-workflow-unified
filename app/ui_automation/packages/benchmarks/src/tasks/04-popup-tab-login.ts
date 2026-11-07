import type { BenchmarkTask } from "../types.js";

export const task04PopupTabLogin: BenchmarkTask = {
  id: "04-popup-tab-login",
  name: "Popup / New Tab Login",
  stage: "M1.1",
  description: "点击登录打开新 tab，在新 tab 完成登录，切回原 tab 验证状态",
  fixtureUrl: "http://localhost:3000/fixtures/popup-login.html",
  initialState: "应用首页，'Login' 按钮点击后 window.open 新 tab 登录页",
  goal: "点 Login，在新 tab 输入凭据提交，切回原 tab 看到已登录",
  success: {
    description: "原 tab 显示已登录",
    assertions: [
      {
        kind: "text",
        locator: { kind: "role", role: "button", name: "Logout" },
        expected: "Logout",
      },
    ],
  },
};
