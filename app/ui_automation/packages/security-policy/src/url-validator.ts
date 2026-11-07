import { isHostAllowed, type ParsedAllowlist } from "./allowlist.js";

export interface UrlValidationResult {
  ok: boolean;
  reason?: string;
  host?: string;
}

function isPrivateIpv4(host: string): boolean {
  const octets = host.split(".").map((part) => Number(part));
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  if (octets[0] === 127 || octets[0] === 10) return true;
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  return octets[0] === 169 && octets[1] === 254;
}

function parseIpv6(host: string): bigint | undefined {
  let normalized = host.trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) normalized = normalized.slice(1, -1);
  const zoneIndex = normalized.indexOf("%");
  if (zoneIndex >= 0) normalized = normalized.slice(0, zoneIndex);
  if (!normalized.includes(":")) return undefined;

  const lastColon = normalized.lastIndexOf(":");
  if (normalized.includes(".") && lastColon >= 0) {
    const ipv4 = normalized.slice(lastColon + 1);
    const octets = ipv4.split(".").map((part) => Number(part));
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return undefined;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${high}:${low}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] === "" ? [] : halves[0].split(":");
  const right = halves.length === 2 && halves[1] !== "" ? halves[1].split(":") : [];
  const groups = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return undefined;
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

/** 判断 host 是否是私有/环回/保留地址（设计文档 §11） */
export function isPrivateHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();

  // localhost
  if (normalized === "localhost") return true;

  if (isPrivateIpv4(normalized)) return true;

  const ipv6 = parseIpv6(normalized);
  if (ipv6 !== undefined) {
    if (ipv6 === 1n) return true;
    const ulaPrefix = ipv6 >> 121n;
    if (ulaPrefix === 126n || ulaPrefix === 127n) return true; // fc00::/7
    if ((ipv6 >> 118n) === 0b1111111010n) return true; // fe80::/10
    if ((ipv6 >> 32n) === 0xffffn) {
      const mapped = Number(ipv6 & 0xffffffffn);
      const mappedHost = [mapped >>> 24, (mapped >>> 16) & 255, (mapped >>> 8) & 255, mapped & 255].join(".");
      return isPrivateIpv4(mappedHost);
    }
  }

  return false;
}

/**
 * 校验 URL — 设计文档 §11
 * - 只允许 http/https
 * - 拒绝公共 host，除非在 allowlist 中
 * - 拒绝私有/环回/保留地址，除非在 allowlist 中
 */
export function validateUrl(
  url: string,
  allowlist: ParsedAllowlist,
): UrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "invalid URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: `scheme '${parsed.protocol}' not allowed, only http/https`,
    };
  }

  const host = parsed.hostname.toLowerCase();

  if (isPrivateHost(host)) {
    if (isHostAllowed(host, allowlist)) {
      return { ok: true, host };
    }
    return {
      ok: false,
      reason: `host '${host}' is private/loopback/reserved and not in allowlist`,
      host,
    };
  }

  if (!isHostAllowed(host, allowlist)) {
    return {
      ok: false,
      reason: `host '${host}' is not in allowlist`,
      host,
    };
  }

  return { ok: true, host };
}
