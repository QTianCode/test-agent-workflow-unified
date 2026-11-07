import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Locator, Snapshot } from "@ui-auto-agent/driver-contract";
import { PlaywrightDriver } from "../src/index.js";

const HTML = `<!DOCTYPE html>
<html><body>
  <button id="role-target" aria-label="Role target" data-source="role">Role target</button>
  <div id="text-target" data-source="text">Text locator target</div>
  <label for="label-target">Label target</label>
  <input id="label-target" data-source="label" value="label-value">
  <div id="testid-target" data-testid="test-target" data-source="testId">Test id target</div>
  <div id="xpath-target" data-source="xpath">XPath target</div>
  <div id="coord-target" data-source="coord" style="width: 120px; height: 40px;">Coordinate target</div>
  <div class="duplicate" data-source="duplicate-a">Duplicate A</div>
  <div class="duplicate" data-source="duplicate-b">Duplicate B</div>
  <input id="agree" type="checkbox" aria-label="Agree">
  <iframe id="read-frame" title="read frame" srcdoc="<button id='frame-target' data-source='frame'>Frame target</button>"></iframe>
</body></html>`;

let server: Server;
let baseUrl = "";
let driver: PlaywrightDriver;
const sessionId = "locator-errors-session";

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://localhost:${address.port}/`;
  driver = new PlaywrightDriver();
  await driver.createSession(sessionId);
});

beforeEach(async () => {
  await driver.action(sessionId, undefined, undefined, { kind: "navigate", url: baseUrl });
});

afterAll(async () => {
  await driver.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function readAttr(locator: Locator, attrs: string[]) {
  return await driver.observe(sessionId, undefined, { kind: "read_attr", locator, attrs }) as { values: Record<string, string | null> };
}

describe("web-driver locator and error contracts", () => {
  it("reads attributes through semantic, web, and frame locators", async () => {
    const cases = [
      { locator: { kind: "role", role: "button", name: "Role target" } as const, source: "role" },
      { locator: { kind: "text", text: "Text locator target", exact: true } as const, source: "text" },
      { locator: { kind: "label", label: "Label target" } as const, source: "label" },
      { locator: { kind: "testId", id: "test-target" } as const, source: "testId" },
      { locator: { kind: "xpath", expr: "//div[@id='xpath-target']" } as const, source: "xpath" },
    ];

    for (const testCase of cases) {
      await expect(readAttr(testCase.locator, ["data-source"]))
        .resolves.toEqual({ values: { "data-source": testCase.source } });
    }

    await expect(readAttr({
      kind: "frame",
      selector: "#read-frame",
      locator: { kind: "css", selector: "#frame-target" },
    }, ["data-source"])).resolves.toEqual({ values: { "data-source": "frame" } });
  });

  it("rejects ambiguous read_attr matches and validates ref snapshotId", async () => {
    await expect(readAttr({ kind: "css", selector: ".duplicate" }, ["data-source"]))
      .rejects.toMatchObject({ code: "AMBIGUOUS_LOCATOR" });

    const first = await driver.snapshot(sessionId);
    const node = findNode(first, "Role target");
    expect(node).toBeDefined();
    await expect(readAttr({ kind: "ref", ref: node!.ref, snapshotId: first.snapshotId }, ["data-source"]))
      .resolves.toEqual({ values: { "data-source": "role" } });

    await driver.snapshot(sessionId);
    await expect(readAttr({ kind: "ref", ref: node!.ref, snapshotId: first.snapshotId }, ["data-source"]))
      .rejects.toMatchObject({ code: "STALE_REF" });
  });

  it("reads boolean state properties (checked) via read_attr", async () => {
    // 初始未勾选 → checked 应为 "false"（读 DOM property，而非 getAttribute 的 null）
    await expect(readAttr({ kind: "css", selector: "#agree" }, ["checked"]))
      .resolves.toEqual({ values: { checked: "false" } });
    // 勾选后 → "true"
    await driver.action(sessionId, undefined, undefined, {
      kind: "toggle",
      locator: { kind: "css", selector: "#agree" },
      checked: true,
    });
    await expect(readAttr({ kind: "css", selector: "#agree" }, ["checked"]))
      .resolves.toEqual({ values: { checked: "true" } });
  });

  it("resolves coord to a real element ref and never returns a pseudo ref", async () => {
    const snapshot = await driver.snapshot(sessionId);
    const rectResult = await readAttr({ kind: "css", selector: "#coord-target" }, ["rect"]);
    const rect = JSON.parse(rectResult.values.rect!);
    const coord = { kind: "coord", x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } as const;

    const located = await driver.locate(sessionId, undefined, coord);
    expect(located.hit).toMatchObject({ snapshotId: snapshot.snapshotId });
    expect(located.hit?.ref).toMatch(/^hit-/);
    expect(located.hit?.ref).not.toBe("");

    await expect(readAttr(coord, ["data-source"]))
      .resolves.toEqual({ values: { "data-source": "coord" } });
    await expect(driver.locate(sessionId, undefined, { kind: "coord", x: -10, y: -10 }))
      .resolves.toEqual({});
  });

  it("returns AMBIGUOUS_LOCATOR for ambiguous actions and replay candidates", async () => {
    await expect(driver.action(sessionId, undefined, undefined, {
      kind: "click",
      locator: { kind: "css", selector: ".duplicate" },
    })).rejects.toMatchObject({ code: "AMBIGUOUS_LOCATOR" });

    await expect(driver.resolveLocatorTarget(sessionId, undefined, {
      candidates: [
        { kind: "css", selector: ".duplicate" },
        { kind: "css", selector: "#missing-candidate" },
      ],
    })).rejects.toMatchObject({ code: "AMBIGUOUS_LOCATOR" });
  });
});

function findNode(snapshot: Snapshot, name: string): { ref: string } | undefined {
  const stack = [...snapshot.tree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.name === name) return { ref: node.ref };
    if (node.children) stack.push(...node.children);
  }
  return undefined;
}
