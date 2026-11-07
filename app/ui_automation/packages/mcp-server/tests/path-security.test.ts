import { describe, expect, it, vi } from "vitest";
import { handleUpload, type HandlerContext } from "../src/handlers.js";

describe("MCP path security", () => {
  it("rejects upload paths outside workspace data and controlled temp roots before driver execution", async () => {
    const driver = { action: vi.fn() };
    const context = { driver, workspaceRoot: process.cwd() } as unknown as HandlerContext;
    await expect(handleUpload(context, { session_id: "session-1", locator: { kind: "css", selector: "input[type=file]" }, filePath: "../secret.txt" })).rejects.toMatchObject({ code: "UNAUTHORIZED", sessionId: "session-1" });
    expect(driver.action).not.toHaveBeenCalled();
  });
});
