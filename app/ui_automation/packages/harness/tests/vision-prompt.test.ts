import { describe, expect, it } from "vitest";
import { buildResponseFormat, buildSystemPrompt, buildVisionMessages, VISION_RESPONSE_JSON_SCHEMA } from "../src/index.js";

describe("vision prompt", () => {
  it("declares the grounding protocol in the system message", () => {
    const messages = buildVisionMessages({ targetDescription: "保存按钮", imageUrl: "data:image/png;base64,AAAA" });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: "system" });
    const text = messages[0]!.content as string;
    expect(text).toContain("JSON only");
    expect(text).toContain("origin");
    expect(text).toContain("0-1000");
    expect(text).toContain("point");
    expect(text).toContain("box");
    expect(text).toContain("allowedCandidateKinds");
    expect(text).toContain("schema");
    expect(text).toContain("confidence");
    expect(text).toContain("candidates");
  });

  it("declares a security boundary against leaking secrets", () => {
    const messages = buildVisionMessages({ targetDescription: "保存按钮", imageUrl: "data:image/png;base64,AAAA" });
    const text = messages[0]!.content as string;
    expect(text).toContain("passwords");
    expect(text).toContain("API keys");
  });

  it("adapts the coordinate protocol to the configured coordinate space", () => {
    expect(buildSystemPrompt("normalized_0_1000")).toContain("0-1000 normalized grid");
    expect(buildSystemPrompt("viewport_css_px")).toContain("viewport CSS pixels");
    expect(buildSystemPrompt("viewport_css_px")).not.toContain("0-1000");
    expect(buildSystemPrompt("normalized_0_1")).toContain("0-1");
  });

  it("declares the configured coordinate space in the user message", () => {
    const messages = buildVisionMessages({ targetDescription: "登录按钮", imageUrl: "data:image/png;base64,AAAA", coordinateSpace: "viewport_css_px" });
    const content = messages[1]!.content as Array<{ type: string; text?: string }>;
    const textPart = content.find((part) => part.type === "text");
    expect(textPart?.text).toContain('"coordinateSpace":"viewport_css_px"');
    expect(messages[0]!.content).toContain("viewport CSS pixels");
  });

  it("puts the target and image in the user message with JSON parameters", () => {
    const messages = buildVisionMessages({
      targetDescription: "登录按钮",
      imageUrl: "data:image/png;base64,AAAA",
      viewport: { width: 1280, height: 720 },
      allowedCandidateKinds: ["point"],
    });
    expect(messages[1]).toMatchObject({ role: "user" });
    const content = messages[1]!.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    const textPart = content.find((part) => part.type === "text");
    expect(textPart?.text).toContain('"target":"登录按钮"');
    expect(textPart?.text).toContain('"viewport"');
    expect(textPart?.text).toContain('"allowedCandidateKinds"');
    const imagePart = content.find((part) => part.type === "image_url");
    expect(imagePart?.image_url?.url).toBe("data:image/png;base64,AAAA");
  });

  it("does not embed concrete secret values into the prompt", () => {
    const messages = buildVisionMessages({ targetDescription: "提交", imageUrl: "data:image/png;base64,AAAA" });
    const serialized = JSON.stringify(messages);
    expect(serialized).not.toContain("sk-1234567890");
    expect(serialized).not.toContain("hunter2");
  });

  it("defaults to prompt-only when the response format is unset", () => {
    expect(buildResponseFormat(undefined)).toBeUndefined();
    expect(buildResponseFormat("prompt_only")).toBeUndefined();
  });

  it("builds a json_object response format", () => {
    expect(buildResponseFormat("json_object")).toEqual({ type: "json_object" });
  });

  it("builds a strict json_schema response format", () => {
    const format = buildResponseFormat("json_schema");
    expect(format).toMatchObject({ type: "json_schema" });
    const jsonSchema = (format as { json_schema?: { name?: string; strict?: boolean } }).json_schema;
    expect(jsonSchema).toMatchObject({ name: "vision_grounding", strict: true });
  });

  it("declares a strict schema that only allows confidence and candidates", () => {
    expect(VISION_RESPONSE_JSON_SCHEMA.additionalProperties).toBe(false);
    expect(VISION_RESPONSE_JSON_SCHEMA.required).toEqual(["confidence", "candidates"]);
    expect((VISION_RESPONSE_JSON_SCHEMA.properties.candidates.items as { additionalProperties?: boolean }).additionalProperties).toBe(false);
  });
});
