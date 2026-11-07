import { AppError, ErrorCode, type PageId } from "@ui-auto-agent/driver-contract";

/**
 * ref 表 — 设计文档 §5.2
 * 每 page 只保留最新 snapshotId；新 snapshot 覆盖旧值。
 * ref → 元素的解析用约定：snapshot 时为元素注入 `data-uia-ref` 属性，
 * ref 值即属性值，故解析只需校验 snapshotId 是否仍最新。
 * 不追踪 DOM 细粒度变更（§5.2：不尝试检测单元素 detached）。
 */
export class RefTable {
  private readonly current = new Map<PageId, string>();

  setSnapshot(pageId: PageId, snapshotId: string): void {
    this.current.set(pageId, snapshotId);
  }

  /** 校验 snapshotId 是否仍是该 page 当前最新，否则抛 STALE_REF */
  assertCurrent(pageId: PageId, snapshotId: string, sessionId: string): void {
    const latest = this.current.get(pageId);
    if (latest === undefined || latest !== snapshotId) {
      throw new AppError(
        ErrorCode.STALE_REF,
        `snapshotId '${snapshotId}' is stale; re-snapshot to get a fresh ref table`,
        { sessionId },
      );
    }
  }

  currentSnapshotId(pageId: PageId): string | undefined {
    return this.current.get(pageId);
  }

  clear(pageId: PageId): void {
    this.current.delete(pageId);
  }

  clearAll(): void {
    this.current.clear();
  }
}
