import { z } from "zod";

export const PlatformKindSchema = z.enum(["web", "desktop", "mobile"]);
export type PlatformKind = z.infer<typeof PlatformKindSchema>;

export function parsePlatformKind(value: unknown): PlatformKind {
  const result = PlatformKindSchema.safeParse(value);
  if (!result.success) throw new Error("INVALID_PLATFORM: expected web, desktop, or mobile");
  return result.data;
}

export type WebLocator = { kind: "role" | "text" | "label" | "test-id" | "css"; value: string };
export type DesktopLocator = { kind: "accessibility" | "window" | "keyboard"; value: string };
export type MobileLocator = { kind: "accessibility" | "resource-id" | "text"; value: string };
export type VisualTarget = { kind: "visual"; description: string; candidateKinds: Array<"box" | "point"> };
export type Target =
  | { kind: "web"; locator: WebLocator }
  | { kind: "desktop"; locator: DesktopLocator }
  | { kind: "mobile"; locator: MobileLocator }
  | VisualTarget;

export type CapabilitySet = {
  platform: PlatformKind;
  actions: string[];
  assertions: string[];
  observations: string[];
  extensions?: Record<string, unknown>;
};

export type HarnessContext = {
  contextId: string;
  kind: "page" | "window" | "activity" | "frame";
  parentContextId?: string;
  title?: string;
  url?: string;
};
