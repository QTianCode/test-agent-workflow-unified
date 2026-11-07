import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  parseCaseDefinition,
  parseCaseVersion,
  parseCurrentPointer,
  type CaseDefinition,
  type CaseVersion,
  type CurrentPointer,
} from "./case-schema.js";

export type CaseStoreErrorCode = "NOT_FOUND" | "CONFLICT" | "INVALID_CASE";

export class CaseStoreError extends Error {
  readonly code: CaseStoreErrorCode;

  constructor(code: CaseStoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CaseStoreError";
    this.code = code;
  }
}

export type CaseStoreOptions = {
  workspaceRoot: string;
  templatesDir?: string;
  examplesDir?: string;
  casesDir?: string;
};

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function assertName(name: string): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new CaseStoreError("INVALID_CASE", `invalid case name '${name}'`);
  }
}

function collectCauseMessages(error: unknown): string {
  const messages: string[] = [];
  const seen = new Set<string>();
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    const message = current.message.trim();
    if (!message || seen.has(message)) continue;
    seen.add(message);
    // 内层消息可能自带 "INVALID_CASE " 前缀，合并时去掉，避免与 code 重复。
    messages.push(message.replace(/^INVALID_CASE\s+/, ""));
  }
  return messages.join("; ");
}

function asInvalidCase(label: string, error: unknown): CaseStoreError {
  if (error instanceof CaseStoreError) return error;
  const detail = collectCauseMessages(error);
  const message = detail ? `invalid ${label}: ${detail}` : `invalid ${label}`;
  return new CaseStoreError("INVALID_CASE", message, { cause: error });
}

async function listDirectories(root: string, excludes: ReadonlySet<string> = new Set()): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && !excludes.has(entry.name)).map((entry) => entry.name).sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

async function readDocument(path: string, label: string): Promise<unknown> {
  try {
    return parseYaml(await readFile(path, "utf8"));
  } catch (error) {
    if (isMissing(error)) throw new CaseStoreError("NOT_FOUND", `${label} not found`, { cause: error });
    throw asInvalidCase(label, error);
  }
}

async function ensureDirectory(path: string, label: string): Promise<void> {
  try {
    const entry = await stat(path);
    if (!entry.isDirectory()) throw new CaseStoreError("INVALID_CASE", `${label} is not a directory`);
  } catch (error) {
    if (isMissing(error)) throw new CaseStoreError("NOT_FOUND", `${label} not found`, { cause: error });
    throw error;
  }
}

export class CaseStore {
  readonly workspaceRoot: string;
  readonly templatesDir: string;
  readonly examplesDir: string;
  readonly casesDir: string;

  constructor(options: CaseStoreOptions) {
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.templatesDir = this.resolvePath(options.templatesDir, "cases", "templates");
    this.examplesDir = this.resolvePath(options.examplesDir, "cases", "examples");
    this.casesDir = this.resolvePath(options.casesDir, "cases");
  }

  async listTemplates(): Promise<string[]> { return listDirectories(this.templatesDir); }
  async listExamples(): Promise<string[]> { return listDirectories(this.examplesDir); }
  async listCases(): Promise<string[]> { return listDirectories(this.casesDir, new Set(["templates", "examples"])); }

  async getCase(name: string): Promise<CaseDefinition> { return this.validateCase(name); }
  async getTemplate(name: string): Promise<CaseDefinition> { return this.readDefinition(this.templatesDir, name, "template"); }
  async getExample(name: string): Promise<CaseDefinition> { return this.readDefinition(this.examplesDir, name, "example"); }

  async getCurrentExampleScript(name: string): Promise<CaseVersion> {
    assertName(name);
    const pointer = await this.readPointerFrom(this.examplesDir, name, "example");
    if (pointer.case !== name) throw new CaseStoreError("INVALID_CASE", `current pointer case mismatch for example '${name}'`);
    return this.readVersionFrom(this.examplesDir, name, pointer.currentVersion, "example");
  }

  async getCurrentScript(name: string): Promise<CaseVersion> {
    assertName(name);
    const pointer = await this.readCurrentPointer(name);
    if (pointer.case !== name) throw new CaseStoreError("INVALID_CASE", `current pointer case mismatch for '${name}'`);
    return this.readScriptVersion(name, pointer.currentVersion);
  }

  async readScriptVersion(name: string, version: string): Promise<CaseVersion> {
    assertName(name);
    if (!/^v\d{3}$/.test(version)) throw new CaseStoreError("INVALID_CASE", `invalid script version '${version}'`);
    const document = await readDocument(join(this.casesDir, name, "scripts", `${version}.json`), `script '${name}/${version}'`);
    try { return parseCaseVersion(document); } catch (error) { throw asInvalidCase(`script '${name}/${version}'`, error); }
  }

