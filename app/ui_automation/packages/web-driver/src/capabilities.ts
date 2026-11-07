import {
  createWebDriverCapabilities,
  type DriverCapabilities,
} from "@ui-auto-agent/driver-contract";

/**
 * WebDriver 能力声明 — 设计文档 §7.3
 * core 全集 + supportedLocatorKinds 覆盖核心(coord/ref)+ARIA+Web 扩展。
 * extensions 声明 M1.1 的多 page/CDP/trace 能力。
 */
export const WEB_DRIVER_CAPABILITIES: DriverCapabilities = createWebDriverCapabilities({
  extensions: ["list_pages", "switch_page", "cdp_attach", "get_trace"],
});
