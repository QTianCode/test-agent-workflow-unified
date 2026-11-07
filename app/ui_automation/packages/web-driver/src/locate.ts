import type { Frame as PlaywrightFrame, FrameLocator as PlaywrightFrameLocator, Locator as PlaywrightLocator, Page } from "playwright";
import {
  AppError,
  ErrorCode,
  type Locator,
  type LocateResult,
  type PageId,
  type MenuScopeLocator,
} from "@ui-auto-agent/driver-contract";
import { RefTable } from "./ref-table.js";
import { waitForFrameElementCount } from "./frame-utils.js";

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 结构化 locator 的 auto-wait 预算配置，可由 PlaywrightDriver 全局透传，便于压测调参。 */
export interface LocatorWait {
  /** 等待目标出现的总预算(ms)，默认 2000；0 表示不等待(退回立即 count)。 */
  appearPollMs?: number;
  /** 轮询间隔(ms)，默认 200。 */
  pollIntervalMs?: number;
}

/**
 * 结构化 locator 的「出现即停」等待。
 * SPA 子菜单/列表异步注入时,单次 count() 常命中 0;轮询等待目标出现,
 * 目标出现即停,预算耗尽仍为 0 时交由调用方走既有 NOT_FOUND 语义。
 * 与 waitForFrameElementCount 同一轮询风格,避免 Playwright waitFor 的 30s 默认超时误伤。
 */
export async function waitForLocatorCount(
  locator: PlaywrightLocator,
  options: LocatorWait = {},
): Promise<number> {
  const appearPollMs = options.appearPollMs ?? 2_000;
  const pollIntervalMs = options.pollIntervalMs ?? 200;
  let count = await locator.count();
  const deadline = Date.now() + appearPollMs;
  while (count === 0 && Date.now() < deadline) {
    await sleep(pollIntervalMs);
    count = await locator.count();
  }
  return count;
}

/**
 * 结构化定位 + ref 解析 — 设计文档 §5.2 + §7.1
 * - ref：校验 snapshotId 仍最新（STALE_REF），用 `[data-uia-ref="ref"]` 唯一解析
 * - 结构化：映射到 Playwright locator，count 判零/一/多 → {}/{hit}/{candidates}
 * - 唯一/多命中时为命中元素注入 `data-uia-ref`，使返回的 ref 可被后续 action 解析
 * - coord：按页面坐标解析真实 DOM 元素，注入 ref 后返回；无元素或无当前 snapshot 时不伪造命中
 */

export async function toPlaywrightLocator(
  page: Page,
  locator: Locator,
  sessionId: string,
): Promise<PlaywrightLocator> {
  if (locator.kind === "frame") {
    // L1：等 iframe 元素出现（waitForFrameElementCount 内部 2500ms 预算）。
    // L2：frame 内目标出现由 locate() 的 waitForLocatorCount 再套一层（默认 2000ms），
    //     两层目标出现即停，合起来覆盖「iframe 异步注入 + frame 内业务渐进渲染」。
    const frameCount = await waitForFrameElementCount(page, locator.selector);
    if (frameCount === 0) {
      throw new AppError(ErrorCode.FRAME_NOT_FOUND, "frame selector matched no frame", { sessionId });
    }
    if (frameCount > 1) {
      throw new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "frame selector matched multiple frames", { sessionId });
    }
    return toNestedFrameLocator(page.frameLocator(locator.selector), locator.locator, sessionId);
  }
  switch (locator.kind) {
    case "menuItem":
      return menuItemLocator(page, locator.name, locator.exact ?? true, locator.menu, sessionId);
    case "role":
      return page.getByRole(
        locator.role as never,
        locator.name !== undefined ? { name: locator.name } : {},
      );
    case "text":
      return page.getByText(
        locator.text,
        locator.exact !== undefined ? { exact: locator.exact } : {},
      );
    case "label":
      return page.getByLabel(locator.label);
    case "testId":
      return page.getByTestId(locator.id);
    case "css":
      return page.locator(locator.selector);
    case "xpath":
      return page.locator(`xpath=${locator.expr}`);
    default:
      throw new AppError(
        ErrorCode.UNSUPPORTED_CAPABILITY,
        `locator kind '${locator.kind}' is not supported by this driver`,
        { sessionId: "" },
      );
  }
}

async function menuItemLocator(
  root: Page | PlaywrightFrame | PlaywrightFrameLocator | PlaywrightLocator,
  name: string,
  exact: boolean,
  menu: MenuScopeLocator | undefined,
  _sessionId: string,
): Promise<PlaywrightLocator> {
  let scope: Page | PlaywrightFrame | PlaywrightFrameLocator | PlaywrightLocator = root;
  if (menu !== undefined) {
    if (menu.kind === "css") scope = root.locator(menu.selector);
    else if (menu.kind === "testId") scope = root.getByTestId(menu.id);
    else scope = root.getByRole(menu.role as never, menu.name === undefined ? {} : { name: menu.name, exact: true });
  }
  const options = { name, exact };
  const menuitem = scope.getByRole("menuitem", options);
  const count = await menuitem.count();
  if (count > 0) return menuitem;
  return scope.getByRole("link", options);
}

