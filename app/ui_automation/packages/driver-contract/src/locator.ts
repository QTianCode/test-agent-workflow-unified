/**
 * Locator kind 标识 — 设计文档 §5.2
 * - core (所有 driver 必须支持): "ref" | "coord"
 * - aria (按后端声明): "role" | "text" | "label"
 * - web extension (仅 Web driver): "css" | "xpath" | "testId"
 * - reserved (M1.5 占位): "nl"
 */
export type LocatorKind =
  | "ref"
  | "coord"
  | "role"
  | "text"
  | "label"
  | "menuItem"
  | "css"
  | "xpath"
  | "testId"
  | "frame"
  | "nl";

/** Frame targeting shared by actions, observations, assertions, and Case steps. */
export interface FrameTarget {
  selector?: string;
  name?: string;
  urlPattern?: string;
}


/**
 * 统一 Locator schema — 所有 Action/Observation 工具的入参用它指目标。
 * pageId 不在 Locator 内，由工具顶层传入（设计文档 §5.2 单一来源）。
 */
export type FrameLocator = { kind: "frame"; selector: string; locator: Exclude<Locator, { kind: "frame" }> };

export type MenuScopeLocator =
  | { kind: "role"; role: string; name?: string }
  | { kind: "css"; selector: string }
  | { kind: "testId"; id: string };

export type Locator =
  | { kind: "ref"; ref: string; snapshotId: string }
  | { kind: "role"; role: string; name?: string }
  | { kind: "text"; text: string; exact?: boolean }
  | { kind: "label"; label: string }
  | { kind: "menuItem"; name: string; exact?: boolean; menu?: MenuScopeLocator }
  | { kind: "testId"; id: string }
  | { kind: "css"; selector: string }
  | { kind: "xpath"; expr: string }
  | { kind: "coord"; x: number; y: number }
  | FrameLocator
  | { kind: "nl"; description: string };

/** 核心 Locator kind — 所有 driver 必须支持 */
export const CORE_LOCATOR_KINDS: LocatorKind[] = ["ref", "coord"];

/**
 * Case 静态定义中可用的 Locator kind — Harness adapter 的受支持集合。
 * 排除 `ref`（运行时 snapshot 产物，无法写入静态 Case）与 `nl`（M1.5 保留）。
 * dry-run 校验与运行时错误提示共用此集合，避免两边漂移。
 */
export const CASE_LOCATOR_KINDS: LocatorKind[] = [
  "role",
  "text",
  "label",
  "menuItem",
  "css",
  "xpath",
  "testId",
  "frame",
  "coord",
];

/** Web 扩展 Locator kind — 仅 WebDriver 声明 */
export const WEB_EXTENSION_LOCATOR_KINDS: LocatorKind[] = [
  "css",
  "xpath",
  "testId",
];

/** ARIA 类 Locator kind — 按后端声明 */
export const ARIA_LOCATOR_KINDS: LocatorKind[] = ["role", "text", "label", "menuItem"];

/** 判断一个 LocatorKind 是否是核心集 */
export function isCoreLocatorKind(kind: LocatorKind): boolean {
  return CORE_LOCATOR_KINDS.includes(kind);
}
