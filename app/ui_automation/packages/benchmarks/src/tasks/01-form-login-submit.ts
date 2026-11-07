import type { BenchmarkTask } from "../types.js";

export const task01FormLoginSubmit: BenchmarkTask = {
  id: "01-form-login-submit",
  name: "Form Login + Submit",
  stage: "M1",
  description: "填写用户名密码、点击登录、验证跳转到首页",
  fixtureUrl: "http://localhost:3000/fixtures/login.html",
  initialState: "登录表单页，含 username/password 两个 input 和一个 submit button",
  goal: "用 demouser / demopass 登录，成功后页面显示 'Welcome, demouser'",
  success: {
    description: "页面显示欢迎消息，URL 跳转到 /home",
    assertions: [
      { kind: "url", expected: "http://localhost:3000/home" },
      {
        kind: "text",
        locator: { kind: "role", role: "heading", name: "Welcome" },
        expected: "Welcome, demouser",
      },
    ],
  },
};
