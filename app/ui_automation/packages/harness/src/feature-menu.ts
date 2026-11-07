import type { CapabilitySet } from "./platform-contract.js";
import { VISION_SETUP_WARNING, type DoctorResult } from "./doctor.js";

export type FeatureId = "run_case" | "create_case" | "web_interaction" | "record_replay" | "batch_run" | "visual_recovery";

export type FeatureMenuInput = {
  environment: DoctorResult;
  capabilities: CapabilitySet;
  caseSummary: { templates: number; examples: number; cases: number };
  adapter: { recording: boolean; replay: boolean; batch: boolean; visualRecovery: boolean };
  vision: { builtInModelConfigured: boolean; hostAgentVisionAvailable?: boolean; reminder?: string };
};

export type HarnessFeatureMenu = {
  schemaVersion: "feature-menu.v1";
  status: DoctorResult["status"];
  summary: string;
  recommendedFeature?: FeatureId;
  features: Array<{ id: FeatureId; title: string; description: string; available: true; recommended?: boolean }>;
  limitations: string[];
  vision: FeatureMenuInput["vision"];
  caseSummary: FeatureMenuInput["caseSummary"];
  environment: DoctorResult;
};

const titles: Record<FeatureId, { title: string; description: string }> = {
  run_case: { title: "执行已有自动化 Case", description: "运行项目中的示例或业务 Case，并生成完整报告。" },
  create_case: { title: "创建新的自动化 Case", description: "从模板创建 Case，配置步骤、输入和成功断言。" },
  web_interaction: { title: "直接操作网页", description: "使用 snapshot、结构化定位、操作和断言完成 Web 任务。" },
  record_replay: { title: "录制并回放操作", description: "录制人工 Web 操作，生成版本化脚本并在新会话回放。" },
  batch_run: { title: "CSV 批量执行", description: "使用同一 Case 串行处理多组输入并生成批次报告。" },
  visual_recovery: { title: "恢复需要视觉判断的流程", description: "查看失败截图，提交目标位置并在确认后继续流程。" },
};

function add(features: HarnessFeatureMenu["features"], id: FeatureId, recommended: boolean): void {
  features.push({ id, ...titles[id], available: true, ...(recommended ? { recommended: true } : {}) });
}

export function buildFeatureMenu(input: FeatureMenuInput): HarnessFeatureMenu {
  const limitations: string[] = [];
  const hasCases = input.caseSummary.examples + input.caseSummary.cases > 0;
  const hasWebSession = input.capabilities.platform === "web";
  const features: HarnessFeatureMenu["features"] = [];

  if (input.environment.status !== "ready") {
    return {
      schemaVersion: "feature-menu.v1",
      status: input.environment.status,
      summary: "环境尚未就绪，请先处理预检报告中的缺失项。",
      features,
      limitations: input.environment.installCommands.length > 0 ? [...input.environment.installCommands.map((command) => `安装建议：${command}`)] : ["环境预检未通过"],
      vision: input.vision,
      caseSummary: input.caseSummary,
      environment: input.environment,
    };
  }

  if (hasCases) add(features, "run_case", true);
  else limitations.push("当前没有可执行的 Case 或示例");
  if (input.caseSummary.templates > 0) add(features, "create_case", false);
  if (hasWebSession) add(features, "web_interaction", !hasCases);
  else limitations.push("当前 Driver 不是 Web Driver");
  if (input.adapter.recording && input.adapter.replay) add(features, "record_replay", false);
  if (input.adapter.batch && hasCases) add(features, "batch_run", false);
  if (input.adapter.visualRecovery && input.capabilities.observations.includes("screenshot")) add(features, "visual_recovery", false);

  if (!input.capabilities.platform.includes("web")) limitations.push("当前仅支持 Web 自动化");
  if (!input.capabilities.actions.includes("click")) limitations.push("当前 Driver 不支持 click 操作");

  const vision = input.vision.reminder === undefined && !input.vision.builtInModelConfigured
    ? { ...input.vision, reminder: VISION_SETUP_WARNING }
    : input.vision;
  return {
    schemaVersion: "feature-menu.v1",
    status: "ready",
    summary: "环境检查已通过，当前项目支持 Web/Chromium 自动化。",
    ...(features[0] === undefined ? {} : { recommendedFeature: features.find((feature) => feature.recommended)?.id ?? features[0].id }),
    features,
    limitations,
    vision,
    caseSummary: input.caseSummary,
    environment: input.environment,
  };
}
