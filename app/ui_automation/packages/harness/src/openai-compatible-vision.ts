import { z } from "zod";
import { access, readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { VisionProvider, VisionRequest, VisionResult, ResponseFormatMode } from "./vision.js";
import { normalizeCandidate, type CoordinateSpace } from "./vision-coordinate.js";
import { buildResponseFormat, buildVisionMessages, type VisionChatMessage } from "./vision-prompt.js";

export class VisionProviderError extends Error {
  readonly code = "PROVIDER_UNAVAILABLE";
  readonly reason: string;
  constructor(reason: string, message?: string) {
    super(message ?? reason);
    this.name = "VisionProviderError";
    this.reason = reason;
  }
}

const CandidateSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  kind: z.enum(["box", "point"]).optional(),
  width: z.number().nonnegative().finite().optional(),
  height: z.number().nonnegative().finite().optional(),
  label: z.string().optional(),
  score: z.number().min(0).max(1).optional(),
});

const ResponseSchema = z.object({
  confidence: z.number().min(0).max(1),
  candidates: z.array(CandidateSchema),
});

export type OpenAICompatibleVisionOptions = {
  endpoint: string;
  apiKey: string;
  model?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  stream?: boolean;
  enableThinking?: boolean;
  thinkingBudget?: number;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: ResponseFormatMode;
  coordinateSpace?: CoordinateSpace;
};

export type AggregatedVisionResponse = {
  content: string | undefined;
  reasoningContent: string | undefined;
};

/**
 * 聚合 Provider 响应。非流式走 `response.json()`；流式按 SSE `data:` 行累积
 * `delta.content` 与 `delta.reasoning_content`，遇到 `[DONE]` 停止。
 */
export async function collectVisionResponse(response: Response, stream: boolean): Promise<AggregatedVisionResponse> {
  if (!stream) {
    const envelope = await response.json() as { choices?: Array<{ message?: { content?: string; reasoning_content?: string } }> };
    const message = envelope.choices?.[0]?.message;
    return { content: message?.content, reasoningContent: message?.reasoning_content };
  }
  const text = await response.text();
  let content = "";
  let reasoningContent = "";
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice("data:".length).trim();
    if (payload === "[DONE]") break;
    try {
      const chunk = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }> };
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content !== undefined) content += delta.content;
      if (delta?.reasoning_content !== undefined) reasoningContent += delta.reasoning_content;
    } catch { /* skip malformed chunk */ }
  }
  return {
    content: content.length > 0 ? content : undefined,
    reasoningContent: reasoningContent.length > 0 ? reasoningContent : undefined,
  };
}

/** 兼容 base URL（如 `.../compatible-mode/v1`），自动补全 `/chat/completions`。 */
export function resolveChatCompletionsEndpoint(endpoint: string): string {
  if (/\/chat\/completions\/?$/.test(endpoint)) return endpoint;
  return endpoint.replace(/\/+$/, "") + "/chat/completions";
}

function buildRequestBody(options: OpenAICompatibleVisionOptions, messages: VisionChatMessage[]): Record<string, unknown> {
  const stream = options.stream ?? false;
  const enableThinking = options.enableThinking ?? false;
  const body: Record<string, unknown> = {
    model: options.model ?? "vision",
    messages,
    stream,
    enable_thinking: enableThinking,
    temperature: options.temperature ?? 0,
    max_tokens: options.maxTokens ?? 512,
  };
  if (enableThinking) body.thinking_budget = options.thinkingBudget ?? 4096;
  const responseFormat = buildResponseFormat(options.responseFormat);
  if (responseFormat !== undefined) body.response_format = responseFormat;
  return body;
}

export class OpenAICompatibleVisionProvider implements VisionProvider {
  readonly options: OpenAICompatibleVisionOptions;
  constructor(options: OpenAICompatibleVisionOptions) { this.options = options; }

  get model(): string | undefined { return this.options.model; }

