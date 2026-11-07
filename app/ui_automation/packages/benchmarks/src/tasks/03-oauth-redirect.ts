import type { BenchmarkTask } from "../types.js";

export const task03OauthRedirect: BenchmarkTask = {
  id: "03-oauth-redirect", name: "OAuth Redirect", stage: "M1.1",
  description: "完成 OAuth 授权跳转回调", fixtureUrl: "http://localhost:3000/fixtures/oauth-start.html",
  initialState: "OAuth 登录按钮", goal: "授权后进入 Dashboard 并显示 Logout",
  success: { description: "Dashboard + Logout", assertions: [
    { kind: "url", expected: "http://localhost:3000/dashboard" },
    { kind: "text", locator: { kind: "role", role: "heading", name: "Dashboard" }, expected: "Dashboard" },
    { kind: "exists", locator: { kind: "role", role: "button", name: "Logout" }, expected: true },
  ] },
};
