import type { Locator as PlaywrightLocator, Page } from "playwright";
import {
  AppError,
  ErrorCode,
  type ActionReq,
  type ActionResult,
  type Locator,
  type PageId,
} from "@ui-auto-agent/driver-contract";
import { RefTable } from "./ref-table.js";
import { locate, toPlaywrightLocator, type LocatorWait } from "./locate.js";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";

/**
 * Action 实现 — 设计文档 §5.3
 * 结果回传当前有效 snapshotId（不新建版本）；navigate 记录 redirect 链。
 * coord 走坐标直击（page.mouse），不经过 DOM locate。
 */

export interface ActionDeps {
  refTable: RefTable;
  nextRef: () => string;
  downloadsDir?: string;
  locatorWait?: LocatorWait;
}

/** 把 Locator（非 coord）解析成 Playwright Locator */
async function resolveToPlaywright(
  page: Page,
  pageId: PageId,
  locator: Locator,
  sessionId: string,
  deps: ActionDeps,
): Promise<PlaywrightLocator> {
  if (locator.kind === "frame") {
    return toPlaywrightLocator(page, locator, sessionId);
  }
  const result = await locate(page, pageId, locator, sessionId, deps);
  if (!result.hit) {
    if (result.candidates !== undefined) {
      throw new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "locator matched multiple elements", {
        sessionId,
        diagnostic: { candidates: result.candidateDetails ?? result.candidates },
      });
    }
    throw new AppError(ErrorCode.NOT_FOUND, "locator matched no element", {
      sessionId,
    });
  }
  return page.locator(`[data-uia-ref="${result.hit.ref}"]`);
}

/** 提取动作所需的 locator（coord 返回 undefined 表示走坐标分支） */
function isCoord(locator: Locator): boolean {
  return locator.kind === "coord";
}

async function runNavigate(
  page: Page,
  req: Extract<ActionReq, { kind: "navigate" }>,
): Promise<ActionResult> {
  const opts: { waitUntil?: "load" | "domcontentloaded" | "networkidle" } = {};
  if (req.waitUntil !== undefined) opts.waitUntil = req.waitUntil;
  const response = await page.goto(req.url, opts);

  // 追踪真正的重定向链（不含初始 URL）：从最终 request 回溯 redirectedFrom
  const redirectChain: string[] = [];
  let current = response?.request() ?? null;
  while (current) {
    const prev = current.redirectedFrom();
    if (prev) {
      redirectChain.unshift(current.url());
      current = prev;
    } else {
      break;
    }
  }
  return { data: { redirectChain } };
}

async function runClick(
  page: Page,
  pageId: PageId,
  req: Extract<ActionReq, { kind: "click" }>,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  if (isCoord(req.locator)) {
    const coord = req.locator as { kind: "coord"; x: number; y: number };
    const mouseOpts: { button?: "left" | "right" | "middle" } = {};
    if (req.button !== undefined) mouseOpts.button = req.button;
    await page.mouse.click(coord.x, coord.y, mouseOpts);
  } else {
    const el = await resolveToPlaywright(page, pageId, req.locator, sessionId, deps);
    const clickOpts: {
      button?: "left" | "right" | "middle";
      modifiers?: Array<"Shift" | "Control" | "Alt" | "Meta" | "ControlOrMeta">;
    } = {};
    if (req.button !== undefined) clickOpts.button = req.button;
    if (req.modifiers !== undefined) clickOpts.modifiers = req.modifiers;
    if (req.doubleClick) {
      await el.dblclick(clickOpts);
    } else {
      await el.click(clickOpts);
    }
  }
  return {};
}

async function runToggle(
  page: Page,
  pageId: PageId,
  req: Extract<ActionReq, { kind: "toggle" }>,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  const el = await resolveToPlaywright(page, pageId, req.locator, sessionId, deps);
  await el.setChecked(req.checked, req.force === undefined ? {} : { force: req.force });
  return {};
}

async function runType(
  page: Page,
  pageId: PageId,
  req: Extract<ActionReq, { kind: "type" }>,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  const el = await resolveToPlaywright(page, pageId, req.locator, sessionId, deps);
  if (req.clearFirst) {
    // clearFirst 用 fill 语义：原子 set value + 单次 input 事件。
    // 之前的 fill("") + type() 会逐字符派发 keydown/input/keyup，
    // 在 iView/React 等受控组件上触发重渲染导致丢字/错位（静默写坏数据）。
    await el.fill(req.text);
  } else {
    await el.type(req.text);
  }
  return {};
}

