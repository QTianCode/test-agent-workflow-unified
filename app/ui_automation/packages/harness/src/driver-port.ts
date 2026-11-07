import type { CapabilitySet, HarnessContext, PlatformKind } from "./platform-contract.js";
import type { FrameTarget } from "@ui-auto-agent/driver-contract";
import type { StorageState } from "@ui-auto-agent/driver-contract";
export type { FrameTarget } from "@ui-auto-agent/driver-contract";
export type { StorageState } from "@ui-auto-agent/driver-contract";
export type HarnessStepContext = { frame?: FrameTarget };
export type HarnessStepOutput = { name: string; sensitive: false };

export type HarnessEvidence = {
  kind: "screenshot" | "trace" | "snapshot" | "log" | "console" | "network-summary" | "frame-diagnostic";
  path?: string;
  resourceUri?: string;
  description?: string;
  mimeType?: string;
  content?: Uint8Array;
  diagnostic?: unknown;
};

/**
 * driver 在执行动作时实际观察到的运行时状态。用于回答「当时命中的是哪个元素、
 * 页面停在哪」——只有 driver 能看到这些,报告里缺了它就无法复盘定位是否找错了目标。
 */
export type HarnessObservation = {
  /** 命中元素的 snapshot ref。 */
  ref?: string;
  /** ref 所属的 snapshot 版本,用于判断 STALE_REF 是否跨版本。 */
  snapshotId?: string;
  /** 动作执行后的页面 URL。 */
  url?: string;
};

/** 断言的期望值与实际值。失败时缺了 actual 就无法区分断言写错还是页面状态不对。 */
export type HarnessAssertionOutcome = {
  kind: string;
  expected?: string;
  actual?: string;
  match?: string;
};

export type HarnessStepExecution = {
  status: "passed" | "failed" | "blocked";
  evidence: HarnessEvidence[];
  output?: Record<string, unknown>;
  observed?: HarnessObservation;
  assertion?: HarnessAssertionOutcome;
  error?: { code: string; message: string; retryable?: boolean };
};

export type HarnessSession = {
  sessionId: string;
  platform?: PlatformKind;
  currentContext?: HarnessContext;
  capabilities?: CapabilitySet;
};

export interface HarnessDriverPort {
  /** Static capability discovery used by read-only dry-runs. */
  capabilities?: CapabilitySet;
  /**
   * 创建执行会话。`storageState` 为登录态快照：注入后会话直接携带该站点
   * cookie / localStorage，可跳过登录步骤。作用范围限定由调用方（flow-executor
   * 的 auth 流程）负责，驱动层只做透传。
   */
  createSession(options?: { startUrl?: string; storageState?: StorageState }): Promise<HarnessSession>;
  getCapabilities?(session: HarnessSession): Promise<CapabilitySet>;
  listContexts?(session: HarnessSession): Promise<HarnessContext[]>;
  switchContext?(session: HarnessSession, contextId: string): Promise<HarnessSession>;
  executeAction(session: HarnessSession, action: Record<string, unknown>): Promise<HarnessStepExecution>;
  executeAssertion(session: HarnessSession, assertion: Record<string, unknown>): Promise<HarnessStepExecution>;
  captureEvidence(session: HarnessSession, reason: string, include?: string[]): Promise<HarnessEvidence[]>;
  /** 捕获会话当前登录态快照。不支持时抛错；调用方须容错降级。 */
  saveStorageState?(session: HarnessSession): Promise<StorageState>;
  closeSession(session: HarnessSession): Promise<void>;
}
