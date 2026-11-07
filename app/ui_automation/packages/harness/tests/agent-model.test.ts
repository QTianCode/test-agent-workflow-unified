import { describe, expect, it } from "vitest";
import { detectAgentModel } from "../src/agent-model.js";

describe("detectAgentModel", () => {
  it("显式传值优先级最高", () => {
    expect(detectAgentModel({ explicit: "minimax-m3", environment: { ANTHROPIC_MODEL: "other" } }))
      .toEqual({ model: "minimax-m3", source: "explicit" });
  });

  it("未显式传值时从环境变量探测,并标注来源", () => {
    expect(detectAgentModel({ environment: { ANTHROPIC_MODEL: "claude-sonnet-4" } }))
      .toEqual({ model: "claude-sonnet-4", source: "environment", variable: "ANTHROPIC_MODEL" });
  });

  it("UI_AUTO_AGENT_AGENT_MODEL 优先于通用变量", () => {
    expect(detectAgentModel({
      environment: { UI_AUTO_AGENT_AGENT_MODEL: "first", ANTHROPIC_MODEL: "second" },
    })?.model).toBe("first");
  });

  it("空串与纯空白视为未设置", () => {
    expect(detectAgentModel({ explicit: "" , environment: {} })).toBeUndefined();
    expect(detectAgentModel({ explicit: "   ", environment: {} })).toBeUndefined();
    expect(detectAgentModel({ environment: { ANTHROPIC_MODEL: "" } })).toBeUndefined();
    expect(detectAgentModel({ environment: { ANTHROPIC_MODEL: "  " } })).toBeUndefined();
  });

  it("值两端的空白被裁掉", () => {
    expect(detectAgentModel({ explicit: "  minimax-m3  " })?.model).toBe("minimax-m3");
  });

  it("无可用信息时返回 undefined,而不是占位值", () => {
    expect(detectAgentModel({ environment: {} })).toBeUndefined();
  });

  /**
   * 这两类变量存在于真实环境,但都不是「当次实际模型」,不得作为探测来源：
   * AI_AGENT 标识宿主程序（Claude Code 版本）;
   * ANTHROPIC_DEFAULT_*_MODEL 声明各档位默认版本,不表示当次跑的是哪一档。
   */
  it("不把客户端标识或档位默认值当作模型", () => {
    expect(detectAgentModel({
      environment: {
        AI_AGENT: "claude-code_2-1-237_agent",
        CLAUDECODE: "1",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-4-5",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-4-1",
      },
    })).toBeUndefined();
  });
});