  async saveScriptVersion(name: string, version: CaseVersion): Promise<CaseVersion> {
    assertName(name);
    let parsed: CaseVersion;
    try { parsed = parseCaseVersion(version); } catch (error) { throw asInvalidCase(`script '${name}/${version.version}'`, error); }
    if (parsed.caseName !== name) {
      throw new CaseStoreError("INVALID_CASE", `script case '${parsed.caseName}' does not match '${name}'`);
    }
    await this.validateCase(name);
    const path = join(this.casesDir, name, "scripts", `${parsed.version}.json`);
    await mkdir(dirname(path), { recursive: true });
    try {
      await writeFile(path, JSON.stringify(parsed, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST") {
        throw new CaseStoreError("CONFLICT", `script '${name}/${parsed.version}' already exists`, { cause: error });
      }
      throw error;
    }
    return parsed;
  }

  async setCurrentVersion(name: string, version: string, reason?: string): Promise<CurrentPointer> {
    assertName(name);
    const script = await this.readScriptVersion(name, version);
    if (script.caseName !== name) {
      throw new CaseStoreError("INVALID_CASE", `script '${name}/${version}' belongs to '${script.caseName}'`);
    }
    const pointer = parseCurrentPointer({
      case: name,
      currentVersion: version,
      updatedAt: new Date().toISOString(),
      ...(reason === undefined ? {} : { reason }),
    });
    await writeFile(join(this.casesDir, name, "current.json"), JSON.stringify(pointer, null, 2) + "\n", "utf8");
    return pointer;
  }

  async validateCase(name: string): Promise<CaseDefinition> {
    assertName(name);
    let path = join(this.casesDir, name, "case.yaml");
    try { await stat(path); } catch (error) {
      if (!isMissing(error)) throw error;
      path = join(this.examplesDir, name, "case.yaml");
    }
    const document = await readDocument(path, `case '${name}'`);
    try { return parseCaseDefinition(document); } catch (error) { throw asInvalidCase(`case '${name}'`, error); }
  }

  async createFromTemplate(templateName: string, caseName: string): Promise<CaseDefinition> {
    assertName(templateName);
    assertName(caseName);
    const source = join(this.templatesDir, templateName);
    const destination = join(this.casesDir, caseName);
    await ensureDirectory(source, `template '${templateName}'`);
    try {
      await stat(destination);
      throw new CaseStoreError("CONFLICT", `case '${caseName}' already exists`);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await mkdir(dirname(destination), { recursive: true });
    try { await cp(source, destination, { recursive: true, errorOnExist: true }); }
    catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST") {
        throw new CaseStoreError("CONFLICT", `case '${caseName}' already exists`, { cause: error });
      }
      throw error;
    }
    try {
      await this.rewriteCopiedCase(templateName, caseName);
      return await this.validateCase(caseName);
    } catch (error) { throw asInvalidCase(`copied case '${caseName}'`, error); }
  }

  private resolvePath(value: string | undefined, ...fallback: string[]): string {
    if (value === undefined) return join(this.workspaceRoot, ...fallback);
    return isAbsolute(value) ? resolve(value) : resolve(this.workspaceRoot, value);
  }

  private async readCurrentPointer(name: string): Promise<CurrentPointer> {
    return this.readPointerFrom(this.casesDir, name, "case");
  }

  private async readDefinition(root: string, name: string, category: string): Promise<CaseDefinition> {
    assertName(name);
    const document = await readDocument(join(root, name, "case.yaml"), `${category} '${name}'`);
    try { return parseCaseDefinition(document); } catch (error) { throw asInvalidCase(`${category} '${name}'`, error); }
  }

  private async readPointerFrom(root: string, name: string, category: string): Promise<CurrentPointer> {
    assertName(name);
    const document = await readDocument(join(root, name, "current.json"), `current pointer ${category} '${name}'`);
    try { return parseCurrentPointer(document); } catch (error) { throw asInvalidCase(`current pointer ${category} '${name}'`, error); }
  }

  private async readVersionFrom(root: string, name: string, version: string, category: string): Promise<CaseVersion> {
    if (!/^v\d{3}$/.test(version)) throw new CaseStoreError("INVALID_CASE", `invalid script version '${version}'`);
    const document = await readDocument(join(root, name, "scripts", `${version}.json`), `${category} script '${name}/${version}'`);
    try { return parseCaseVersion(document); } catch (error) { throw asInvalidCase(`${category} script '${name}/${version}'`, error); }
  }

  private async rewriteCopiedCase(templateName: string, caseName: string): Promise<void> {
    const casePath = join(this.casesDir, caseName, "case.yaml");
    const definition = parseCaseDefinition(await readDocument(casePath, `template case '${templateName}'`));
    await writeFile(casePath, stringifyYaml({ ...definition, name: caseName }), "utf8");

    const currentPath = join(this.casesDir, caseName, "current.json");
    const pointer = parseCurrentPointer(await readDocument(currentPath, `current pointer '${templateName}'`));
    await writeFile(currentPath, JSON.stringify({ ...pointer, case: caseName }, null, 2) + "\n", "utf8");

    const scriptsDir = join(this.casesDir, caseName, "scripts");
    for (const entry of await readdir(scriptsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const path = join(scriptsDir, entry.name);
      const version = parseCaseVersion(await readDocument(path, `script '${templateName}/${entry.name}'`));
      const script = { ...version.script } as Record<string, unknown>;
      if (typeof script.id === "string" && script.id.startsWith(`${templateName}-`)) {
        script.id = `${caseName}-${script.id.slice(templateName.length + 1)}`;
      }
      await writeFile(path, JSON.stringify({ ...version, caseName, script }, null, 2) + "\n", "utf8");
    }
  }
}