async function runSelect(
  page: Page,
  pageId: PageId,
  req: Extract<ActionReq, { kind: "select" }>,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  const el = await resolveToPlaywright(page, pageId, req.locator, sessionId, deps);
  await el.selectOption(req.values);
  return {};
}

async function runScroll(
  page: Page,
  pageId: PageId,
  req: Extract<ActionReq, { kind: "scroll" }>,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  if (isCoord(req.target)) {
    await page.mouse.wheel(req.dx, req.dy);
  } else {
    const el = await resolveToPlaywright(page, pageId, req.target, sessionId, deps);
    await el.scrollIntoViewIfNeeded();
  }
  // 结构化 scroll 的 dx/dy 用 JS 滚动（相对元素）
  if (!isCoord(req.target)) {
    const el = await resolveToPlaywright(page, pageId, req.target, sessionId, deps);
    await el.evaluate((node, d) => {
      node.scrollBy({ left: d.dx, top: d.dy });
    }, { dx: req.dx, dy: req.dy });
  }
  return {};
}

async function runHover(
  page: Page,
  pageId: PageId,
  req: Extract<ActionReq, { kind: "hover" }>,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  const el = await resolveToPlaywright(page, pageId, req.locator, sessionId, deps);
  await el.hover();
  return {};
}

async function runPressKey(
  page: Page,
  req: Extract<ActionReq, { kind: "press_key" }>,
): Promise<ActionResult> {
  await page.keyboard.press(req.key);
  return {};
}

async function runScrollUntilVisible(
  page: Page,
  pageId: PageId,
  req: Extract<ActionReq, { kind: "scroll_until_visible" }>,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  const maxScrolls = Math.max(0, Math.floor(req.maxScrolls));
  for (let scrolls = 0; scrolls <= maxScrolls; scrolls += 1) {
    try {
      const element = await resolveToPlaywright(page, pageId, req.locator, sessionId, deps);
      if (await element.isVisible()) {
        await element.scrollIntoViewIfNeeded();
        return { data: { scrolls } };
      }
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== ErrorCode.NOT_FOUND) throw error;
    }
    if (scrolls < maxScrolls) {
      await page.evaluate((stepY) => window.scrollBy({ top: stepY }), req.stepY);
      await page.waitForTimeout(25);
    }
  }
  throw new AppError(ErrorCode.NOT_FOUND, `target did not appear within ${maxScrolls} scrolls`, { sessionId });
}

async function runNavigationHistory(page: Page, req: Extract<ActionReq, { kind: "navigation_history" }>): Promise<ActionResult> {
  if (req.direction === "back") await page.goBack();
  else if (req.direction === "forward") await page.goForward();
  else await page.reload();
  return {};
}

async function safeUploadPath(filePath: string, sessionId: string): Promise<string> {
  const target = resolve(filePath);
  const roots = [resolve(process.cwd(), "data"), resolve(process.env.TEMP ?? process.cwd(), "ui-auto-agent")];
  const realTarget = await realpath(target).catch(() => target);
  const realRoots = await Promise.all(roots.map(async (root) => realpath(root).catch(() => root)));
  if (!realRoots.some((root) => {
    const rel = relative(root, realTarget);
    return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
  })) throw new AppError(ErrorCode.UNAUTHORIZED, "file path is outside allowed data roots", { sessionId });
  return realTarget;
}

async function runUpload(page: Page, pageId: PageId, req: Extract<ActionReq, { kind: "upload" }>, sessionId: string, deps: ActionDeps): Promise<ActionResult> {
  const el = await resolveToPlaywright(page, pageId, req.locator, sessionId, deps);
  const paths = Array.isArray(req.filePath)
    ? await Promise.all(req.filePath.map((path) => safeUploadPath(path, sessionId)))
    : await safeUploadPath(req.filePath, sessionId);
  await el.setInputFiles(paths);
  return {};
}

