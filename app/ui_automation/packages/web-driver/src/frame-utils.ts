import type { Frame, Page } from "playwright";
import { AppError, ErrorCode, type FrameTarget } from "@ui-auto-agent/driver-contract";
import { diagnoseFrame } from "./frame-diagnostics.js";

/**
 * 为 frame 计算稳定的 scope key。
 * 之前的实现用 `frame.url()` 做 key，但 SPA 后台 iframe 内部路由/query/fragment 变化会改 URL，
 * 导致「元素没变但 key 变了」→ 旧 ref 被误判 STALE_REF。改为在 iframe 元素上注入稳定的
 * `data-uia-frame-id`，同一 iframe 元素跨内部导航保持同一 key。
 */
export async function frameScopeKey(pageId: string, frame: Frame): Promise<string> {
  const owner = await frame.frameElement().catch(() => null);
  if (owner === null) {
    // 主 frame 或无法获取 frameElement（理论不会出现在 frame scope 路径），退化为 url
    return `${pageId}::frame:${frame.url()}`;
  }
  try {
    const existing = await owner.getAttribute("data-uia-frame-id").catch(() => null);
    if (existing !== null && existing !== "") {
      return `${pageId}::frame:${existing}`;
    }
    const id = `frm-${Math.random().toString(36).slice(2, 10)}`;
    await owner.evaluate((el, v) => { (el as Element).setAttribute("data-uia-frame-id", v); }, id).catch(() => undefined);
    return `${pageId}::frame:${id}`;
  } finally {
    await owner.dispose().catch(() => undefined);
  }
}

export interface ResolveFrameOptions {
  /** 轮询等待目标 frame 出现的总预算(ms)。SPA 会异步注入 iframe,默认 2500 */
  appearPollMs?: number;
  /** 轮询等待 frame 业务内容就绪的总预算(ms)。跨域 SPA 渐进渲染,domcontentloaded 不代表业务 DOM 可用,默认 5000 */
  contentPollMs?: number;
  /** 轮询间隔(ms),默认 300 */
  pollIntervalMs?: number;
}

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function findMatchingFrames(page: Page, target: FrameTarget): Promise<Frame[]> {
  const matches: Frame[] = [];
  for (const frame of page.frames()) {
    if (frame.parentFrame() === null) continue;
    if (target.name !== undefined && frame.name() !== target.name) continue;
    if (target.urlPattern !== undefined && !frame.url().includes(target.urlPattern)) continue;
    if (target.selector !== undefined) {
      const owner = await frame.frameElement().catch(() => null);
      if (owner === null) continue;
      const ok = await owner.evaluate((el, selector) => (el as Element).matches(selector), target.selector).catch(() => false);
      await owner.dispose();
      if (!ok) continue;
    }
    matches.push(frame);
  }
  return matches;
}

async function frameContentReady(frame: Frame): Promise<boolean> {
  const summary = await frame.evaluate(() => {
    const doc = document;
    const body = doc?.body;
    const businessNodeCount = body === null ? 0 : Array.from(body.querySelectorAll("button,a,input,select,textarea,[role],[data-testid],h1,h2,h3,h4,h5,h6")).length;
    return { hasDocument: Boolean(doc), bodyChildCount: body?.children.length ?? 0, businessNodeCount };
  }).catch(() => ({ hasDocument: false, bodyChildCount: 0, businessNodeCount: 0 }));
  return summary.hasDocument && summary.businessNodeCount > 0;
}

export async function resolveFrame(page: Page, target: FrameTarget, sessionId: string, traceStepRef?: string, options?: ResolveFrameOptions): Promise<Frame> {
  const appearPollMs = options?.appearPollMs ?? 2_500;
  const contentPollMs = options?.contentPollMs ?? 5_000;
  const pollIntervalMs = options?.pollIntervalMs ?? 300;

  // 1) 轮询等待目标 frame 出现:SPA 导航后 iframe 异步注入,首次查询往往命中空帧列表
  let matches = await findMatchingFrames(page, target);
  const appearDeadline = Date.now() + appearPollMs;
  while (matches.length === 0 && Date.now() < appearDeadline) {
    await sleep(pollIntervalMs);
    matches = await findMatchingFrames(page, target);
  }
  if (matches.length === 0) {
    const diagnostic = await diagnoseFrame(page, null, target, { loadState: "unknown", ...(traceStepRef === undefined ? {} : { traceStepRef }) });
    throw new AppError(ErrorCode.FRAME_NOT_FOUND, "frame target matched no frame", { sessionId, diagnostic });
  }
  if (matches.length > 1) {
    const diagnostic = await diagnoseFrame(page, matches[0]!, target, { loadState: "unknown", ...(traceStepRef === undefined ? {} : { traceStepRef }) });
    throw new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "frame target matched multiple frames", { sessionId, diagnostic });
  }
  const frame = matches[0]!;
  try {
    await frame.waitForLoadState("domcontentloaded", { timeout: 2_000 });
  } catch {
    const diagnostic = await diagnoseFrame(page, frame, target, { loadState: "timeout", ...(traceStepRef === undefined ? {} : { traceStepRef }) });
    throw new AppError(ErrorCode.TIMEOUT, "frame content load timed out", { sessionId, diagnostic });
  }
  // 2) 轮询业务内容就绪:跨域 SPA 渐进渲染,domcontentloaded 时业务 DOM 可能仍为空,
  //    立即判定会误报 FRAME_CONTENT_UNAVAILABLE;轻量探测避免每次全量截图
  const contentDeadline = Date.now() + contentPollMs;
  let ready = await frameContentReady(frame);
  while (!ready && Date.now() < contentDeadline) {
    await sleep(pollIntervalMs);
    ready = await frameContentReady(frame);
  }
  if (!ready) {
    const diagnostic = await diagnoseFrame(page, frame, target, { loadState: "loaded", ...(traceStepRef === undefined ? {} : { traceStepRef }) });
    throw new AppError(ErrorCode.FRAME_CONTENT_UNAVAILABLE, "frame content is unavailable", { sessionId, diagnostic });
  }
  return frame;
}

export function frameSelector(target: FrameTarget): string {
  if (target.selector === undefined) throw new AppError(ErrorCode.FRAME_NOT_FOUND, "frame selector is required for frame-scoped locator", { sessionId: "" });
  return target.selector;
}

/**
 * 轮询等待 selector 匹配到唯一 iframe 元素,返回命中数量。
 * SPA 导航后 iframe 异步注入,单次 count() 常命中 0;与 resolveFrame 的出现轮询保持同一语义,
 * 使 `kind:"frame"` locator 路径(wait/assert/action)不再比 context.frame 路径更早失败。
 */
export async function waitForFrameElementCount(
  page: Page,
  selector: string,
  options?: { appearPollMs?: number; pollIntervalMs?: number },
): Promise<number> {
  const appearPollMs = options?.appearPollMs ?? 2_500;
  const pollIntervalMs = options?.pollIntervalMs ?? 300;
  let count = await page.locator(selector).count();
  const deadline = Date.now() + appearPollMs;
  while (count === 0 && Date.now() < deadline) {
    await sleep(pollIntervalMs);
    count = await page.locator(selector).count();
  }
  return count;
}