/** Resolve a locator against an already-selected frame scope. */
export async function toFrameScopedLocator(
  frame: PlaywrightFrame | PlaywrightFrameLocator,
  locator: Exclude<Locator, { kind: "frame" }>,
  sessionId: string,
): Promise<PlaywrightLocator> {
  return toNestedFrameLocator(frame, locator, sessionId);
}

async function toNestedFrameLocator(
  frame: PlaywrightFrame | PlaywrightFrameLocator,
  locator: Exclude<Locator, { kind: "frame" }>,
  sessionId: string,
): Promise<PlaywrightLocator> {
  switch (locator.kind) {
    case "menuItem":
      return menuItemLocator(frame, locator.name, locator.exact ?? true, locator.menu, sessionId);
    case "role":
      return frame.getByRole(locator.role as never, locator.name === undefined ? {} : { name: locator.name });
    case "text":
      return frame.getByText(locator.text, locator.exact === undefined ? {} : { exact: locator.exact });
    case "label":
      return frame.getByLabel(locator.label);
    case "testId":
      return frame.getByTestId(locator.id);
    case "css":
      return frame.locator(locator.selector);
    case "xpath":
      return frame.locator(`xpath=${locator.expr}`);
    case "ref":
    case "coord":
    case "nl":
      throw new AppError(ErrorCode.STALE_REF, "document ref cannot be used inside a frame scope; take a frame snapshot", { sessionId });
  }
}

export interface LocateDeps {
  refTable: RefTable;
  nextRef: () => string;
  locatorWait?: LocatorWait;
}

export async function locate(
  page: Page,
  pageId: PageId,
  locator: Locator,
  sessionId: string,
  deps: LocateDeps,
): Promise<LocateResult> {
  if (locator.kind === "ref") {
    deps.refTable.assertCurrent(pageId, locator.snapshotId, sessionId);
    return { hit: { ref: locator.ref, snapshotId: locator.snapshotId } };
  }

  if (locator.kind === "coord") {
    const current = deps.refTable.currentSnapshotId(pageId);
    if (current === undefined || !Number.isFinite(locator.x) || !Number.isFinite(locator.y)) return {};
    const ref = deps.nextRef();
    const assigned = await page.evaluate(
      ({ x, y, ref: nextRef }) => {
        const element = document.elementFromPoint(x, y);
        if (element === null) return false;
        element.setAttribute("data-uia-ref", nextRef);
        return true;
      },
      { x: locator.x, y: locator.y, ref },
    );
    if (!assigned) return {};
    return { hit: { ref, snapshotId: current } };
  }

  const pwLocator = await toPlaywrightLocator(page, locator, sessionId);
  const count = await waitForLocatorCount(pwLocator, deps.locatorWait);

  if (count === 0) {
    return {};
  }

  const currentSnapshotId = deps.refTable.currentSnapshotId(pageId) ?? "";

  if (count === 1) {
    const ref = deps.nextRef();
    await pwLocator.evaluate(
      (el, r) => el.setAttribute("data-uia-ref", r),
      ref,
    );
    return { hit: { ref, snapshotId: currentSnapshotId } };
  }

  const all = await pwLocator.all();
  const candidates = [];
  const candidateDetails = [];
  for (let i = 0; i < all.length; i++) {
    const ref = deps.nextRef();
    await all[i].evaluate((el, r) => el.setAttribute("data-uia-ref", r), ref);
    candidates.push({ ref, snapshotId: currentSnapshotId });
    const detail = await all[i].evaluate((el) => {
      const path: string[] = [];
      let node: Element | null = el;
      while (node !== null && path.length < 8) {
        let segment = node.tagName.toLowerCase();
        if (node.id) segment += `#${node.id}`;
        else if (node.parentElement) {
          const siblings = Array.from(node.parentElement.children).filter((child) => child.tagName === node!.tagName);
          if (siblings.length > 1) segment += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
        path.unshift(segment);
        node = node.parentElement;
      }
      const role = el.getAttribute("role");
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
      const selector = el.id ? `#${el.id}` : undefined;
      return {
        ...(role === null ? {} : { role }),
        ...(name.length === 0 ? {} : { name }),
        ...(selector === undefined ? {} : { selector }),
        domPath: path.join(" > "),
      };
    });
    candidateDetails.push({ ...detail, ref: { ref, snapshotId: currentSnapshotId } });
  }
  return { candidates, candidateDetails };
}
