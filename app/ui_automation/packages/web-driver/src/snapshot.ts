import type { Frame, Page } from "playwright";
import {
  type PageId,
  type Snapshot,
  type SnapshotNode,
} from "@ui-auto-agent/driver-contract";
import { RefTable } from "./ref-table.js";
import { frameScopeKey } from "./frame-utils.js";

/**
 * snapshot 构建 — 设计文档 §5.4
 * 只暴露可交互/语义元素（裁剪掉纯 div 噪声）；node 带 ref/role/name/text?/value?/children?，不含 rect。
 *
 * ref 机制：注入 JS 遍历 DOM，为每个可交互元素分配 ref 并设置 `data-uia-ref` 属性，
 * 后续 locate(ref) 用 `[data-uia-ref="ref"]` 唯一解析（见 locate.ts）。
 */

/** 注入 JS 返回的节点（DOM 侧，扁平但带 children 层级） */
interface DomNode {
  ref: string;
  role: string;
  name: string;
  text?: string;
  value?: string;
  children?: DomNode[];
}

/** 注入 JS 的返回值 */
interface SnapshotInjectionResult {
  children: DomNode[];
}

// 注入到页面里的脚本：遍历 body 直接子级与后代，构建可交互元素树。
export const INJECT_SNAPSHOT = `(() => {
  const INTERACTIVE_TAGS = new Set([
    "button", "a", "input", "select", "textarea", "option",
    "h1", "h2", "h3", "h4", "h5", "h6",
  ]);

  function isInteractive(el) {
    const tag = el.tagName.toLowerCase();
    if (INTERACTIVE_TAGS.has(tag)) return true;
    if (el.hasAttribute("role")) return true;
    if (el.hasAttribute("tabindex")) return true;
    if (el.hasAttribute("onclick")) return true;
    if (el.getAttribute("contenteditable") === "true") return true;
    return false;
  }

  function roleOf(el) {
    const tag = el.tagName.toLowerCase();
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    if (tag === "button") return "button";
    if (tag === "a" && el.hasAttribute("href")) return "link";
    if (tag === "input") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      return "textbox";
    }
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "option") return "option";
    return "generic";
  }

  function nameOf(el) {
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel) return ariaLabel.trim();
    const id = el.getAttribute("id");
    if (id) {
      const label = document.querySelector('label[for="' + id + '"]');
      if (label) {
        const t = (label.innerText || label.textContent || "").trim();
        if (t) return t;
      }
    }
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return placeholder.trim();
    const title = el.getAttribute("title");
    if (title) return title.trim();
    const value = el.value;
    if (value !== undefined && value !== null && String(value) !== "") return String(value);
    return (el.innerText || el.textContent || "").trim();
  }

  let counter = 0;

  function childElementsOf(el) {
    const children = Array.from(el.children);
    if (el.shadowRoot !== null) children.push(...Array.from(el.shadowRoot.children));
    return children;
  }

  function buildChildren(el) {
    const nodes = [];
    for (const child of childElementsOf(el)) {
      const node = buildNode(child);
      if (node) nodes.push(node);
    }
    return nodes;
  }

  function buildNode(el) {
    if (isInteractive(el)) {
      const ref = "e" + (++counter);
      el.setAttribute("data-uia-ref", ref);
      const node = { ref: ref, role: roleOf(el), name: nameOf(el) };
      const text = (el.innerText || el.textContent || "").trim();
      // name 与 text 同源（name 走到 textContent fallback）时不重复写 text，省 token
      if (text && text !== node.name) node.text = text;
      const value = el.value;
      if (value !== undefined && value !== null && String(value) !== "") node.value = String(value);
      const children = buildChildren(el);
      if (children.length) node.children = children;
      return node;
    }
    const children = buildChildren(el);
    if (children.length === 0) return null;
    // 单子容器：直接把唯一的交互/分组子节点上提，消除纯 DOM 嵌套产生的冗余 group 层
    if (children.length === 1) return children[0];
    return { ref: "g" + (++counter), role: "group", name: "", children: children };
  }

  const children = buildChildren(document.body);
  return { children: children };
})()`;

