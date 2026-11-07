import { readFileSync } from "node:fs";

export type Test34Environment = { phone?: string; password?: string };

function parseEnvFile(path: string): Record<string, string> {
  try {
    return Object.fromEntries(readFileSync(path, "utf8").split(/\r?\n/).flatMap((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return [];
      const separator = trimmed.indexOf("=");
      if (separator < 1) return [];
      const key = trimmed.slice(0, separator).trim();
      const rawValue = trimmed.slice(separator + 1).trim();
      const value = rawValue.length >= 2 && ((rawValue.startsWith('"') && rawValue.endsWith('"')) || (rawValue.startsWith("'") && rawValue.endsWith("'")))
        ? rawValue.slice(1, -1)
        : rawValue;
      return [[key, value]];
    }));
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
}

export function loadTest34Environment(path: string, environment: NodeJS.ProcessEnv = process.env): Test34Environment {
  const file = parseEnvFile(path);
  const phone = environment.TEST34_ADMIN_PHONE || file.TEST34_ADMIN_PHONE;
  const password = environment.TEST34_ADMIN_PASSWORD || file.TEST34_ADMIN_PASSWORD;
  return {
    ...(phone ? { phone } : {}),
    ...(password ? { password } : {}),
  };
}
