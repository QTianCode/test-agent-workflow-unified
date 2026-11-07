import type { Page } from "playwright";
import { SubrequestGuard, type ParsedAllowlist } from "@ui-auto-agent/security-policy";

export async function installSubrequestGuard(
  page: Page,
  allowlist: ParsedAllowlist,
  onBlocked?: (entry: { url: string; method: string; reason: string }) => void,
): Promise<void> {
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    const result = SubrequestGuard.check(url, allowlist);
    if (!result.allowed) {
      onBlocked?.({ url, method: route.request().method(), reason: result.reason ?? "blocked by subrequest policy" });
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
}
