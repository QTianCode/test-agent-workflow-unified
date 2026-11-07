import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeBenchmarkReport } from "../src/report.js";

describe("benchmark report", () => {
  it("writes a JSON report artifact", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ui-auto-agent-report-"));
    const file = path.join(dir, "report.json");
    await writeBenchmarkReport({ allPassed: true, aggregates: [] }, file);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ allPassed: true, aggregates: [] });
    await rm(dir, { recursive: true, force: true });
  });
});
