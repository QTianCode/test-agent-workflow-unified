import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { describe, expect, it } from "vitest";

type HostAgentEvidence = {
  schemaVersion: "host-agent-evidence.v1";
  source: "host-agent";
  status: "passed";
  entrypoint: "mcp";
  caseName: "visual-fallback";
  repetitions: 3;
  reportPaths: [string, string, string];
  secretScanPassed: true;
  visual: {
    initialStatuses: ["visual_required", "visual_required", "visual_required"];
    finalStatuses: ["passed", "passed", "passed"];
    decisionSources: ["host-agent", "host-agent", "host-agent"];
  };
};

const evidencePath = process.env.UI_AUTO_AGENT_HOST_EVIDENCE;

describe.skipIf(evidencePath === undefined)("real host-Agent acceptance", () => {
  it("accepts only explicit host-Agent evidence and never scripted substitutes", async () => {
    const evidence = JSON.parse(await readFile(evidencePath!, "utf8")) as HostAgentEvidence;

    expect(evidence).toMatchObject({
      schemaVersion: "host-agent-evidence.v1",
      source: "host-agent",
      status: "passed",
      entrypoint: "mcp",
      caseName: "visual-fallback",
      repetitions: 3,
      visual: {
        initialStatuses: ["visual_required", "visual_required", "visual_required"],
        finalStatuses: ["passed", "passed", "passed"],
        decisionSources: ["host-agent", "host-agent", "host-agent"],
      },
      secretScanPassed: true,
    });
    expect(new Set(evidence.reportPaths).size).toBe(3);

    const reports = await Promise.all(evidence.reportPaths.map(async (reportPath) => {
      const resolvedReportPath = isAbsolute(reportPath) ? reportPath : resolve(dirname(evidencePath!), "..", reportPath);
      const report = JSON.parse(await readFile(resolvedReportPath, "utf8")) as {
        flowRunId?: string;
        status?: string;
        visualDecision?: { source?: string };
        artifacts?: { files?: Array<{ type?: string; path?: string }> };
      };
      expect(report.status).toBe("passed");
      expect(report.flowRunId).toBeTruthy();
      expect(report.visualDecision?.source).toBe("host-agent");
      const artifactPaths = (report.artifacts?.files ?? []).map((artifact) => artifact.path ?? "");
      for (const artifactKind of ["screenshot", "request", "candidate", "decision"]) {
        expect(artifactPaths.some((artifactPath) => artifactPath.includes(artifactKind))).toBe(true);
      }
      return report.flowRunId;
    }));
    expect(new Set(reports).size).toBe(3);
  });
});
