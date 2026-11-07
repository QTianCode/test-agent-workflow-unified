import { describe, expect, it } from "vitest";
import { DEFAULT_ALLOWLIST_HOSTS, parseAllowlist } from "../src/allowlist.js";
import { SubrequestGuard } from "../src/subrequest-policy.js";

describe("SubrequestGuard", () => {
  it("allows public non-private targets (not SSRF-relevant)", () => {
    expect(SubrequestGuard.check("https://cdn.example.com/lib.js", parseAllowlist([]))).toMatchObject({
      allowed: true,
    });
  });

  it("allows an explicitly allowlisted public host and its subdomains", () => {
    const allow = parseAllowlist(["example.com"]);

    expect(SubrequestGuard.check("https://example.com/lib.js", allow).allowed).toBe(true);
    expect(SubrequestGuard.check("https://cdn.example.com/lib.js", allow).allowed).toBe(true);
    // 公网非 private host 放行（SSRF 防护只针对 private/loopback）
    expect(SubrequestGuard.check("https://evil-example.com/lib.js", allow).allowed).toBe(true);
  });

  it("allows rrzuji API subrequests through the built-in profile", () => {
    const allow = parseAllowlist(DEFAULT_ALLOWLIST_HOSTS);
    expect(SubrequestGuard.check("https://test1-go-micro.rrzuji.com/order/v3orderList", allow).allowed).toBe(true);
    expect(SubrequestGuard.check("https://test1-go-mid.rrzuji.com/component/filter", allow).allowed).toBe(true);
  });

  it("blocks private targets unless explicitly allowed", () => {
    expect(SubrequestGuard.check("http://10.0.0.1/secret", parseAllowlist([])).allowed).toBe(false);
    expect(SubrequestGuard.check("http://10.0.0.1/secret", parseAllowlist(["10.0.0.1"])).allowed).toBe(true);
  });

  it("allows browser-internal navigation intermediates such as about:blank", () => {
    expect(SubrequestGuard.check("about:blank", parseAllowlist([])).allowed).toBe(true);
    expect(SubrequestGuard.check("about:srcdoc", parseAllowlist([])).allowed).toBe(true);
  });
});
