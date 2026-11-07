import { promises as dns } from "node:dns";
import { isPrivateHost } from "./url-validator.js";
import { isHostAllowed, type ParsedAllowlist } from "./allowlist.js";

export interface DnsCheckResult {
  ok: boolean;
  host: string;
  addresses: string[];
  reason?: string;
  warning?: string;
}

function isExpectedNoRecordError(reason: unknown): boolean {
  if (typeof reason !== "object" || reason === null || !("code" in reason)) return false;
  const code = (reason as { code?: unknown }).code;
  return code === "ENOTFOUND" || code === "NXDOMAIN" || code === "ENODATA";
}

/** 解析 host 后校验所有 A/AAAA 记录，阻断 DNS rebinding 到私有地址。 */
export async function checkDnsRebinding(host: string, allowlist?: ParsedAllowlist): Promise<DnsCheckResult> {
  const normalized = host.trim().toLowerCase();
  const [ipv4Result, ipv6Result] = await Promise.allSettled([dns.resolve4(normalized), dns.resolve6(normalized)]);
  const addresses = [
    ...(ipv4Result.status === "fulfilled" ? ipv4Result.value : []),
    ...(ipv6Result.status === "fulfilled" ? ipv6Result.value : []),
  ];
  const privateAddress = addresses.find((address) => isPrivateHost(address));
  if (privateAddress !== undefined && !(allowlist !== undefined && isHostAllowed(normalized, allowlist))) {
    return {
      ok: false,
      host: normalized,
      addresses,
      reason: `DNS resolved '${normalized}' to private address '${privateAddress}'`,
    };
  }
  if (addresses.length === 0) {
    // DNS 暂时不可用时，回退到 URL host 校验，但显式保留告警供调用方记录。
    const failures = [ipv4Result, ipv6Result]
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason);
    const warning = failures.some((reason) => !isExpectedNoRecordError(reason))
      ? "DNS lookup failed; URL host validation is the fallback"
      : undefined;
    return warning === undefined
      ? { ok: true, host: normalized, addresses }
      : { ok: true, host: normalized, addresses, warning };
  }
  return { ok: true, host: normalized, addresses };
}
