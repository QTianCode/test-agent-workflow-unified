import { describe, it, expect } from "vitest";
import {
  DEFAULT_ALLOWLIST_HOSTS,
  isHostAllowed,
  parseAllowlist,
  resolveAllowlist,
  validateAllowlistEntry,
} from "../src/allowlist.js";

describe("isHostAllowed", () => {
  const allow = parseAllowlist(["example.com", "localhost", "127.0.0.1"]);

  it("exact match passes", () => {
    expect(isHostAllowed("example.com", allow)).toBe(true);
  });

  it("subdomain match passes", () => {
    expect(isHostAllowed("api.example.com", allow)).toBe(true);
    expect(isHostAllowed("a.b.example.com", allow)).toBe(true);
  });

  it("evil-example.com does NOT match example.com", () => {
    expect(isHostAllowed("evil-example.com", allow)).toBe(false);
  });

  it("localhost exact match", () => {
    expect(isHostAllowed("localhost", allow)).toBe(true);
  });

  it("not in allowlist is rejected", () => {
    expect(isHostAllowed("evil.com", allow)).toBe(false);
  });

  it("allows rrzuji.com and its subdomains through the built-in profile", () => {
    const builtIn = parseAllowlist(DEFAULT_ALLOWLIST_HOSTS);
    expect(isHostAllowed("rrzuji.com", builtIn)).toBe(true);
    expect(isHostAllowed("test1-go-micro.rrzuji.com", builtIn)).toBe(true);
    expect(isHostAllowed("evil-rrzuji.com", builtIn)).toBe(false);
  });

  it("merges runtime extras with the built-in profile", () => {
    const resolved = resolveAllowlist("img1.rrzuji.cn, at.alicdn.com");
    expect(isHostAllowed("test1-go-mid.rrzuji.com", resolved)).toBe(true);
    expect(isHostAllowed("img1.rrzuji.cn", resolved)).toBe(true);
    expect(isHostAllowed("at.alicdn.com", resolved)).toBe(true);
  });
});

describe("validateAllowlistEntry", () => {
  it("rejects bare public suffix 'com'", () => {
    const result = validateAllowlistEntry("com");
    expect(result.ok).toBe(false);
  });

  it("rejects bare public suffix 'co.uk'", () => {
    const result = validateAllowlistEntry("co.uk");
    expect(result.ok).toBe(false);
  });

  it("accepts example.com", () => {
    const result = validateAllowlistEntry("example.com");
    expect(result.ok).toBe(true);
  });

  it("accepts localhost", () => {
    const result = validateAllowlistEntry("localhost");
    expect(result.ok).toBe(true);
  });
});