/** 从 DOM 节点转成 SnapshotNode（去掉 group 前缀名等） */
function toSnapshotNode(node: DomNode): SnapshotNode {
  const out: SnapshotNode = {
    ref: node.ref,
    role: node.role,
    name: node.name,
  };
  if (node.text !== undefined) out.text = node.text;
  if (node.value !== undefined) out.value = node.value;
  if (node.children !== undefined && node.children.length > 0) {
    out.children = node.children.map(toSnapshotNode);
  }
  return out;
}

export interface SnapshotDeps {
  refTable: RefTable;
  nextSnapshotId: () => string;
}

export interface SnapshotTarget { frame?: Frame; frameMeta?: { selector?: string; name?: string; urlPattern?: string; url: string } }

/** 构建 page 的 snapshot，更新 ref 表，返回 Snapshot */
export async function buildSnapshot(
  page: Page,
  pageId: PageId,
  deps: SnapshotDeps,
  target: SnapshotTarget = {},
): Promise<Snapshot> {
  if (typeof page.waitForLoadState === "function") {
    await page.waitForLoadState("domcontentloaded", { timeout: 2_000 }).catch(() => undefined);
  }
  const context = target.frame ?? page;
  const injected = (await context.evaluate(
    INJECT_SNAPSHOT,
  )) as SnapshotInjectionResult;

  const snapshotId = deps.nextSnapshotId();
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };

  const title = target.frame ? await target.frame.title() : await page.title();
  const url = target.frame ? target.frame.url() : page.url();
  const root: SnapshotNode = {
    ref: "root",
    role: "WebArea",
    name: title,
    children: injected.children.map(toSnapshotNode),
  };

  deps.refTable.setSnapshot(target.frame ? await frameScopeKey(pageId, target.frame) : pageId, snapshotId);

  return {
    snapshotId,
    pageId,
    url,
    title,
    viewport: { width: viewport.width, height: viewport.height },
    tree: [root],
    ...(target.frame ? { frames: [target.frameMeta ?? { url }] } : { frames: await collectFrameMeta(page) }),
  };
}

async function collectFrameMeta(page: Page): Promise<Array<{ selector?: string; name?: string; urlPattern?: string; url: string }>> {
  const out: Array<{ selector?: string; name?: string; urlPattern?: string; url: string }> = [];
  // Some lightweight page doubles used by unit tests (and integrations) do not
  // expose Playwright's frame enumeration API. Treat those as a page without
  // discoverable child frames; real Playwright pages always provide frames().
  if (typeof (page as Page & { frames?: unknown }).frames !== "function") return out;
  for (const frame of page.frames()) {
    if (frame.parentFrame() === null) continue;
    const owner = await frame.frameElement().catch(() => null);
    if (owner === null) {
      const url = frame.url();
      out.push({ urlPattern: url, url });
      continue;
    }
    const meta = await owner.evaluate((el) => { const e = el as Element; return ({ id: e.getAttribute("id"), name: e.getAttribute("name"), title: e.getAttribute("title") }); }).catch(() => ({ id: null, name: null, title: null }));
    await owner.dispose();
    const selector = meta.id ? `iframe#${meta.id}` : meta.name ? `iframe[name=${JSON.stringify(meta.name)}]` : meta.title ? `iframe[title=${JSON.stringify(meta.title)}]` : undefined;
    out.push({ ...(selector ? { selector } : {}), ...(meta.name ? { name: meta.name } : {}), urlPattern: frame.url(), url: frame.url() });
  }
  if (out.length === 0) {
    const iframes = await page.locator("iframe").all().catch(() => []);
    for (const iframe of iframes) {
      const meta = await iframe.evaluate((node) => { const e = node as HTMLIFrameElement; return { id: e.id || null, name: e.name || null, title: e.title || null, src: e.src || null }; }).catch(() => ({ id: null, name: null, title: null, src: null }));
      const selector = meta.id ? `iframe#${meta.id}` : meta.name ? `iframe[name=${JSON.stringify(meta.name)}]` : meta.title ? `iframe[title=${JSON.stringify(meta.title)}]` : undefined;
      const url = meta.src ?? "about:blank";
      out.push({ ...(selector === undefined ? {} : { selector }), ...(meta.name === null ? {} : { name: meta.name }), urlPattern: url, url });
    }
  }
  return out;
}
