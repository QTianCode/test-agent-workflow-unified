/**
 * 主 Agent 模型的运行时探测。
 *
 * 目录名与报告里的 `models.agent` 记录「谁在驱动这次执行」。最可靠的来源是调用方
 * 显式传入；本模块只在调用方没传时,从运行环境里找一个**确定**的答案,找不到就返回
 * undefined（报告显示「未记录」、目录名用 `na`）。
 *
 * 刻意不做的事：
 * - 不猜。宁可留空,也不写一个可能错的模型名 —— 错的记录比没有记录更难排查。
 * - 不用客户端标识冒充模型。`AI_AGENT=claude-code_2-1-237_agent` 标识的是宿主程序
 *   （Claude Code 2.1.237）,不是模型;把它写进 models.agent 等于把工具版本谎称成模型。
 * - 不用「各档位默认模型」变量（ANTHROPIC_DEFAULT_SONNET_MODEL 等）。那些是配置项,
 *   声明的是「若选某档位则用哪个版本」,并不表示当次实际在跑哪一档。
 */

/** 显式声明当次模型的环境变量,按优先级排列。 */
const EXPLICIT_MODEL_VARS = [
  "UI_AUTO_AGENT_AGENT_MODEL",
  "ANTHROPIC_MODEL",
  "CLAUDE_MODEL",
] as const;

export type AgentModelSource = "explicit" | "environment";

export type DetectedAgentModel = {
  model: string;
  /** 来源标注,便于排查目录名为何是某个值。 */
  source: AgentModelSource;
  variable?: string;
};

/**
 * 探测主 Agent 模型。`explicit` 是调用方显式传值,优先级最高。
 * 返回 undefined 表示无法确定 —— 调用方应保持 models.agent 缺席,而非填入占位值。
 */
export function detectAgentModel(input: {
  explicit?: string;
  environment?: Record<string, string | undefined>;
} = {}): DetectedAgentModel | undefined {
  const explicit = normalize(input.explicit);
  if (explicit !== undefined) return { model: explicit, source: "explicit" };

  const environment = input.environment ?? process.env;
  for (const variable of EXPLICIT_MODEL_VARS) {
    const value = normalize(environment[variable]);
    if (value !== undefined) return { model: value, source: "environment", variable };
  }
  return undefined;
}

/** 空串与纯空白视为未设置：环境变量常被设为空值以表示「未配置」。 */
function normalize(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}
