import { describe, expect, it, vi } from "vitest";
import dns from "node:dns";
import { checkDnsRebinding } from "../src/dns-check.js";

describe("checkDnsRebinding", () => {
  it("allows unresolved hosts using URL host fallback", async () => {
    const notFound = Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    const resolve4 = vi.spyOn(dns.promises, "resolve4").mockRejectedValue(notFound);
    const resolve6 = vi.spyOn(dns.promises, "resolve6").mockRejectedValue(notFound);
    const result = await checkDnsRebinding("definitely-invalid.example");
    expect(result.ok).toBe(true);
    expect(result.warning).toBeUndefined();
    resolve4.mockRestore();
    resolve6.mockRestore();
  });

  it("rejects a public host resolving to a private address", async () => {
    const resolve4 = vi.spyOn(dns.promises, "resolve4").mockResolvedValue(["10.0.0.1"]);
    const resolve6 = vi.spyOn(dns.promises, "resolve6").mockRejectedValue(
      Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }),
    );
    await expect(checkDnsRebinding("public.example")).resolves.toMatchObject({ ok: false });
    resolve4.mockRestore();
    resolve6.mockRestore();
  });

  it("rejects a public host resolving to a private IPv6 address", async () => {
    const resolve4 = vi.spyOn(dns.promises, "resolve4").mockResolvedValue(["93.184.216.34"]);
    const resolve6 = vi.spyOn(dns.promises, "resolve6").mockResolvedValue(["fd00::1"]);
    await expect(checkDnsRebinding("public.example")).resolves.toMatchObject({ ok: false });
    resolve4.mockRestore();
    resolve6.mockRestore();
  });

  it("returns a warning when DNS lookup fails", async () => {
    const timeout = Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" });
    const resolve4 = vi.spyOn(dns.promises, "resolve4").mockRejectedValue(timeout);
    const resolve6 = vi.spyOn(dns.promises, "resolve6").mockRejectedValue(timeout);
    await expect(checkDnsRebinding("public.example")).resolves.toMatchObject({
      ok: true,
      warning: "DNS lookup failed; URL host validation is the fallback",
    });
    resolve4.mockRestore();
    resolve6.mockRestore();
  });
});
