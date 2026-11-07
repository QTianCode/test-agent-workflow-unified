import { describe, it, expect } from "vitest";
import { validateUrl, isPrivateHost } from "../src/url-validator.js";
import { parseAllowlist } from "../src/allowlist.js";

const emptyAllow = parseAllowlist([]);

describe("validateUrl", () => {
  it("rejects public hosts unless they are explicitly allowlisted", () => {
    expect(validateUrl("https://example.com/path", emptyAllow)).toMatchObject({
      ok: false,
      host: "example.com",
    });
  });

  it("allows an explicitly allowlisted public host and its subdomains only", () => {
    const allow = parseAllowlist(["example.com"]);

    expect(validateUrl("https://example.com/path", allow).ok).toBe(true);
    expect(validateUrl("https://api.example.com/path", allow).ok).toBe(true);
    expect(validateUrl("https://evil-example.com/path", allow).ok).toBe(false);
  });

  it("rejects a public host that is not in a non-empty allowlist", () => {
    const result = validateUrl("https://example.com/path", parseAllowlist(["localhost"]));
    expect(result.ok).toBe(false);
  });
  it("allows an explicitly allowlisted https public host", () => {
    const allow = parseAllowlist(["example.com"]);
    const result = validateUrl("https://example.com/page", emptyAllow);
    expect(result.ok).toBe(false);
    expect(validateUrl("https://example.com/page", allow).ok).toBe(true);
  });

  it("allows an explicitly allowlisted http public host", () => {
    const result = validateUrl("http://example.com", parseAllowlist(["example.com"]));
    expect(result.ok).toBe(true);
  });

  it("rejects non-http schemes", () => {
    expect(validateUrl("file:///etc/passwd", emptyAllow).ok).toBe(false);
    expect(validateUrl("ftp://example.com", emptyAllow).ok).toBe(false);
    expect(validateUrl("javascript:alert(1)", emptyAllow).ok).toBe(false);
  });

  it("rejects localhost without allowlist", () => {
    expect(validateUrl("http://localhost:3000", emptyAllow).ok).toBe(false);
  });

  it("allows localhost with allowlist", () => {
    const allow = parseAllowlist(["localhost"]);
    expect(validateUrl("http://localhost:3000", allow).ok).toBe(true);
  });

  it("rejects 127.0.0.1 without allowlist", () => {
    expect(validateUrl("http://127.0.0.1", emptyAllow).ok).toBe(false);
  });

  it("rejects private 10.x without allowlist", () => {
    expect(validateUrl("http://10.0.0.1", emptyAllow).ok).toBe(false);
  });

  it("rejects private 192.168.x without allowlist", () => {
    expect(validateUrl("http://192.168.1.1", emptyAllow).ok).toBe(false);
  });

  it("rejects IPv6 loopback ::1 without allowlist", () => {
    expect(validateUrl("http://[::1]", emptyAllow).ok).toBe(false);
  });

  it("rejects IPv6 ULA and link-local hosts without allowlist", () => {
    expect(validateUrl("http://[fc00::1]", emptyAllow).ok).toBe(false);
    expect(validateUrl("http://[fe80::1]", emptyAllow).ok).toBe(false);
  });

  it("rejects IPv4-mapped IPv6 private hosts without allowlist", () => {
    expect(validateUrl("http://[::ffff:127.0.0.1]", emptyAllow).ok).toBe(false);
    expect(validateUrl("http://[::ffff:10.0.0.1]", emptyAllow).ok).toBe(false);
  });
});

describe("isPrivateHost", () => {
  it("detects 127.0.0.1", () => {
    expect(isPrivateHost("127.0.0.1")).toBe(true);
  });

  it("detects 10.0.0.1", () => {
    expect(isPrivateHost("10.0.0.1")).toBe(true);
  });

  it("detects 172.16.0.1", () => {
    expect(isPrivateHost("172.16.0.1")).toBe(true);
  });

  it("detects 192.168.1.1", () => {
    expect(isPrivateHost("192.168.1.1")).toBe(true);
  });

  it("does not flag example.com", () => {
    expect(isPrivateHost("example.com")).toBe(false);
  });

  it.each(["fc00::1", "fd12:3456::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1"]) (
    "detects private IPv6 host %s",
    (host) => {
      expect(isPrivateHost(host)).toBe(true);
    },
  );

  it("does not flag public IPv6 host", () => {
    expect(isPrivateHost("2001:4860:4860::8888")).toBe(false);
  });
});
