export const RunArchiveSchemaVersion = "run-archive.v2" as const;

export type RunArchiveKind = string;
export type RunArchiveStatus = "started" | "passed" | "failed" | "cancelled";

export interface RunArchiveArtifact {
  category: string;
  path: string;
  size: number;
  metadata?: Record<string, unknown>;
}

export interface RunArchiveManifest {
  schemaVersion: typeof RunArchiveSchemaVersion;
  runId: string;
  kind: RunArchiveKind;
  caseName: string;
  scriptVersion: string;
  status: RunArchiveStatus;
  startedAt: string;
  endedAt?: string;
  artifacts: RunArchiveArtifact[];
  secretScan: { status: "clean" | "blocked"; findings?: string[] };
}
