import { describe, expect, it } from "vitest";
import { collectVisionResponse, OpenAICompatibleVisionProvider, resolveChatCompletionsEndpoint } from "../src/index.js";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function sseChunk(delta: Record<string, unknown>): string {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n`;
}

describe("OpenAI-compatible vision provider", () => {
  it("sends the Qwen default request body with system, image and JSON user parameters", async () => {
    let requestBody = "";
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      apiKey: "secret-key",
      model: "qwen3-vl-flash",
      coordinateSpace: "viewport_css_px",
      fetch: async (_input, init) => {
        requestBody = String(init?.body);
        return jsonResponse({ choices: [{ message: { content: JSON.stringify({ confidence: 0.91, candidates: [{ x: 10, y: 20, kind: "point" }] }) } }] });
      },
    });
    await provider.identify({ screenshotPath: "shot.png", targetDescription: "保存按钮", allowedCandidateKinds: ["point"] });

    const body = JSON.parse(requestBody) as Record<string, unknown>;
    expect(body.model).toBe("qwen3-vl-flash");
    expect(body.stream).toBe(false);
    expect(body.enable_thinking).toBe(false);
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(512);
    expect(body.thinking_budget).toBeUndefined();

    const messages = body.messages as Array<{ role: string; content: unknown }>;
    expect(messages[0]?.role).toBe("system");
    expect(typeof messages[0]?.content).toBe("string");
    const userContent = messages[1]?.content as Array<{ type: string; text?: string }>;
    expect(userContent.some((part) => part.type === "image_url")).toBe(true);
    expect(userContent.some((part) => part.type === "text" && part.text?.includes("保存按钮"))).toBe(true);
    expect(requestBody).not.toContain("secret-key");
  });

  it("adds thinking_budget only when enableThinking is true", async () => {
    const bodies: string[] = [];
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://vision.test", apiKey: "secret", model: "qwen3-vl-flash",
      enableThinking: true, thinkingBudget: 1024, coordinateSpace: "viewport_css_px",
      fetch: async (_input, init) => {
        bodies.push(String(init?.body));
        return jsonResponse({ choices: [{ message: { content: JSON.stringify({ confidence: 0.9, candidates: [{ x: 1, y: 2 }] }) } }] });
      },
    });
    await provider.identify({ screenshotPath: "shot.png", targetDescription: "button" });
    const body = JSON.parse(bodies[0]!) as Record<string, unknown>;
    expect(body.enable_thinking).toBe(true);
    expect(body.thinking_budget).toBe(1024);
  });

  it("does not send response_format when left at prompt_only", async () => {
    let requestBody = "";
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://vision.test", apiKey: "secret", coordinateSpace: "viewport_css_px",
      fetch: async (_input, init) => {
        requestBody = String(init?.body);
        return jsonResponse({ choices: [{ message: { content: JSON.stringify({ confidence: 0.9, candidates: [{ x: 1, y: 2 }] }) } }] });
      },
    });
    await provider.identify({ screenshotPath: "shot.png", targetDescription: "button" });
    expect(JSON.parse(requestBody)).not.toHaveProperty("response_format");
  });

  it("sends a strict json_schema response_format when configured", async () => {
    let requestBody = "";
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://vision.test", apiKey: "secret", responseFormat: "json_schema", coordinateSpace: "viewport_css_px",
      fetch: async (_input, init) => {
        requestBody = String(init?.body);
        return jsonResponse({ choices: [{ message: { content: JSON.stringify({ confidence: 0.9, candidates: [{ x: 1, y: 2 }] }) } }] });
      },
    });
    await provider.identify({ screenshotPath: "shot.png", targetDescription: "button" });
    const body = JSON.parse(requestBody) as Record<string, unknown>;
    expect(body.response_format).toMatchObject({ type: "json_schema" });
  });

  it("maps HTTP errors to PROVIDER_UNAVAILABLE with a status diagnostic", async () => {
    const provider = new OpenAICompatibleVisionProvider({ endpoint: "https://vision.test", apiKey: "secret", fetch: async () => new Response("no", { status: 401 }) });
    await expect(provider.identify({ screenshotPath: "shot.png", targetDescription: "button" })).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", reason: "http_401" });
  });

  it("accepts JSON wrapped in a Markdown fence", async () => {
    const provider = new OpenAICompatibleVisionProvider({ endpoint: "https://vision.test", apiKey: "secret", coordinateSpace: "viewport_css_px", fetch: async () => jsonResponse({
      choices: [{ message: { content: '```json\n{"confidence":0.92,"candidates":[{"x":12,"y":24,"kind":"point"}]}\n```' } }],
    }) });
    await expect(provider.identify({ screenshotPath: "shot.png", targetDescription: "button" })).resolves.toMatchObject({ confidence: 0.92 });
  });

  it("prefers content over reasoning_content when both are present", async () => {
    const provider = new OpenAICompatibleVisionProvider({ endpoint: "https://vision.test", apiKey: "secret", coordinateSpace: "viewport_css_px", fetch: async () => jsonResponse({
      choices: [{ message: {
        content: JSON.stringify({ confidence: 0.71, candidates: [{ x: 7, y: 8 }] }),
        reasoning_content: 'Final answer: {"confidence":0.99,"candidates":[{"x":16,"y":16}]}',
      } }],
    }) });
    await expect(provider.identify({ screenshotPath: "shot.png", targetDescription: "button" })).resolves.toMatchObject({ confidence: 0.71, candidates: [{ x: 7, y: 8 }] });
  });

  it("falls back to reasoning_content when content is prose", async () => {
    const provider = new OpenAICompatibleVisionProvider({ endpoint: "https://vision.test", apiKey: "secret", coordinateSpace: "viewport_css_px", fetch: async () => jsonResponse({
      choices: [{ message: {
        content: "The center is at (16, 16).",
        reasoning_content: 'I inspected the image. Final answer: {"confidence":0.88,"candidates":[{"x":16,"y":16,"kind":"point"}]}',
      } }],
    }) });
    await expect(provider.identify({ screenshotPath: "shot.png", targetDescription: "button" })).resolves.toMatchObject({ confidence: 0.88, candidates: [{ x: 16, y: 16 }] });
  });

  it("maps empty responses to a no_content diagnostic", async () => {
    const provider = new OpenAICompatibleVisionProvider({ endpoint: "https://vision.test", apiKey: "secret", fetch: async () => jsonResponse({ choices: [] }) });
    await expect(provider.identify({ screenshotPath: "shot.png", targetDescription: "button" })).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", reason: "no_content" });
  });

  it("maps invalid JSON to an invalid_json diagnostic", async () => {
    const provider = new OpenAICompatibleVisionProvider({ endpoint: "https://vision.test", apiKey: "secret", fetch: async () => jsonResponse({ choices: [{ message: { content: "not json at all" } }] }) });
    await expect(provider.identify({ screenshotPath: "shot.png", targetDescription: "button" })).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", reason: "invalid_json" });
  });

  it("maps aborted requests to a timeout diagnostic", async () => {
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://vision.test", apiKey: "secret", timeoutMs: 5,
      fetch: (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      }),
    });
    await expect(provider.identify({ screenshotPath: "shot.png", targetDescription: "button" })).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", reason: "timeout" });
  });

  it("normalizes candidates into viewport CSS pixels using the configured coordinate space", async () => {
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://vision.test", apiKey: "secret", coordinateSpace: "normalized_0_1000",
      fetch: async () => jsonResponse({ choices: [{ message: { content: JSON.stringify({ confidence: 0.9, candidates: [{ x: 500, y: 250, kind: "point", score: 0.9 }] }) } }] }),
    });
    const result = await provider.identify({
      screenshotPath: "shot.png", targetDescription: "button",
      image: { width: 1000, height: 500 },
      viewport: { width: 1280, height: 720 },
    });
    expect(result.candidates[0]).toMatchObject({ x: 640, y: 180, score: 0.9 });
    expect(result.coordinateSpace).toBe("viewport_css_px");
    expect(result.rawCandidateCount).toBe(1);
  });

  it("keeps prompt and normalization consistent for a non-default coordinate space", async () => {
    let requestBody = "";
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://vision.test", apiKey: "secret", coordinateSpace: "viewport_css_px",
      fetch: async (_input, init) => {
        requestBody = String(init?.body);
        return jsonResponse({ choices: [{ message: { content: JSON.stringify({ confidence: 0.9, candidates: [{ x: 100, y: 200 }] }) } }] });
      },
    });
    const result = await provider.identify({ screenshotPath: "shot.png", targetDescription: "button", viewport: { width: 400, height: 300 } });
    const body = JSON.parse(requestBody) as { messages: Array<{ role: string; content: unknown }> };
    const systemContent = body.messages[0]?.content as string;
    expect(systemContent).toContain("viewport CSS pixels");
    expect(systemContent).not.toContain("0-1000");
    expect(result.candidates[0]).toMatchObject({ x: 100, y: 200 });
  });

  it("appends /chat/completions to a base URL endpoint", async () => {
    let calledUrl = "";
    const provider = new OpenAICompatibleVisionProvider({
      endpoint: "https://vision.test/compatible-mode/v1",
      apiKey: "secret",
      coordinateSpace: "viewport_css_px",
      fetch: async (input) => {
        calledUrl = String(input);
        return jsonResponse({ choices: [{ message: { content: JSON.stringify({ confidence: 0.9, candidates: [{ x: 1, y: 2 }] }) } }] });
      },
    });
    await provider.identify({ screenshotPath: "shot.png", targetDescription: "button" });
    expect(calledUrl).toBe("https://vision.test/compatible-mode/v1/chat/completions");
  });
});

describe("resolveChatCompletionsEndpoint", () => {
  it("appends /chat/completions to a base URL", () => {
    expect(resolveChatCompletionsEndpoint("https://dashscope.aliyuncs.com/compatible-mode/v1")).toBe("https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions");
    expect(resolveChatCompletionsEndpoint("https://vision.test/v1/")).toBe("https://vision.test/v1/chat/completions");
  });

  it("keeps a full chat/completions path unchanged", () => {
    expect(resolveChatCompletionsEndpoint("https://vision.test/v1/chat/completions")).toBe("https://vision.test/v1/chat/completions");
  });
});

describe("collectVisionResponse", () => {
  it("reads a non-streaming envelope", async () => {
    const result = await collectVisionResponse(jsonResponse({ choices: [{ message: { content: "{}", reasoning_content: "think" } }] }), false);
    expect(result.content).toBe("{}");
    expect(result.reasoningContent).toBe("think");
  });

  it("accumulates streaming content and reasoning deltas until [DONE]", async () => {
    const sse = sseChunk({ content: '{"confidence":0.8,"candidates":[{"x":5,' })
      + sseChunk({ reasoning_content: "found it" })
      + sseChunk({ content: '"y":6}]}' })
      + "data: [DONE]\n";
    const result = await collectVisionResponse(new Response(sse), true);
    expect(result.content).toBe('{"confidence":0.8,"candidates":[{"x":5,"y":6}]}');
    expect(result.reasoningContent).toBe("found it");
  });

  it("returns undefined content for an empty stream", async () => {
    const result = await collectVisionResponse(new Response("data: [DONE]\n"), true);
    expect(result.content).toBeUndefined();
    expect(result.reasoningContent).toBeUndefined();
  });
});
