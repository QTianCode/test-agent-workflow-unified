import { isAbsolute, relative, resolve } from "node:path";
export function isSafeWorkspacePath(candidate: string, workspaceRoot: string, extraRoots: string[] = []): boolean {
  if (!isAbsolute(candidate)) return false;
  const target = resolve(candidate);
  return [workspaceRoot, ...extraRoots].some((root) => { const rel = relative(resolve(root), target); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); });
}
