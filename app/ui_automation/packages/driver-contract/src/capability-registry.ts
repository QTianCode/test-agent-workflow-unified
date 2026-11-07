import { CORE_CAPABILITIES, type DriverCapabilities } from "./capabilities.js";
import type { LocatorKind } from "./locator.js";

export const DEFAULT_WEB_LOCATOR_KINDS: LocatorKind[] = ["ref", "coord", "css", "xpath", "testId", "role", "text", "label", "menuItem"];

export function createWebDriverCapabilities(options?: {
  extensions?: DriverCapabilities["extensions"];
  supportedLocatorKinds?: LocatorKind[];
}): DriverCapabilities {
  return {
    core: [...CORE_CAPABILITIES],
    extensions: [...(options?.extensions ?? [])],
    supportedLocatorKinds: [...(options?.supportedLocatorKinds ?? DEFAULT_WEB_LOCATOR_KINDS)],
  };
}
