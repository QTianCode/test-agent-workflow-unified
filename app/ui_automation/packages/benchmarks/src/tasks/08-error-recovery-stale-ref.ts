import type { BenchmarkTask } from "../types.js";

export const task08ErrorRecoveryStaleRef: BenchmarkTask = {
  id: "08-error-recovery-stale-ref",
  name: "Error Recovery (STALE_REF)",
  stage: "M1",
  description: "agent 在操作中途遇到 STALE_REF（页面被 JS 重新渲染），需重新 snapshot 后继续完成任务",
  fixtureUrl: "http://localhost:3000/fixtures/re-render.html",
  initialState: "表单页，点击 'refresh' 按钮会整体重渲染 DOM（ref 会失效）；表单仍可提交",
  goal: "点 refresh 触发重渲染，然后重新 snapshot，填写表单并提交，看到成功",
  success: {
    description: "表单提交成功",
    assertions: [
      {
        kind: "text",
        locator: { kind: "role", role: "status" },
        expected: "Submitted",
      },
    ],
  },
};
