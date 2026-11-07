import type { BenchmarkTask } from "../types.js";

export const task05DropdownFormFill: BenchmarkTask = {
  id: "05-dropdown-form-fill",
  name: "Dropdown Select + Form Fill",
  stage: "M1",
  description: "在下拉框选值、填写多个字段、提交表单、验证确认页",
  fixtureUrl: "http://localhost:3000/fixtures/signup.html",
  initialState: "注册表单，含 country 下拉、name/email input、一个 submit",
  goal: "选 country=China，填 name=Test User / email=test@example.com，提交后看到 'Registration complete'",
  success: {
    description: "提交后显示注册完成",
    assertions: [
      { kind: "url", expected: "http://localhost:3000/signup/done" },
      {
        kind: "text",
        locator: { kind: "role", role: "heading" },
        expected: "Registration complete",
      },
    ],
  },
};