async function runDownload(page: Page, pageId: PageId, req: Extract<ActionReq, { kind: "download" }>, sessionId: string, deps: ActionDeps): Promise<ActionResult> {
  const el = await resolveToPlaywright(page, pageId, req.locator, sessionId, deps);
  const download = await Promise.all([page.waitForEvent("download"), el.click()]).then(([value]) => value);
  const directory = resolve(deps.downloadsDir ?? join(process.cwd(), "reports", "downloads"));
  await mkdir(directory, { recursive: true });
  const safeName = (req.suggestedName ?? basename(download.suggestedFilename())).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "_");
  const filename = `uia_download_${safeName || "download.bin"}`;
  const path = join(directory, filename || "download.bin");
  await download.saveAs(path);
  const content = await readFile(path);
  const metadata = await stat(path);
  return { data: { path, filename, size: metadata.size, sha256: createHash("sha256").update(content).digest("hex") } };
}

async function runDrag(page: Page, pageId: PageId, req: Extract<ActionReq, { kind: "drag" }>, sessionId: string, deps: ActionDeps): Promise<ActionResult> {
  const source = await resolveToPlaywright(page, pageId, req.source, sessionId, deps);
  const target = await resolveToPlaywright(page, pageId, req.target, sessionId, deps);
  await source.dragTo(target);
  return {};
}

async function runWait(
  page: Page,
  pageId: PageId,
  req: Extract<ActionReq, { kind: "wait" }>,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  const cond = req.condition;
  if (cond.type === "locator-visible") {
    if (isCoord(cond.locator)) {
      throw new AppError(
        ErrorCode.UNSUPPORTED_CAPABILITY,
        "wait locator-visible does not accept coord",
        { sessionId },
      );
    }
    if (cond.locator.kind === "frame") {
      // frame 作用域等待:直接解析为 Playwright 定位器,waitFor 自动等待元素出现并可见,
      // 适用于等待跨域 iframe 内异步渲染的内容(如查询结果);非 frame 定位器保留 ref 语义
      const pw = await toPlaywrightLocator(page, cond.locator, sessionId);
      await pw.first().waitFor({ state: "visible" });
      return {};
    }
    const el = await resolveToPlaywright(
      page,
      pageId,
      cond.locator,
      sessionId,
      deps,
    );
    await el.waitFor({ state: "visible" });
  } else if (cond.type === "text") {
    await page.getByText(cond.text).first().waitFor({ state: "visible" });
  } else if (cond.type === "url") {
    await page.waitForURL(cond.url);
  } else {
    throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "page-count wait must be handled by the session driver", { sessionId });
  }
  return {};
}

export async function runAction(
  page: Page,
  pageId: PageId,
  req: ActionReq,
  sessionId: string,
  deps: ActionDeps,
): Promise<ActionResult> {
  if ((req as any).context?.frame && (req as any).locator && (req as any).locator.kind !== "frame" && (req as any).context.frame.selector !== undefined) {
    req = { ...(req as any), locator: { kind: "frame", selector: (req as any).context.frame.selector, locator: (req as any).locator } } as ActionReq;
  }
  switch (req.kind) {
    case "navigate":
      return runNavigate(page, req);
    case "navigation_history":
      return runNavigationHistory(page, req);
    case "click":
      return runClick(page, pageId, req, sessionId, deps);
    case "toggle":
      return runToggle(page, pageId, req, sessionId, deps);
    case "type":
      return runType(page, pageId, req, sessionId, deps);
    case "select":
      return runSelect(page, pageId, req, sessionId, deps);
    case "scroll":
      return runScroll(page, pageId, req, sessionId, deps);
    case "scroll_until_visible":
      return runScrollUntilVisible(page, pageId, req, sessionId, deps);
    case "hover":
      return runHover(page, pageId, req, sessionId, deps);
    case "press_key":
      return runPressKey(page, req);
    case "key_sequence":
      for (const entry of req.keys) {
        if (typeof entry === "string" || entry.event === "press") {
          await page.keyboard.press(typeof entry === "string" ? entry : entry.key);
        } else if (entry.event === "down") {
          await page.keyboard.down(entry.key);
        } else {
          await page.keyboard.up(entry.key);
        }
      }
      return {};
    case "upload":
      return runUpload(page, pageId, req, sessionId, deps);
    case "download":
      return runDownload(page, pageId, req, sessionId, deps);
    case "drag":
      return runDrag(page, pageId, req, sessionId, deps);
    case "wait":
      return runWait(page, pageId, req, sessionId, deps);
  }
}
