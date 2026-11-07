import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseScript, type AutomationScript } from "@ui-auto-agent/automation-script";

export class McpScriptStore {
  readonly root: string;

  constructor(workspaceRoot: string) {
    this.root = resolve(workspaceRoot, "data", "scripts");
  }

  async load(): Promise<Map<string, AutomationScript>> {
    const scripts = new Map<string, AutomationScript>();
    let entries;
    try { entries = await readdir(this.root, { withFileTypes: true }); }
    catch (error) { if (isMissing(error)) return scripts; throw error; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const script = parseScript(JSON.parse(await readFile(join(this.root, entry.name), "utf8")));
        scripts.set(script.id, script);
      } catch { /* ignore malformed artifacts; validation remains explicit on save */ }
    }
    return scripts;
  }

  async write(script: AutomationScript): Promise<void> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(script.id)) throw new Error("INVALID_SCRIPT");
    await mkdir(this.root, { recursive: true });
    const path = join(this.root, `${script.id}.json`);
    try {
      await writeFile(path, `${JSON.stringify(script, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (isExists(error)) throw new Error("CONFLICT");
      throw error;
    }
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}
