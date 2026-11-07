import { describe, expect, it } from "vitest";
import { BatchRunner } from "../src/index.js";

describe("BatchRunner", () => {
  it("runs selected rows serially and continues after failures", async () => {
    const order: number[] = [];
    const result = await new BatchRunner().run({ rows: [{ rowNumber: 2, values: { id: "a" } }, { rowNumber: 3, values: { id: "b" } }], execute: async (row) => { order.push(row.rowNumber); return row.rowNumber === 2 ? { status: "failed", flowRunId: "f2" } : { status: "passed", flowRunId: "f3" }; } });
    expect(order).toEqual([2, 3]);
    expect(result).toMatchObject({ total: 2, passed: 1, failed: 1, skipped: 0 });
  });

  it("marks later rows skipped when stopOnError is enabled", async () => {
    const result = await new BatchRunner().run({ stopOnError: true, rows: [{ rowNumber: 2, values: {} }, { rowNumber: 3, values: {} }], execute: async () => ({ status: "blocked", flowRunId: "f" }) });
    expect(result.skipped).toBe(1);
  });
});
