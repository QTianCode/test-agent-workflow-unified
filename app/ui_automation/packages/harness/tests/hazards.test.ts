import { describe, expect, it } from "vitest";
import { findHazard } from "../src/hazards.js";

describe("known hazards", () => {
  it("recognizes popup opener state", () => {
    expect(findHazard({ pageUrl: "about:blank", openedPopup: true, openerPageId: "page-1" })).toMatchObject({ id: "target-blank-opener" });
  });

  it("recognizes an initially empty iframe", () => {
    expect(findHazard({ frameFound: true, frameContentState: "empty", clickedInitialQuery: false })).toMatchObject({ id: "iframe-initial-empty-state" });
  });
});
