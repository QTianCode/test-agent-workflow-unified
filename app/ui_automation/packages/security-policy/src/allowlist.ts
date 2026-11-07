/** 公共后缀集（M0 简化版；M1 接入完整 public-suffix 列表） */
const KNOWN_PUBLIC_SUFFIXES = new Set([
  "com",
  "net",
  "org",
  "io",
  "co.uk",
  "co.jp",
  "gov.uk",
  "ac.cn",
  "com.cn",
]);

/** Built-in hosts required by the default local Web Harness profile. */
export const DEFAULT_ALLOWLIST_HOSTS = ["localhost", "rrzuji.com"] as const;

export interface AllowlistEntry {
  host: string;
}

export interface ParsedAllowlist {
  entries: AllowlistEntry[];
}

/** 解析 allowlist 配置，规范化为小写 host */
export function parseAllowlist(raw: readonly string[]): ParsedAllowlist {
  const entries = raw
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0)
    .map((h) => ({ host: h }));
  return { entries };
}

/** Resolve the built-in profile plus comma-separated runtime additions. */
export function resolveAllowlist(raw?: string | readonly string[]): ParsedAllowlist {
  const extras = typeof raw === "string"
    ? raw.split(",")
    : (raw ?? []);
  return parseAllowlist([...DEFAULT_ALLOWLIST_HOSTS, ...extras]);
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

/** 校验单个 allowlist 项：拒绝过宽的公共后缀（设计文档 §11） */
export function validateAllowlistEntry(host: string): ValidationResult {
  const normalized = host.trim().toLowerCase();
  if (normalized.length === 0) {
    return { ok: false, reason: "empty host" };
  }
  if (KNOWN_PUBLIC_SUFFIXES.has(normalized)) {
    return {
      ok: false,
      reason: `'${normalized}' is a public suffix, too broad for allowlist`,
    };
  }
  return { ok: true };
}

/**
 * 判断 host 是否被 allowlist 允许。
 * 规则：host === allowedHost || host.endsWith("." + allowedHost)
 * 不用 eTLD+1 扩大匹配（设计文档 §11）。
 */
export function isHostAllowed(
  host: string,
  allowlist: ParsedAllowlist,
): boolean {
  const normalized = host.trim().toLowerCase();
  for (const entry of allowlist.entries) {
    if (normalized === entry.host) return true;
    if (normalized.endsWith("." + entry.host)) return true;
  }
  return false;
}
