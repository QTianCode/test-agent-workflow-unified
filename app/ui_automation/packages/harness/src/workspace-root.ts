import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type WorkspaceRootSource = "explicit" | "env" | "marker" | "cwd";

export type WorkspaceRootResolution =
  | { ok: true; workspaceRoot: string; source: WorkspaceRootSource }
  | { ok: false; source: WorkspaceRootSource; error: { code: "WORKSPACE_ROOT_NOT_FOUND"; message: string; path: string } };

export function resolveWorkspaceRoot(options: {
  workspaceRoot?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
} = {}): WorkspaceRootResolution {
  const cwd = resolve(options.cwd ?? process.cwd());
  const explicit = options.workspaceRoot;
  const configured = explicit ?? options.env?.UI_AUTO_AGENT_WORKSPACE_ROOT ?? process.env.UI_AUTO_AGENT_WORKSPACE_ROOT;
  const source: WorkspaceRootSource = explicit !== undefined ? "explicit" : configured !== undefined ? "env" : "cwd";
  if (configured !== undefined && configured.trim() !== "") {
    const workspaceRoot = resolve(cwd, configured);
    if (!isDirectory(workspaceRoot)) return notFound(source, workspaceRoot);
    return { ok: true, workspaceRoot, source };
  }

  if (!isDirectory(cwd)) return notFound("cwd", cwd);
  let current = cwd;
  while (true) {
    if (existsSync(join(current, "pnpm-workspace.yaml")) && existsSync(join(current, "packages", "mcp-server", "package.json"))) {
      return { ok: true, workspaceRoot: current, source: "marker" };
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return { ok: true, workspaceRoot: cwd, source: "cwd" };
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function notFound(source: WorkspaceRootSource, path: string): WorkspaceRootResolution {
  return { ok: false, source, error: { code: "WORKSPACE_ROOT_NOT_FOUND", message: `Workspace root directory not found: ${path}`, path } };
}
