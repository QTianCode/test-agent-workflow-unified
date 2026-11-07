import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PlaywrightDriver } from "../src/index.js";

/**
 * url 断言匹配模式 — 覆盖带动态 query 参数的落地页。
 * 默认 exact 保持既有 Case 行为；contains/glob 用于 SPA 动态 URL。
 * glob 语义与 `wait { type: url }`（Playwright waitForURL）对齐。
 */

const HTML = `<!DOCTYPE html><html><body><div id="ok">landed</div></body></html>`;

let server: Server;
let baseUrl = "";
let driver: PlaywrightDriver;
const sessionId = "url-assertion-session";

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  driver = new PlaywrightDriver();
  await driver.createSession(sessionId);
});

afterAll(async () => {
  await driver.closeSession(sessionId);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("url assertion match modes", () => {
  it("fails an exact assertion when the landing URL carries a dynamic query parameter", async () => {
    await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: `${baseUrl}/super?page_id=42` });

    const exact = await driver.assert(sessionId, undefined, { kind: "url", expected: `${baseUrl}/super` });
    expect(exact.passed).toBe(false);
    expect(exact.actual).toBe(`${baseUrl}/super?page_id=42`);

    // 默认不传 match 时与 exact 等价，保证既有 Case 行为不变。
    const implicit = await driver.assert(sessionId, undefined, { kind: "url", expected: `${baseUrl}/super` });
    expect(implicit.passed).toBe(false);
  });

  it("passes with contains and glob against the same dynamic URL", async () => {
    await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: `${baseUrl}/super?page_id=42` });

    await expect(driver.assert(sessionId, undefined, { kind: "url", expected: "/super", match: "contains" }))
      .resolves.toMatchObject({ passed: true });
    await expect(driver.assert(sessionId, undefined, { kind: "url", expected: "**/super?page_id=*", match: "glob" }))
      .resolves.toMatchObject({ passed: true });
    await expect(driver.assert(sessionId, undefined, { kind: "url", expected: `${baseUrl}/super?page_id=42`, match: "exact" }))
      .resolves.toMatchObject({ passed: true });
  });

  it("keeps glob path-segment semantics so * does not cross a slash", async () => {
    await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: `${baseUrl}/super/v4-order/index` });

    await expect(driver.assert(sessionId, undefined, { kind: "url", expected: "**/super/**", match: "glob" }))
      .resolves.toMatchObject({ passed: true });
    // 单 * 不跨 `/`，因此无法匹配两级路径。
    await expect(driver.assert(sessionId, undefined, { kind: "url", expected: `${baseUrl}/super/*`, match: "glob" }))
      .resolves.toMatchObject({ passed: false });
    await expect(driver.assert(sessionId, undefined, { kind: "url", expected: "**/absent/**", match: "glob" }))
      .resolves.toMatchObject({ passed: false });
  });
});
