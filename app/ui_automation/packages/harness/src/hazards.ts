export type Hazard = {
  id: string;
  classification: string;
  safeNextAction: string;
};

export function findHazard(signal: {
  pageUrl?: string;
  openedPopup?: boolean;
  openerPageId?: string;
  frameFound?: boolean;
  frameContentState?: "loading" | "empty" | "ready" | "error";
  clickedInitialQuery?: boolean;
}): Hazard | undefined {
  if (signal.openedPopup === true && signal.openerPageId !== undefined) {
    return { id: "target-blank-opener", classification: "POPUP_OPENED", safeNextAction: "switch_to_opener" };
  }
  if (signal.frameFound === true && signal.frameContentState === "empty" && signal.clickedInitialQuery !== true) {
    return { id: "iframe-initial-empty-state", classification: "FRAME_CONTENT_EMPTY", safeNextAction: "perform_initial_expand" };
  }
  if (signal.pageUrl === "about:blank") {
    return { id: "blank-page-context", classification: "PAGE_BLANK", safeNextAction: "inspect_pages_and_opener" };
  }
  return undefined;
}
