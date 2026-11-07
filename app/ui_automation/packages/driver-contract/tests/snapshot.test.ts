import { describe, it, expect } from "vitest";
import type { Snapshot, SnapshotNode } from "../src/snapshot.js";

describe("Snapshot", () => {
  it("has snapshotId and pageId, no pageRevision", () => {
    const snap: Snapshot = {
      snapshotId: "snap-001",
      pageId: "page-1",
      url: "https://example.com",
      title: "Example",
      viewport: { width: 1280, height: 720 },
      tree: [],
    };
    expect(snap.snapshotId).toBe("snap-001");
    expect(snap.pageId).toBe("page-1");
    expect("pageRevision" in snap).toBe(false);
  });

  it("node has ref/role/name, no rect", () => {
    const node: SnapshotNode = {
      ref: "btn-1",
      role: "button",
      name: "Login",
    };
    expect(node.ref).toBe("btn-1");
    expect("rect" in node).toBe(false);
  });

  it("node can have text, value, children", () => {
    const node: SnapshotNode = {
      ref: "form-1",
      role: "form",
      name: "Login form",
      children: [
        { ref: "inp-1", role: "textbox", name: "username", value: "" },
      ],
    };
    expect(node.children).toHaveLength(1);
    expect(node.children?.[0].value).toBe("");
  });
});
