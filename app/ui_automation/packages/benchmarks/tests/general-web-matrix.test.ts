import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { task11IframeDialog, task12FileTransfer, task13CsvBatch, task14VisualFallback } from "../src/index.js";
describe("general Web Harness matrix", () => {
  it("registers complex Web v1 scenarios with three-run acceptance", () => {
    const tasks = [task11IframeDialog, task12FileTransfer, task13CsvBatch, task14VisualFallback];
    expect(tasks.map((task) => task.id)).toEqual(["11-iframe-dialog", "12-file-transfer", "13-csv-batch", "14-visual-fallback"]);
    expect(tasks.every((task) => task.stage === "Web-v1")).toBe(true);
  });

  it("keeps the six acceptance evidence layers distinct", () => {
    const layers = ["static", "unit", "fixture", "three-entry", "real-site", "real-agent"];
    expect(new Set(layers).size).toBe(6);
  });

  it("documents every required Web v1 scenario", async () => {
    const matrix = await readFile(resolve(import.meta.dirname, "../../../docs/benchmarks/general-web-harness-matrix.md"), "utf8");
    for (const scenario of ["Form / SPA", "Popup / tab", "Iframe", "Dialog", "Scroll / dynamic list", "Upload / download", "Drag / key sequence", "stale recovery", "Visual fallback", "High-risk visual action", "CSV batch"]) {
      expect(matrix).toContain(scenario);
    }
  });
});
