import type { LocatorKind } from "./locator.js";

/** 核心能力 — 所有 driver 必须实现（设计文档 §5.1） */
export const CORE_CAPABILITIES = [
  "snapshot",
  "screenshot",
  "read_attr",
  "read_text",
  "navigate",
  "click",
  "type",
  "select",
  "scroll",
  "hover",
  "press_key",
  "wait",
  "assert",
] as const;

export type CoreCapability = (typeof CORE_CAPABILITIES)[number];

/**
 * 扩展动作能力 — 核心 8 动作 + 扩展 7 动作 = ACTION_KINDS 的 15 个动作全集。
 * 扩展动作是「web-driver 已实现、可选启用」的能力，不进 CORE_CAPABILITIES，
 * 以保持「所有 driver 必须实现核心 8 动作」的契约语义。
 */
export const EXTENDED_ACTION_CAPABILITIES = [
  "toggle", "scroll_until_visible", "upload", "download", "drag", "key_sequence", "navigation_history",
] as const;

export type ExtendedActionCapability = (typeof EXTENDED_ACTION_CAPABILITIES)[number];

/** 扩展能力 — 按后端支持启用 */
export type ExtensionCapability =
  | "list_pages"
  | "switch_page"
  | "cdp_attach"
  | "network_intercept"
  | "file_upload"
  | "file_download"
  | "get_trace";

/** driver 能力声明 — 设计文档 §7.3 */
export interface DriverCapabilities {
  core: CoreCapability[];
  extensions: ExtensionCapability[];
  supportedLocatorKinds: LocatorKind[];
}

export interface CapabilityValidationResult {
  ok: boolean;
  reason?: string;
}

/**
 * 校验 capabilities 合法性：
 * - core 必须包含全部 CORE_CAPABILITIES
 * - supportedLocatorKinds 必须含 ref + coord（核心集）
 */
export function validateCapabilities(
  caps: DriverCapabilities,
): CapabilityValidationResult {
  for (const required of CORE_CAPABILITIES) {
    if (!caps.core.includes(required)) {
      return {
        ok: false,
        reason: `missing core capability: ${required}`,
      };
    }
  }
  if (!caps.supportedLocatorKinds.includes("ref")) {
    return { ok: false, reason: "supportedLocatorKinds must include 'ref'" };
  }
  if (!caps.supportedLocatorKinds.includes("coord")) {
    return { ok: false, reason: "supportedLocatorKinds must include 'coord'" };
  }
  return { ok: true };
}
