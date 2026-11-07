import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export class ScriptStore {
  readonly root: string;
  constructor(root: string) { this.root = resolve(root); }
  private path(caseName: string, version: string): string { if (!/^[a-z0-9-]+$/.test(caseName) || !/^v\d{3}$/.test(version)) throw new Error("INVALID_SCRIPT"); return join(this.root, "cases", caseName, "scripts", `${version}.json`); }
  async write(caseName: string, version: string, script: Record<string, unknown>): Promise<void> {
    const path = this.path(caseName, version); await mkdir(join(this.root, "cases", caseName, "scripts"), { recursive: true });
    try {
      await writeFile(path, JSON.stringify(script, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST") throw new Error("CONFLICT");
      throw error;
    }
  }
  async read(caseName: string, version: string): Promise<Record<string, unknown>> { return JSON.parse(await readFile(this.path(caseName, version), "utf8")) as Record<string, unknown>; }
}
