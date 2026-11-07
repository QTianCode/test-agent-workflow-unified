const DEFAULT_REDACT_FIELDS = ["cookie", "authorization", "set-cookie", "token", "secret", "password"];

function configuredFields(): string[] {
  const extra = (process.env.REDACT_FIELDS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set([...DEFAULT_REDACT_FIELDS, ...extra])];
}

export const REDACTED_VALUE = "***REDACTED***";

export function redactValue(fieldName: string, value: string): string {
  const field = fieldName.toLowerCase();
  return configuredFields().some((needle) => field.includes(needle)) ? REDACTED_VALUE : value;
}
