import { describe, it, expect } from "vitest";
import { StepRecorder, InMemoryTraceStore } from "../src/index.js";

describe("observability", () => {
  it("records a successful step", () => {
    const store = new InMemoryTraceStore();
    const rec = new StepRecorder("sess-1", "click");
    const step = rec.end(true);
    store.append(step);

    const steps = store.get("sess-1");
    expect(steps).toHaveLength(1);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].tool).toBe("click");
    expect(steps[0].sessionId).toBe("sess-1");
    expect(steps[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(steps[0].errorCode).toBeUndefined();
  });

  it("records a failed step with errorCode + evidence", () => {
    const rec = new StepRecorder("sess-1", "assert");
    const step = rec.end(false, "ASSERTION_FAILED", {
      screenshotRef: "trace://sess-1/step-1/screenshot",
      snapshotRef: "trace://sess-1/step-1/snapshot",
    });
    expect(step.ok).toBe(false);
    expect(step.errorCode).toBe("ASSERTION_FAILED");
    expect(step.screenshotRef).toBe("trace://sess-1/step-1/screenshot");
    expect(step.snapshotRef).toBe("trace://sess-1/step-1/snapshot");
  });

  it("records locator when provided", () => {
    const rec = new StepRecorder("sess-1", "click", {
      kind: "ref",
      ref: "btn-1",
      snapshotId: "snap-1",
    });
    const step = rec.end(true);
    expect(step.locator).toEqual({
      kind: "ref",
      ref: "btn-1",
      snapshotId: "snap-1",
    });
  });

  it("preserves the AOTA request needed for script compilation", () => {
    const rec = new StepRecorder(
      "sess-1",
      "type",
      { kind: "label", label: "Email" },
      { kind: "type", locator: { kind: "label", label: "Email" }, text: "a@example.com" },
    );
    const step = rec.end(true);

    expect(step.request).toEqual({
      kind: "type",
      locator: { kind: "label", label: "Email" },
      text: "a@example.com",
    });
  });

  it("exportJson serializes steps", () => {
    const store = new InMemoryTraceStore();
    store.append(new StepRecorder("sess-1", "navigate").end(true));
    store.append(new StepRecorder("sess-1", "assert").end(false, "ASSERTION_FAILED"));

    const parsed = JSON.parse(store.exportJson("sess-1"));
    expect(parsed.sessionId).toBe("sess-1");
    expect(parsed.steps).toHaveLength(2);
  });

  it("close clears session steps", () => {
    const store = new InMemoryTraceStore();
    store.append(new StepRecorder("sess-1", "navigate").end(true));
    store.close("sess-1");
    expect(store.get("sess-1")).toHaveLength(0);
  });

  it("queries a bounded trace range and applies a redactor", () => {
    const store = new InMemoryTraceStore();
    store.setRedactor((step) => ({ ...step, redacted: true }));
    store.append(new StepRecorder("sess-1", "type").end(true));
    store.append(new StepRecorder("sess-1", "click").end(true));
    expect(store.getTrace("sess-1", { from: 1, to: 2 })).toHaveLength(1);
    expect(store.get("sess-1")[0]?.redacted).toBe(true);
  });
});
