import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { OpenAICompatibleVisionProvider } from "./openai-compatible-vision.js";
import type { ResponseFormatMode } from "./vision.js";
import type { CoordinateSpace } from "./vision-coordinate.js";

const RESPONSE_FORMAT_MODES = ["json_schema", "json_object", "prompt_only"] as const;
const COORDINATE_SPACES = ["viewport_css_px", "image_px", "normalized_0_1", "normalized_0_1000"] as const;

const VisionConfigSchema = z.object({
  autoExecuteConfidence: z.number().min(0).max(1),
  endpoint: z.string().url().optional(),
  model: z.string().min(1).optional(),
  timeoutMs: z.number().positive().default(15000),
  stream: z.boolean().default(false),
  enableThinking: z.boolean().default(false),
  thinkingBudget: z.number().positive().optional(),
  temperature: z.number().min(0).max(2).default(0),
  maxTokens: z.number().positive().default(512),
  responseFormat: z.enum(RESPONSE_FORMAT_MODES).default("prompt_only"),
  coordinateSpace: z.enum(COORDINATE_SPACES).default("normalized_0_1000"),
});

const ConfigSchema = z.object({
  workspaceRoot: z.string().min(1),
  driver: z.object({ browser: z.literal("chromium"), headless: z.boolean() }),
  batch: z.object({ concurrency: z.literal(1), stopOnError: z.boolean() }),
  vision: VisionConfigSchema,
});
export type HarnessConfig = z.infer<typeof ConfigSchema>;

function asResponseFormatMode(value: unknown): ResponseFormatMode | undefined {
  return typeof value === "string" && (RESPONSE_FORMAT_MODES as readonly string[]).includes(value) ? value as ResponseFormatMode : undefined;
}

function asCoordinateSpace(value: unknown): CoordinateSpace | undefined {
  return typeof value === "string" && (COORDINATE_SPACES as readonly string[]).includes(value) ? value as CoordinateSpace : undefined;
}

export function createConfiguredVisionProvider(options: { raw: Record<string, unknown>; environment?: Record<string, string | undefined> }): OpenAICompatibleVisionProvider | undefined {
  const vision = options.raw.vision;
  if (vision === undefined || typeof vision !== "object" || vision === null) return undefined;
  const values = vision as Record<string, unknown>;
  const endpoint = typeof values.endpoint === "string" ? values.endpoint : undefined;
  const directApiKey = typeof values.apiKey === "string" && values.apiKey.length > 0 ? values.apiKey : undefined;
  const apiKeyEnv = typeof values.apiKeyEnv === "string" ? values.apiKeyEnv : undefined;
  const apiKey = directApiKey ?? (apiKeyEnv === undefined ? undefined : (options.environment ?? process.env)[apiKeyEnv]);
  if (endpoint === undefined || apiKey === undefined || apiKey.length === 0) return undefined;
  const model = typeof values.model === "string" && values.model.length > 0 ? values.model : undefined;
  const timeoutMs = typeof values.timeoutMs === "number" && values.timeoutMs > 0 ? values.timeoutMs : undefined;
  const stream = typeof values.stream === "boolean" ? values.stream : undefined;
  const enableThinking = typeof values.enableThinking === "boolean" ? values.enableThinking : undefined;
  const thinkingBudget = typeof values.thinkingBudget === "number" && values.thinkingBudget > 0 ? values.thinkingBudget : undefined;
  const temperature = typeof values.temperature === "number" ? values.temperature : undefined;
  const maxTokens = typeof values.maxTokens === "number" && values.maxTokens > 0 ? values.maxTokens : undefined;
  const responseFormat = asResponseFormatMode(values.responseFormat);
  const coordinateSpace = asCoordinateSpace(values.coordinateSpace);
  return new OpenAICompatibleVisionProvider({
    endpoint,
    apiKey,
    ...(model === undefined ? {} : { model }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(stream === undefined ? {} : { stream }),
    ...(enableThinking === undefined ? {} : { enableThinking }),
    ...(thinkingBudget === undefined ? {} : { thinkingBudget }),
    ...(temperature === undefined ? {} : { temperature }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(responseFormat === undefined ? {} : { responseFormat }),
    ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
  });
}

export function createConfiguredVisionProviderFromFile(workspaceRoot: string): OpenAICompatibleVisionProvider | undefined {
  try {
    const raw = (parseYaml(readFileSync(join(workspaceRoot, "ui-auto-agent.config.yaml"), "utf8")) ?? {}) as Record<string, unknown>;
    return createConfiguredVisionProvider({ raw });
  } catch {
    return undefined;
  }
}

function resolveEnv(value: unknown, environment: Record<string, string | undefined>): unknown {
  if (typeof value === "string") return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_match, name: string) => {
    const resolved = environment[name];
    if (resolved === undefined) throw new Error(`INVALID_CONFIG: missing environment variable ${name}`);
    return resolved;
  });
  if (Array.isArray(value)) return value.map((item) => resolveEnv(item, environment));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveEnv(item, environment)]));
  return value;
}

export async function loadHarnessConfig(options: { workspaceRoot: string; configPath?: string; rawYaml?: string; environment?: Record<string, string | undefined> }): Promise<HarnessConfig> {
  let raw: Record<string, unknown> = {};
  if (options.rawYaml !== undefined) raw = (parseYaml(options.rawYaml) ?? {}) as Record<string, unknown>;
  else if (options.configPath !== undefined) raw = (parseYaml(await readFile(options.configPath, "utf8")) ?? {}) as Record<string, unknown>;
  else {
    try { raw = (parseYaml(await readFile(join(options.workspaceRoot, "ui-auto-agent.config.yaml"), "utf8")) ?? {}) as Record<string, unknown>; } catch { raw = {}; }
  }
  const resolved = resolveEnv(raw, options.environment ?? process.env) as Record<string, unknown>;
  const candidate = {
    workspaceRoot: options.workspaceRoot,
    driver: { browser: "chromium", headless: true, ...(resolved.driver as object | undefined) },
    batch: { concurrency: 1, stopOnError: false, ...(resolved.batch as object | undefined) },
    vision: { autoExecuteConfidence: 0.95, ...(resolved.vision as object | undefined) },
  };
  const result = ConfigSchema.safeParse(candidate);
  if (!result.success) throw new Error(`INVALID_CONFIG: ${result.error.issues.map((issue) => issue.message).join("; ")}`);
  return result.data;
}
