import { startFixtureServer } from "@ui-auto-agent/fixtures";
import { createContext } from "@ui-auto-agent/mcp-server";
import { aggregate, type RunMetrics, type TaskAggregate } from "./metrics.js";
import { runScriptedTask, TASKS } from "./agents/scripted.js";
import { writeBenchmarkReport } from "./report.js";

/**
 * 基准运行器 — 设计文档 §13
 * 编排：起 fixtures server + mcp-server context → 跑 7 个 M1 任务（scripted）→ 采集指标。
 * 服务端不调模型（§2）；scripted 是确定性参考 agent，真实 LLM agent 由外部客户端跑。
 */

export interface BenchmarkOptions {
  /** 每个任务的运行次数（§13 要求 N≥20；M1 验证先跑 1） */
  runs?: number;
  /** fixtures 端口 */
  port?: number;
  /** 可选 JSON 报告输出路径 */
  reportFile?: string;
  /** 可选任务筛选；未传时运行全部任务 */
  taskIds?: string[];
}

export interface BenchmarkReport {
  aggregates: TaskAggregate[];
  /** 是否所有任务全部成功（M1 出口标准：7 个任务跑通） */
  allPassed: boolean;
}

export async function runBenchmarks(
  options: BenchmarkOptions = {},
): Promise<BenchmarkReport> {
  const runs = options.runs ?? 20;
  const port = options.port ?? 3000;

  // 基准 fixture 跑在 localhost，需显式放行（安全策略 §11）
  process.env.URL_ALLOWLIST = "localhost";

  const fixture = await startFixtureServer(port);
  const { ctx, driver } = createContext();

  const aggregates: TaskAggregate[] = [];
  try {
    const selectedTasks = options.taskIds === undefined ? TASKS : TASKS.filter((task) => options.taskIds!.includes(task.id));
    for (const task of selectedTasks) {
      const runResults: RunMetrics[] = [];
      for (let i = 0; i < runs; i++) {
        runResults.push(await runScriptedTask(task, ctx));
      }
      aggregates.push(aggregate(task.id, runResults));
    }
  } finally {
    await driver.dispose();
    await fixture.close();
  }

  const allPassed = aggregates.every((a) => a.successRate === 1);
  const report = { aggregates, allPassed };
  if (options.reportFile !== undefined) {
    await writeBenchmarkReport(report, options.reportFile);
  }
  return report;
}
