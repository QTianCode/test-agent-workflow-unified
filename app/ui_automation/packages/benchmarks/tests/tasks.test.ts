import { describe, it, expect } from "vitest";
import {
  task01FormLoginSubmit,
  task02SpaNavigateFilter,
  task03OauthRedirect,
  task04PopupTabLogin,
  task05DropdownFormFill,
  task06ScrollLoadCrossClick,
  task07AssertStateChange,
  task08ErrorRecoveryStaleRef,
  task09MultiStepEcommerce,
  task10CrossPageSwitch,
  task11IframeDialog,
  task12FileTransfer,
  task13CsvBatch,
  task14VisualFallback,
} from "../src/index.js";
import type { BenchmarkTask } from "../src/types.js";

const allTasks: BenchmarkTask[] = [
  task01FormLoginSubmit,
  task02SpaNavigateFilter,
  task03OauthRedirect,
  task04PopupTabLogin,
  task05DropdownFormFill,
  task06ScrollLoadCrossClick,
  task07AssertStateChange,
  task08ErrorRecoveryStaleRef,
  task09MultiStepEcommerce,
  task10CrossPageSwitch,
  task11IframeDialog,
  task12FileTransfer,
  task13CsvBatch,
  task14VisualFallback,
];

describe("benchmark tasks", () => {
  it("has exactly 14 tasks", () => {
    expect(allTasks).toHaveLength(14);
  });

  it("each task has unique id", () => {
    const ids = allTasks.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("each task has non-empty required fields", () => {
    for (const t of allTasks) {
      expect(t.id.length).toBeGreaterThan(0);
      expect(t.name.length).toBeGreaterThan(0);
      expect(t.description.length).toBeGreaterThan(0);
      expect(t.fixtureUrl.length).toBeGreaterThan(0);
      expect(t.goal.length).toBeGreaterThan(0);
      expect(t.success.assertions.length).toBeGreaterThan(0);
    }
  });

  it("each task has valid stage", () => {
    for (const t of allTasks) {
      expect(["M1", "M1.1", "Web-v1"]).toContain(t.stage);
    }
  });

  it("M1 tasks count = 7, M1.1 tasks count = 3", () => {
    const m1 = allTasks.filter((t) => t.stage === "M1");
    const m11 = allTasks.filter((t) => t.stage === "M1.1");
    expect(m1.length).toBe(7);
    expect(m11.length).toBe(3);
  });
});
