import { isHostAllowed, type ParsedAllowlist } from "./allowlist.js";
import { isPrivateHost } from "./url-validator.js";

export interface SubrequestCheckResult {
  allowed: boolean;
  reason?: string;
}

export class SubrequestGuard {
  static check(url: string, allowlist: ParsedAllowlist): SubrequestCheckResult {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { allowed: false, reason: "invalid subrequest URL" };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      // 浏览器内部导航中间态(about:blank)与 srcdoc iframe(about:srcdoc)必须放行;
      // 否则 SPA 经 about:blank 的导航会被 route.abort 中断,页面卡在空白页
      if (parsed.protocol === "about:") return { allowed: true };
      return { allowed: false, reason: `scheme '${parsed.protocol}' not allowed` };
    }
    const host = parsed.hostname.toLowerCase();
    if (isHostAllowed(host, allowlist)) return { allowed: true };
    if (isPrivateHost(host)) {
      return { allowed: false, reason: `subrequest host '${host}' is private/loopback and not in allowlist` };
    }
    // 公网 host（非 private/loopback、非 allowlist）放行：
    // SSRF 风险仅来自 private/loopback 地址探测；拦截公网第三方资源会误伤真实页面的
    // CDN / 第三方脚本 / 鉴权续期请求，导致跨域 iframe 页面关键请求失败（如跳登录）。
    return { allowed: true };
  }
}
