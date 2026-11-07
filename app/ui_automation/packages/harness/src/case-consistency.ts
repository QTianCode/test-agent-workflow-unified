export type ConsistencyStatus = "confirmed" | "warning" | "blocked";

export function compareFrameTargets(left: { selector?: string; name?: string; urlPattern?: string }, right: { selector?: string; name?: string; urlPattern?: string }): Array<{ field: string; left: string; right: string }> {
  const findings: Array<{ field: string; left: string; right: string }> = [];
  for (const field of ["selector", "name", "urlPattern"] as const) {
    const a = left[field];
    const b = right[field];
    if (a !== b) findings.push({ field, left: a ?? "", right: b ?? "" });
  }
  return findings;
}

export function validateActionCapability(action: string, supportedActions: string[]): { status: ConsistencyStatus; action: string; message: string } {
  if (supportedActions.includes(action)) return { status: "confirmed", action, message: `action supported: ${action}` };
  return { status: "blocked", action, message: `action not supported: ${action}` };
}
