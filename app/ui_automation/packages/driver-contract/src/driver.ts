import type { DriverCapabilities } from "./capabilities.js";
import type { Locator } from "./locator.js";
import type { Snapshot } from "./snapshot.js";
import type { ActionReq } from "./actions.js";
import type { ObsReq } from "./observations.js";
import type { AssertionReq } from "./assertions.js";
import type {
  ActionResult,
  ObservationResult,
  AssertionResult,
  LocateResult,
} from "./results.js";
import type { PageId } from "./session.js";

/**
 * Driver 接口 — 设计文档 §7.3
 * - 不泄漏 Web/Playwright 类型（无 AsyncElementHandle / resolveRef）
 * - action/observe/assert 入参统一为 Locator（ref 是 Locator 的一个 kind）
 * - pageId 在工具顶层，不在 Locator 内
 * - ref → 实际句柄的解析在各 driver 实现内部完成
 */
export interface Driver {
  readonly capabilities: DriverCapabilities;

  snapshot(sessionId: string, pageId?: PageId): Promise<Snapshot>;
  locate(
    sessionId: string,
    pageId: PageId | undefined,
    locator: Locator,
  ): Promise<LocateResult>;
  action(
    sessionId: string,
    pageId: PageId | undefined,
    locator: Locator | undefined,
    req: ActionReq,
  ): Promise<ActionResult>;
  observe(
    sessionId: string,
    pageId: PageId | undefined,
    req: ObsReq,
  ): Promise<ObservationResult>;
  assert(
    sessionId: string,
    pageId: PageId | undefined,
    req: AssertionReq,
  ): Promise<AssertionResult>;
}