  async identify(request: VisionRequest): Promise<VisionResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 15_000);
    try {
      const imageUrl = await imagePathToDataUrl(request.screenshotPath);
      // Prompt 与归一化必须共用同一个坐标空间，否则配置非默认空间时会错位。
      const coordinateSpace = request.coordinateSpace ?? this.options.coordinateSpace ?? "normalized_0_1000";
      const messages = buildVisionMessages({
        targetDescription: request.targetDescription,
        imageUrl,
        coordinateSpace,
        ...(request.viewport === undefined ? {} : { viewport: request.viewport }),
        ...(request.allowedCandidateKinds === undefined ? {} : { allowedCandidateKinds: request.allowedCandidateKinds }),
      });
      const body = JSON.stringify(buildRequestBody(this.options, messages));
      const response = await (this.options.fetch ?? fetch)(resolveChatCompletionsEndpoint(this.options.endpoint), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.options.apiKey}` },
        body,
        signal: controller.signal,
      });
      if (!response.ok) throw new VisionProviderError(`http_${response.status}`, `provider returned HTTP ${response.status}`);
      const aggregate = await collectVisionResponse(response, this.options.stream ?? false);
      if (aggregate.content === undefined && aggregate.reasoningContent === undefined) {
        throw new VisionProviderError("no_content", "provider response missing content");
      }
      const parsed = parseStructuredResponse([aggregate.content, aggregate.reasoningContent]);
      if (parsed === undefined) throw new VisionProviderError("invalid_json", "provider returned invalid JSON");
      const result = ResponseSchema.safeParse(parsed);
      if (!result.success) throw new VisionProviderError("invalid_candidates", "provider returned invalid candidates");
      const { confidence, candidates: rawCandidates } = result.data;
      const image = request.image;
      const candidates = rawCandidates.map((candidate) => normalizeCandidate({
        x: candidate.x,
        y: candidate.y,
        ...(candidate.kind === undefined ? {} : { kind: candidate.kind }),
        ...(candidate.width === undefined ? {} : { width: candidate.width }),
        ...(candidate.height === undefined ? {} : { height: candidate.height }),
        ...(candidate.label === undefined ? {} : { label: candidate.label }),
        ...(candidate.score === undefined ? {} : { score: candidate.score }),
      }, {
        coordinateSpace,
        ...(image === undefined ? {} : { imageSize: { width: image.width, height: image.height } }),
        ...(request.viewport === undefined ? {} : { viewport: request.viewport }),
        ...(image?.cropX === undefined ? {} : { cropX: image.cropX }),
        ...(image?.cropY === undefined ? {} : { cropY: image.cropY }),
        ...(image?.scaleX === undefined ? {} : { scaleX: image.scaleX }),
        ...(image?.scaleY === undefined ? {} : { scaleY: image.scaleY }),
        ...(image?.deviceScaleFactor === undefined ? {} : { deviceScaleFactor: image.deviceScaleFactor }),
      }));
      return {
        provider: "openai-compatible",
        model: this.options.model ?? "vision",
        confidence,
        candidates,
        coordinateSpace: "viewport_css_px",
        rawCandidateCount: rawCandidates.length,
        ...(request.image === undefined ? {} : { image: request.image }),
      };
    } catch (error) {
      if (error instanceof VisionProviderError) throw error;
      throw new VisionProviderError(
        error instanceof Error && error.name === "AbortError" ? "timeout" : "network",
        error instanceof Error && error.name === "AbortError" ? "provider request timed out" : "provider request failed",
      );
    } finally { clearTimeout(timer); }
  }
}

function parseStructuredResponse(values: Array<string | undefined>): unknown {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const normalized = value.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
    try { return JSON.parse(normalized); } catch { /* try embedded JSON below */ }
    for (let start = 0; start < normalized.length; start += 1) {
      if (normalized[start] !== "{") continue;
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let index = start; index < normalized.length; index += 1) {
        const char = normalized[index];
        if (inString) {
          if (escaped) escaped = false;
          else if (char === "\\") escaped = true;
          else if (char === '"') inString = false;
          continue;
        }
        if (char === '"') { inString = true; continue; }
        if (char === "{") depth += 1;
        else if (char === "}") {
          depth -= 1;
          if (depth === 0) {
            try { return JSON.parse(normalized.slice(start, index + 1)); } catch { break; }
          }
        }
      }
    }
  }
  return undefined;
}

async function imagePathToDataUrl(pathOrUrl: string): Promise<string> {
  if (/^(data:|https?:\/\/)/i.test(pathOrUrl)) return pathOrUrl;
  try { await access(pathOrUrl); } catch { return pathOrUrl; }
  const bytes = await readFile(pathOrUrl);
  const mime = extname(pathOrUrl).toLowerCase() === ".jpg" || extname(pathOrUrl).toLowerCase() === ".jpeg" ? "image/jpeg" : "image/png";
  return `data:${mime};base64,${bytes.toString("base64")}`;
}
