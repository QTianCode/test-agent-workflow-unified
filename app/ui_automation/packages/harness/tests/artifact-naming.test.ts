import { describe, expect, it } from "vitest";
import { artifactPrefix, type ArtifactManifest } from "../src/index.js";

describe("artifact naming", () => {
  it("creates a stable, safe prefix from case, script, time, and content", () => {
    expect(artifactPrefix({ caseName: "a:b", scriptVersion: "v001", startedAt: "2026-08-20T01:02:03.000Z", stepId: "step/1", type: "screenshot" }))
      .toBe("a_b_v001_2026-08-20_01-02-03_step_1_screenshot");
  });

  it("exposes an artifact manifest in the report contract", () => {
    const manifest: ArtifactManifest = { files: [{ type: "report", path: "report.json" }] };
    expect(manifest.files[0]?.type).toBe("report");
  });
});
