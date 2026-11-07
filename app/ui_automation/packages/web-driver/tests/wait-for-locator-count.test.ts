import { describe, expect, it } from "vitest";
import type { Locator as PlaywrightLocator } from "playwright";
import { waitForLocatorCount } from "../src/locate.js";

/** 最小 mock：只实现 count()，返回预设的计数序列。 */
function countSequence(sequence: number[]): PlaywrightLocator {
  let calls = 0;
  return {
    count: async () => sequence[Math.min(calls++, sequence.length - 1)],
  } as unknown as PlaywrightLocator;
}

describe("waitForLocatorCount", () => {
  it("目标立即出现时不等待", async () => {
    const locator = countSequence([1]);
    await expect(waitForLocatorCount(locator, { appearPollMs: 100, pollIntervalMs: 5 })).resolves.toBe(1);
  });

  it("目标稍后出现时出现即停", async () => {
    const locator = countSequence([0, 0, 1]);
    await expect(waitForLocatorCount(locator, { appearPollMs: 500, pollIntervalMs: 5 })).resolves.toBe(1);
  });

  it("目标一直不出现时超时返回 0(交由调用方走 NOT_FOUND 语义)", async () => {
    const locator = countSequence([0]);
    await expect(waitForLocatorCount(locator, { appearPollMs: 30, pollIntervalMs: 5 })).resolves.toBe(0);
  });

  it("默认预算内不引入 Playwright 30s 超时", async () => {
    // 默认 appearPollMs=2000：验证参数生效即可，不实际等 2s。
    const locator = countSequence([0]);
    const started = Date.now();
    await waitForLocatorCount(locator, { appearPollMs: 20, pollIntervalMs: 5 });
    expect(Date.now() - started).toBeLessThan(500);
  });
});
