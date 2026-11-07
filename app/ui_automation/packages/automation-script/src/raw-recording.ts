import type { ScriptPageTarget } from "./page-context.js";

export interface ElementFingerprint {
  tag: string;
  type?: string;
  role?: string;
  id?: string;
  name?: string;
  placeholder?: string;
  ariaLabel?: string;
  title?: string;
  dataTestId?: string;
  label?: string;
  text?: string;
}

export type RawValue = string | { redacted: true };

export interface RawFrameContext {
  name?: string;
  url?: string;
  element?: ElementFingerprint;
}

export interface RawEventContext {
  pageId: string;
  frame?: RawFrameContext;
}

interface RawEventBase {
  seq: number;
  timestamp?: string;
}

type ContextRawEvent =
  | (RawEventBase & { type: "click"; context: RawEventContext; target: ElementFingerprint })
  | (RawEventBase & { type: "input" | "change"; context: RawEventContext; target: ElementFingerprint; value: RawValue })
  | (RawEventBase & { type: "key"; context: RawEventContext; key: string; event: "down" | "up" | "press" })
  | (RawEventBase & { type: "scroll"; context: RawEventContext; dx: number; dy: number; target?: ElementFingerprint })
  | (RawEventBase & { type: "navigate"; context: RawEventContext; url: string; title?: string })
  | (RawEventBase & { type: "page-open" | "page-switch" | "page-close"; context: RawEventContext; page: ScriptPageTarget });

type LegacyRawEvent =
  | { seq: number; type: "click"; pageId: string; target: ElementFingerprint; timestamp?: string }
  | { seq: number; type: "input"; pageId: string; target: ElementFingerprint; value: RawValue; timestamp?: string }
  | { seq: number; type: "change"; pageId: string; target: ElementFingerprint; value: RawValue; timestamp?: string }
  | { seq: number; type: "navigate"; pageId: string; url: string; timestamp?: string }
  | { seq: number; type: "page-open" | "page-close"; pageId: string; url?: string; timestamp?: string };

export type RawEvent = ContextRawEvent | LegacyRawEvent;

export interface RawRecording {
  schemaVersion: "m2.raw.v1";
  id: string;
  name: string;
  startUrl: string;
  events: RawEvent[];
}
