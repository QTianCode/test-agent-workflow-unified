import type { AssertionReq } from "@ui-auto-agent/driver-contract";

/** 基准任务的阶段标记 */
export type BenchmarkStage = "M1" | "M1.1" | "Web-v1";

/** 成功判定 — 用 assert 断言定义 */
export interface SuccessCriterion {
  description: string;
  assertions: AssertionReq[];
}

/** 基准任务规格 — 设计文档 §13 */
export interface BenchmarkTask {
  id: string;
  name: string;
  stage: BenchmarkStage;
  description: string;
  /** fixture 站点 URL 或本地 HTML 路径 */
  fixtureUrl: string;
  /** 初始页面状态描述 */
  initialState: string;
  /** 任务目标（自然语言，给 agent 看） */
  goal: string;
  /** 成功判定断言集 */
  success: SuccessCriterion;
}
