import { writeFile } from "node:fs/promises";
import type { TaskAggregate } from "./metrics.js";

export interface BenchmarkReportArtifact {
  allPassed: boolean;
  aggregates: TaskAggregate[];
}

export async function writeBenchmarkReport(
  report: BenchmarkReportArtifact,
  filePath: string,
): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}
