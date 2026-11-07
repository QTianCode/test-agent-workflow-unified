export type SessionId = string;
export type PageId = string;

export type SessionStatus = "active" | "idle" | "closed";

export interface Session {
  id: SessionId;
  status: SessionStatus;
  createdAt: number;
  lastTouchedAt: number;
}

export interface SessionSummary {
  id: SessionId;
  status: SessionStatus;
  createdAt: number;
  lastTouchedAt: number;
  pageCount: number;
}

export interface CreateSessionOptions {
  browser?: "chromium" | "firefox" | "webkit";
  cdpEndpoint?: string;
  headless?: boolean;
  viewport?: { width: number; height: number };
  locale?: string;
  /**
   * 登录态快照（Playwright storageState 的结构子集）。注入后新会话携带该站点
   * 的 cookie 与 localStorage，可直接以已登录状态开始。
   * 作用范围限定：只应注入与快照来源站点匹配的会话，跨站点注入属于使用错误。
   */
  storageState?: StorageState;
}

/** Cookie 条目。字段与 Playwright storageState 的 cookie 结构对齐，不引入其类型依赖。 */
export interface StorageStateCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
}

/** 单个 origin 的 localStorage 条目。 */
export interface StorageStateOrigin {
  origin: string;
  localStorage: Array<{ name: string; value: string }>;
}

/**
 * 登录态快照。与 Playwright `context.storageState()` 的返回结构一致，
 * 可直接双向转换。cookie/token 值属于敏感数据，不得进入报告或证据产物。
 */
export interface StorageState {
  cookies: StorageStateCookie[];
  origins: StorageStateOrigin[];
}
