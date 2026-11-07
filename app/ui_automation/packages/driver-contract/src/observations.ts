import type { FrameTarget, Locator } from "./locator.js";
export type { FrameTarget } from "./locator.js";

export type ObservationKind = "snapshot" | "screenshot" | "read_attr" | "read_text";

export interface SnapshotRequest {
  kind: "snapshot";
  frame?: FrameTarget;
}

export interface ScreenshotRequest {
  kind: "screenshot";
}

export interface ReadAttrRequest {
  kind: "read_attr";
  locator: Locator;
  attrs: string[];
  frame?: FrameTarget;
}

export interface ReadTextRequest {
  kind: "read_text";
  locator: Locator;
  frame?: FrameTarget;
}

export type ObsReq = SnapshotRequest | ScreenshotRequest | ReadAttrRequest | ReadTextRequest;
