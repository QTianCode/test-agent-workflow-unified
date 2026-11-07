import type { Locator as PlaywrightLocator, Page } from "playwright";
import {
  AppError,
  ErrorCode,
  type Locator,
  type ObservationResult,
  type ObsReq,
  type PageId,
  type ScreenshotResult,
  type SnapshotResult,
  type ReadAttrResult,
  type ReadTextResult,
  type Snapshot,
} from "@ui-auto-agent/driver-contract";
import { RefTable } from "./ref-table.js";
import { buildSnapshot } from "./snapshot.js";
import type { ScreenshotExtOptions } from "./screenshot-ext.js";
import { locate, toFrameScopedLocator, toPlaywrightLocator } from "./locate.js";
import { resolveFrame } from "./frame-utils.js";
import { frameScopeKey } from "./frame-utils.js";

/**
 * Observation 实现 — 设计文档 §5.3
 * snapshot / screenshot / read_attr
 */

export interface ObserveDeps {
  refTable: RefTable;
  nextSnapshotId: () => string;
  nextRef: () => string;
  sessionId: string;
  screenshot?: ScreenshotExtOptions;
}

export async function runObserve(
  page: Page,
  pageId: PageId,
  req: ObsReq,
  deps: ObserveDeps,
): Promise<ObservationResult> {
  switch (req.kind) {
    case "snapshot": {
      const frame = req.frame === undefined ? undefined : await resolveFrame(page, req.frame, deps.sessionId, (req as any).traceStepRef);
      const frameMeta = frame === undefined ? undefined : await frameMetadata(frame);
      const snapshot: Snapshot = await buildSnapshot(page, pageId, {
        refTable: deps.refTable,
        nextSnapshotId: deps.nextSnapshotId,
      }, frame === undefined || frameMeta === undefined ? {} : { frame, frameMeta });
      const result: SnapshotResult = { snapshot };
      return result;
    }
    case "screenshot": {
      const opts = deps.screenshot ?? {};
      const buffer = await page.screenshot(opts);
      const viewport = page.viewportSize() ?? { width: 0, height: 0 };
      const result: ScreenshotResult = {
        imageContent: buffer,
        metadata: { width: viewport.width, height: viewport.height },
      };
      return result;
    }
    case "read_attr": {
      const locator = await readAttrLocator(page, pageId, req.locator, deps, req.frame);
      const count = await locator.count();
      if (count === 0) {
        throw new AppError(ErrorCode.NOT_FOUND, "read_attr locator matched no element", { sessionId: deps.sessionId });
      }
      if (count > 1) {
        throw new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "read_attr locator matched multiple elements", { sessionId: deps.sessionId });
      }
      const values = await locator.evaluate(
        (element, attrs) => {
          const out: Record<string, string | null> = {};
          for (const attr of attrs) {
            if (attr === "rect") {
              const rect = element.getBoundingClientRect();
              out[attr] = JSON.stringify({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
            } else if (attr in element && typeof (element as unknown as Record<string, unknown>)[attr] === "boolean") {
              // 布尔状态型 property（checked/disabled/selected/readOnly/required 等）反映实时状态，
              // getAttribute 只认初始 HTML 属性，会漏掉 JS/用户交互后的勾选/禁用状态。
              out[attr] = String((element as unknown as Record<string, unknown>)[attr]);
            } else {
              out[attr] = element.getAttribute(attr);
            }
          }
          return out;
        },
        req.attrs,
      );
      const result: ReadAttrResult = { values };
      return result;
    }
    case "read_text": {
      const locator = await readTextLocator(page, pageId, req.locator, req.frame, deps);
      const count = await locator.count();
      if (count === 0) throw new AppError(ErrorCode.NOT_FOUND, "read_text locator matched no element", { sessionId: deps.sessionId });
      if (count > 1) throw new AppError(ErrorCode.AMBIGUOUS_LOCATOR, "read_text locator matched multiple elements", { sessionId: deps.sessionId });
      const value = await locator.evaluate((element) => {
        const el = element as HTMLElement;
        const tag = el.tagName.toLowerCase();
        const type = (el.getAttribute("type") || "").toLowerCase();
        if (tag === "input" && (type === "password" || el.getAttribute("data-secret") === "true")) return "";
        // input/textarea/select 的当前值在 .value（textContent 恒空），其余元素读 textContent。
        if (tag === "input" || tag === "textarea" || tag === "select") {
          const fieldValue = (el as HTMLInputElement).value;
          return fieldValue === undefined || fieldValue === null ? "" : String(fieldValue).trim();
        }
        return (element.textContent || "").trim();
      });
      const result: ReadTextResult = { value };
      return result;
    }
  }
}

async function frameMetadata(frame: import("playwright").Frame): Promise<{ selector?: string; name?: string; urlPattern?: string; url: string }> {
  const owner = await frame.frameElement().catch(() => null);
  if (owner === null) return { url: frame.url(), urlPattern: frame.url() };
  try {
    const attrs = await owner.evaluate((node) => { const e = node as Element; return { id: e.getAttribute("id"), name: e.getAttribute("name"), title: e.getAttribute("title"), src: e.getAttribute("src") }; });
    const selector = attrs.id ? `iframe#${attrs.id}` : attrs.name ? `iframe[name=${JSON.stringify(attrs.name)}]` : attrs.title ? `iframe[title=${JSON.stringify(attrs.title)}]` : undefined;
    return { ...(selector === undefined ? {} : { selector }), ...(attrs.name === null ? {} : { name: attrs.name }), urlPattern: attrs.src ?? frame.url(), url: frame.url() };
  } finally { await owner.dispose(); }
}

async function readTextLocator(page: Page, pageId: PageId, locator: Locator, frameTarget: import("@ui-auto-agent/driver-contract").FrameTarget | undefined, deps: ObserveDeps): Promise<PlaywrightLocator> {
  if (frameTarget !== undefined) {
    return readAttrLocator(page, pageId, locator, deps, frameTarget);
  }
  return readAttrLocator(page, pageId, locator, deps, undefined);
}

async function readAttrLocator(
  page: Page,
  pageId: PageId,
  locator: Locator,
  deps: ObserveDeps,
  frameTarget?: import("@ui-auto-agent/driver-contract").FrameTarget,
): Promise<PlaywrightLocator> {
  if (frameTarget !== undefined) {
    const frame = await resolveFrame(page, frameTarget, deps.sessionId, (locator as any).traceStepRef);
    if (locator.kind === "frame") {
      throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "nested frame locator is not supported with frame context", { sessionId: deps.sessionId });
    }
    if (locator.kind === "ref") {
      if (!/^e\d+$/.test(locator.ref)) {
        throw new AppError(ErrorCode.UNSUPPORTED_CAPABILITY, "frame refs must originate from a frame snapshot", { sessionId: deps.sessionId });
      }
      deps.refTable.assertCurrent(await frameScopeKey(pageId, frame), locator.snapshotId, deps.sessionId);
      return frame.locator(`[data-uia-ref=${JSON.stringify(locator.ref)}]`);
    }
    return toFrameScopedLocator(frame, locator, deps.sessionId);
  }
  if (locator.kind === "ref") {
    deps.refTable.assertCurrent(pageId, locator.snapshotId, deps.sessionId);
    return page.locator(`[data-uia-ref=${JSON.stringify(locator.ref)}]`);
  }
  if (locator.kind === "coord") {
    const result = await locate(page, pageId, locator, deps.sessionId, {
      refTable: deps.refTable,
      nextRef: deps.nextRef,
    });
    if (!result.hit) {
      throw new AppError(ErrorCode.NOT_FOUND, "read_attr coordinate matched no element", { sessionId: deps.sessionId });
    }
    return page.locator(`[data-uia-ref=${JSON.stringify(result.hit.ref)}]`);
  }
  return toPlaywrightLocator(page, locator, deps.sessionId);
}
