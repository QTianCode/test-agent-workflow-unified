import type { SessionId, SessionStatus } from "@ui-auto-agent/driver-contract";

export interface SessionRecord {
  id: SessionId;
  status: SessionStatus;
  createdAt: number;
  lastTouchedAt: number;
  /** driver 持有的不透明句柄（web-driver 填 BrowserContext），不在此 import 具体类型 */
  context: unknown;
  pageCount: number;
}

export interface SessionStore {
  create(id: SessionId, context: unknown): void;
  get(id: SessionId): SessionRecord | undefined;
  list(): SessionRecord[];
  touch(id: SessionId): void;
  markIdle(id: SessionId): void;
  close(id: SessionId): Promise<void>;
}

export interface InMemorySessionStoreOptions {
  idleTimeoutMs?: number;
  onClose?: (record: SessionRecord) => Promise<void>;
}

const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * 内存会话注册表 — 设计文档 §6
 * 状态机 active → idle → closed；idle 超时自动 close（调用 onClose teardown 钩子）。
 * 不持有具体 driver 类型，避免 session-store → web-driver 依赖环。
 */
export class InMemorySessionStore implements SessionStore {
  private readonly records = new Map<SessionId, SessionRecord>();
  private readonly idleTimeoutMs: number;
  private readonly onClose?: (record: SessionRecord) => Promise<void>;
  private timer: ReturnType<typeof setInterval> | undefined = undefined;

  constructor(options: InMemorySessionStoreOptions = {}) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    if (options.onClose !== undefined) this.onClose = options.onClose;
  }

  create(id: SessionId, context: unknown): void {
    const now = Date.now();
    this.records.set(id, {
      id,
      status: "active",
      createdAt: now,
      lastTouchedAt: now,
      context,
      pageCount: 1,
    });
    this.ensureTimer();
  }

  get(id: SessionId): SessionRecord | undefined {
    return this.records.get(id);
  }

  list(): SessionRecord[] {
    return [...this.records.values()];
  }

  touch(id: SessionId): void {
    const record = this.records.get(id);
    if (record === undefined) return;
    record.lastTouchedAt = Date.now();
    record.status = "active";
  }

  markIdle(id: SessionId): void {
    const record = this.records.get(id);
    if (record === undefined) return;
    record.status = "idle";
  }

  async close(id: SessionId): Promise<void> {
    const record = this.records.get(id);
    if (record === undefined) return;
    record.status = "closed";
    this.records.delete(id);
    await this.onClose?.(record);
    if (this.records.size === 0) this.clearTimer();
  }

  /** 扫描超时 session，逐出并 teardown（供测试直接调用；生产由 setInterval 驱动） */
  async reapIdle(now = Date.now()): Promise<void> {
    const expired: SessionId[] = [];
    for (const record of this.records.values()) {
      if (now - record.lastTouchedAt >= this.idleTimeoutMs) {
        expired.push(record.id);
      }
    }
    for (const id of expired) {
      await this.close(id);
    }
  }

  private ensureTimer(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      void this.reapIdle();
    }, Math.min(this.idleTimeoutMs, 60_000));
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  dispose(): void {
    this.clearTimer();
  }
}
