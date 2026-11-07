import { describe, expect, it } from "vitest";
import { isSafeWorkspacePath } from "../src/index.js";

describe("path policy", () => {
  it("rejects traversal and accepts workspace descendants", () => {
    expect(isSafeWorkspacePath("C:/workspace/data/a.txt", "C:/workspace")).toBe(true);
    expect(isSafeWorkspacePath("C:/workspace/../secret.txt", "C:/workspace")).toBe(false);
    expect(isSafeWorkspacePath("C:/other/a.txt", "C:/workspace")).toBe(false);
  });
});
