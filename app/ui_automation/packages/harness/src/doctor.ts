export const VISION_SETUP_WARNING = "尚未配置内置视觉模型；如果主 Agent 不支持视觉，遇到定位失败时将无法自动恢复。";
export type DoctorStatus = "ready" | "needs-install" | "needs-browser" | "needs-build" | "blocked" | "failed";
export type DoctorChecks = Record<string, boolean> & { workspaceRoot?: boolean; playwrightPackage?: boolean; chromium?: boolean; dist?: boolean; pnpm?: boolean; node?: boolean };
export type DoctorDependencies = { access?: (path: string) => Promise<void>; readdir?: (path: string) => Promise<string[]>; readFile?: (path: string) => Promise<string | Uint8Array>; commandExists?: (command: string) => Promise<boolean> };
export type DoctorCheckedPaths = { workspaceRoot: string; playwrightManifestPath: string; playwrightPackagePath: string; browserPath: string; distPath: string; configPath: string };
export type DoctorResult = { workspaceRoot: string; checkedPaths: DoctorCheckedPaths; status: DoctorStatus; checks: DoctorChecks; installCommands: string[]; visionProviderConfigured: boolean; warnings: string[] };
import { access, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

type DoctorOptions = { workspaceRoot: string; checks?: Record<string, boolean>; vision?: { endpoint?: string; apiKeyConfigured?: boolean }; environment?: Record<string, string | undefined>; platform?: NodeJS.Platform; dependencies?: DoctorDependencies };
export async function evaluateEnvironment(options: DoctorOptions): Promise<DoctorResult> {
  const suppliedChecks = options.checks;
  const checks = suppliedChecks ?? await detectChecks(options.workspaceRoot, options);
  const status = suppliedChecks === undefined ? statusForChecks(checks) : (Object.values(checks).every(Boolean) ? "ready" : "needs-install");
  const vision = options.vision ?? await detectVisionConfig(options.workspaceRoot, options.environment, options.dependencies?.readFile);
  const visionProviderConfigured = vision.apiKeyConfigured === true && typeof vision.endpoint === "string";
  const warnings = visionProviderConfigured ? [] : [VISION_SETUP_WARNING];
  const checkedPaths = getCheckedPaths(options.workspaceRoot, options);
  if (suppliedChecks !== undefined) return { workspaceRoot: options.workspaceRoot, checkedPaths, status, checks, installCommands: [], visionProviderConfigured, warnings };
  const installCommands = [] as string[];
  if (!checks.playwrightPackage) installCommands.push("pnpm install");
  if (!checks.pnpm) installCommands.push("corepack enable && corepack prepare pnpm@10 --activate");
  if (!checks.chromium) installCommands.push("pnpm --filter @ui-auto-agent/web-driver exec playwright install chromium");
  if (!checks.dist) installCommands.push("pnpm build");
  return { workspaceRoot: options.workspaceRoot, checkedPaths, status, checks, installCommands, visionProviderConfigured, warnings };
}

function getCheckedPaths(workspaceRoot: string, options: DoctorOptions): DoctorCheckedPaths {
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  return {
    workspaceRoot,
    playwrightManifestPath: join(workspaceRoot, "packages", "web-driver", "package.json"),
    playwrightPackagePath: join(workspaceRoot, "packages", "web-driver", "node_modules", "playwright", "package.json"),
    browserPath: browserPath(workspaceRoot, platform, environment),
    distPath: join(workspaceRoot, "packages", "mcp-server", "dist", "src", "index.js"),
    configPath: join(workspaceRoot, "ui-auto-agent.config.yaml"),
  };
}

function statusForChecks(checks: DoctorChecks): DoctorStatus {
  if (!checks.workspaceRoot || !checks.playwrightPackage || !checks.pnpm || !checks.node) return "needs-install";
  if (!checks.chromium) return "needs-browser";
  if (!checks.dist) return "needs-build";
  return "ready";
}

async function detectVisionConfig(workspaceRoot: string, environment?: Record<string, string | undefined>, read?: DoctorDependencies["readFile"]): Promise<{ endpoint?: string; apiKeyConfigured: boolean }> {
  try {
    const readConfig = read ?? (async (path: string) => await readFile(path, "utf8"));
    const raw = parseYaml(String(await readConfig(join(workspaceRoot, "ui-auto-agent.config.yaml")))) as { vision?: Record<string, unknown> } | null;
    const vision = raw?.vision;
    if (vision === undefined) return { apiKeyConfigured: false };
    const endpoint = typeof vision.endpoint === "string" ? vision.endpoint : typeof vision.baseUrl === "string" ? vision.baseUrl : undefined;
    const directApiKey = typeof vision.apiKey === "string" && vision.apiKey.length > 0;
    const apiKeyEnv = typeof vision.apiKeyEnv === "string" ? vision.apiKeyEnv : undefined;
    return { ...(endpoint === undefined ? {} : { endpoint }), apiKeyConfigured: directApiKey || (apiKeyEnv !== undefined && Boolean((environment ?? process.env)[apiKeyEnv])) };
  } catch {
    return { apiKeyConfigured: false };
  }
}

async function detectChecks(workspaceRoot: string, options: DoctorOptions): Promise<DoctorChecks> {
  const deps = options.dependencies ?? {};
  const accessPath = deps.access ?? (async (path: string) => { await access(path); });
  const readDirectory = deps.readdir ?? (async (path: string) => (await readdir(path)).map(String));
  const read = deps.readFile ?? (async (path: string) => await readFile(path, "utf8"));
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const workspaceOk = await canAccess(workspaceRoot, accessPath);
  const packageManifestPath = join(workspaceRoot, "packages", "web-driver", "package.json");
  const playwrightPackagePath = join(workspaceRoot, "packages", "web-driver", "node_modules", "playwright", "package.json");
  const playwrightPackage = await hasPlaywrightPackage(packageManifestPath, playwrightPackagePath, read, accessPath);
  const browserRoot = browserPath(workspaceRoot, platform, environment);
  const chromium = await canAccess(browserRoot, accessPath) && await hasChromiumInstall(browserRoot, readDirectory);
  const dist = await canAccess(join(workspaceRoot, "packages", "mcp-server", "dist", "src", "index.js"), accessPath);
  const commandExists = deps.commandExists ?? ((command: string) => defaultCommandExists(command, environment, platform, accessPath));
  return { workspaceRoot: workspaceOk, playwrightPackage, chromium, dist, pnpm: await commandExists("pnpm"), node: Number(process.versions.node.split(".")[0]) >= 20 };
}
async function hasPlaywrightPackage(packageManifestPath: string, installedPath: string, read: NonNullable<DoctorDependencies["readFile"]>, accessPath: NonNullable<DoctorDependencies["access"]>): Promise<boolean> {
  try {
    const packageManifest = JSON.parse(String(await read(packageManifestPath))) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
    const expected = packageManifest.dependencies?.playwright ?? packageManifest.devDependencies?.playwright;
    if (typeof expected !== "string") return false;
    await accessPath(installedPath);
    const installed = JSON.parse(String(await read(installedPath))) as { version?: unknown };
    if (typeof installed.version !== "string") return false;
    if (expected === "workspace:*") return true;
    const expectedVersion = expected.match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    const installedVersion = installed.version.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))/);
    if (expectedVersion === null || installedVersion === null) return true;
    if (expected.startsWith("^")) return expectedVersion[1] === installedVersion[1];
    if (expected.startsWith("~")) return expectedVersion[1] === installedVersion[1] && expectedVersion[2] === installedVersion[2];
    return expectedVersion[0] === installedVersion[0];
  } catch { return false; }
}
function browserPath(workspaceRoot: string, platform: NodeJS.Platform, environment: Record<string, string | undefined>): string {
  if (environment.PLAYWRIGHT_BROWSERS_PATH === "0") return join(workspaceRoot, "packages", "web-driver", "node_modules", "playwright-core", ".local-browsers");
  if (environment.PLAYWRIGHT_BROWSERS_PATH) return environment.PLAYWRIGHT_BROWSERS_PATH;
  if (platform === "win32") return join(environment.LOCALAPPDATA ?? environment.USERPROFILE ?? "", "ms-playwright");
  if (platform === "darwin") return join(environment.HOME ?? "", "Library", "Caches", "ms-playwright");
  if (environment.XDG_CACHE_HOME) return join(environment.XDG_CACHE_HOME, "ms-playwright");
  return join(environment.HOME ?? "", ".cache", "ms-playwright");
}
async function canAccess(path: string, accessPath: (path: string) => Promise<void>): Promise<boolean> { try { await accessPath(path); return true; } catch { return false; } }
async function hasChromiumInstall(root: string, readDirectory: (path: string) => Promise<string[]>): Promise<boolean> {
  try { return (await readDirectory(root)).some((entry) => entry.toLowerCase().includes("chromium-")); } catch { return false; }
}
async function defaultCommandExists(command: string, environment: Record<string, string | undefined>, platform: NodeJS.Platform, accessPath: (path: string) => Promise<void>): Promise<boolean> {
  const pathValue = environment.PATH ?? "";
  const suffixes = platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const dir of pathValue.split(platform === "win32" ? ";" : ":")) for (const suffix of suffixes) if (await canAccess(join(dir, `${command}${suffix}`), accessPath)) return true;
  return false;
}
