import type { Locator } from "./locator.js";
import type { FrameTarget } from "./observations.js";

export type ActionContext = { frame?: FrameTarget };

/** 合法 action kind 的单一事实源 — 核心 8 动作 + 扩展 7 动作 = 15 个 */
export const ACTION_KINDS = [
  "navigate", "click", "toggle", "type", "select", "scroll",
  "scroll_until_visible", "hover", "press_key", "wait",
  "upload", "download", "drag", "key_sequence", "navigation_history",
] as const;

export type ActionKind = (typeof ACTION_KINDS)[number];

export interface NavigateAction {
  kind: "navigate";
  url: string;
  waitUntil?: "load" | "domcontentloaded" | "networkidle";
}

export interface ClickAction {
  kind: "click";
  locator: Locator;
  context?: ActionContext;
  button?: "left" | "right" | "middle";
  doubleClick?: boolean;
  modifiers?: Array<"Shift" | "Control" | "Alt" | "Meta">;
}

export interface TypeAction {
  kind: "type";
  locator: Locator;
  context?: ActionContext;
  text: string;
  clearFirst?: boolean;
}

export interface SelectAction {
  kind: "select";
  locator: Locator;
  context?: ActionContext;
  values: string[];
}

export interface ScrollAction {
  kind: "scroll";
  target: Locator | { kind: "coord"; x: number; y: number };
  context?: ActionContext;
  dx: number;
  dy: number;
}

export interface HoverAction {
  kind: "hover";
  locator: Locator;
  context?: ActionContext;
}

export interface PressKeyAction {
  kind: "press_key";
  key: string;
}

export type WaitCondition =
  | { type: "locator-visible"; locator: Locator }
  | { type: "text"; text: string }
  | { type: "url"; url: string }
  | { type: "page-count"; count: number; timeoutMs?: number };

export interface WaitAction {
  kind: "wait";
  condition: WaitCondition;
  context?: ActionContext;
}

export interface ToggleAction {
  kind: "toggle";
  locator: Locator;
  context?: ActionContext;
  checked: boolean;
  force?: boolean;
}

export interface ScrollUntilVisibleAction {
  kind: "scroll_until_visible";
  locator: Locator;
  context?: ActionContext;
  maxScrolls: number;
  stepY: number;
}

export interface UploadAction { kind: "upload"; locator: Locator; filePath: string | string[]; context?: ActionContext; }
export interface DownloadAction { kind: "download"; locator: Locator; suggestedName?: string; context?: ActionContext; }
export interface DragAction { kind: "drag"; source: Locator; target: Locator; context?: ActionContext; }
export type KeySequenceEntry = string | { key: string; event: "down" | "up" | "press" };
export interface KeySequenceAction { kind: "key_sequence"; keys: KeySequenceEntry[]; }
export interface NavigationHistoryAction { kind: "navigation_history"; direction: "back" | "forward" | "reload"; }

export type ActionReq =
  | NavigateAction
  | ClickAction
  | ToggleAction
  | TypeAction
  | SelectAction
  | ScrollAction
  | ScrollUntilVisibleAction
  | HoverAction
  | PressKeyAction
  | WaitAction
  | UploadAction
  | DownloadAction
  | DragAction
  | KeySequenceAction
  | NavigationHistoryAction;
