import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PlaywrightDriver } from "../src/index.js";

let server: Server;
let baseUrl: string;
let driver: PlaywrightDriver;

beforeAll(async () => {
  server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<!doctype html><body><div id="list"></div><script>
      let count = 0;
      const append = () => {
        for (let index = 0; index < 5; index += 1) {
          count += 1;
          const item = document.createElement("div");
          item.textContent = "Item " + count;
          item.style.height = "300px";
          document.querySelector("#list").appendChild(item);
        }
      };
      append();
      window.addEventListener("scroll", () => { if (count < 15) append(); });
    </script></body>`);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  driver = new PlaywrightDriver();
});

afterAll(async () => {
  await driver.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("virtual-list scrolling", () => {
  it("finds a dynamically rendered target within the explicit scroll budget", async () => {
    await driver.createSession("scroll-success");
    await driver.action("scroll-success", undefined, undefined, { kind: "navigate", url: baseUrl });

    await expect(driver.action("scroll-success", undefined, undefined, {
      kind: "scroll_until_visible",
      locator: { kind: "text", text: "Item 12" },
      maxScrolls: 3,
      stepY: 1600,
    })).resolves.toMatchObject({ data: { scrolls: expect.any(Number) } });
  });

  it("returns NOT_FOUND after exhausting the scroll budget", async () => {
    await driver.createSession("scroll-missing");
    await driver.action("scroll-missing", undefined, undefined, { kind: "navigate", url: baseUrl });

    await expect(driver.action("scroll-missing", undefined, undefined, {
      kind: "scroll_until_visible",
      locator: { kind: "text", text: "Item 999" },
      maxScrolls: 2,
      stepY: 800,
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
