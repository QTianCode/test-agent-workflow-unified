import type { BrowserContext, Page } from "playwright";
import { AppError, ErrorCode, type PageId } from "@ui-auto-agent/driver-contract";
import { matchPageTarget, type ScriptPageTarget } from "@ui-auto-agent/automation-script";

export interface PageSummary {
  pageId: PageId;
  url: string;
  title: string;
  openerPageId?: PageId;
  opener?: {
    pageId: PageId;
    url: string;
    title: string;
  };
}

type OpenerIdentity = NonNullable<PageSummary["opener"]>;

/** 会话内 tab/page 生命周期与 active page 管理。 */
export class PageManager {
  private readonly pages = new Map<PageId, Page>();
  private activePageId: PageId | undefined;
  private counter = 0;
  private readonly countWaiters = new Set<() => void>();
  private readonly openerIdentities = new Map<PageId, Promise<OpenerIdentity>>();
  private readonly pageMetadata = new Map<PageId, { url: string; title: string }>();

  constructor(context: BrowserContext, private readonly onPageInvalidated?: (pageId: PageId) => void) {
    for (const page of context.pages()) this.register(page);
    context.on("page", (page) => this.register(page));
  }

  register(page: Page, openerIdentity?: Promise<OpenerIdentity>): PageId {
    for (const [id, existing] of this.pages) {
      if (existing === page) {
        if (openerIdentity !== undefined && !this.openerIdentities.has(id)) this.openerIdentities.set(id, openerIdentity);
        return id;
      }
    }
    const pageId = `page-${++this.counter}`;
    this.pages.set(pageId, page);
    this.pageMetadata.set(pageId, { url: page.url(), title: "" });
    void page.title().then((title) => this.pageMetadata.set(pageId, { url: page.url(), title })).catch(() => undefined);
    if (openerIdentity !== undefined) this.openerIdentities.set(pageId, openerIdentity);
    this.activePageId = pageId;
    page.on("popup", (popup) => {
      const metadata = this.pageMetadata.get(pageId) ?? { url: page.url(), title: "" };
      const identity = Promise.resolve({ pageId, url: metadata.url, title: metadata.title });
      this.register(popup, identity);
    });
    page.on("close", () => {
      this.onPageInvalidated?.(pageId);
      this.pages.delete(pageId);
      this.pageMetadata.delete(pageId);
      this.openerIdentities.delete(pageId);
      if (this.activePageId === pageId) {
        this.activePageId = [...this.pages.keys()].at(-1);
      }
      this.notifyCountWaiters();
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) {
        this.onPageInvalidated?.(pageId);
        void page.title().then((title) => this.pageMetadata.set(pageId, { url: page.url(), title })).catch(() => undefined);
      }
    });
    this.notifyCountWaiters();
    return pageId;
  }

  getPage(pageId: PageId): Page | undefined { return this.pages.get(pageId); }
  getPageId(page: Page): PageId | undefined {
    for (const [pageId, registeredPage] of this.pages) {
      if (registeredPage === page) return pageId;
    }
    return undefined;
  }
  getActivePageId(): PageId | undefined { return this.activePageId; }
  async getOpener(pageId: PageId): Promise<OpenerIdentity | undefined> { return this.openerIdentities.get(pageId); }
  setActivePage(pageId: PageId): void { if (this.pages.has(pageId)) this.activePageId = pageId; }
  count(): number { return this.pages.size; }
  ids(): PageId[] { return [...this.pages.keys()]; }

  async listPages(): Promise<PageSummary[]> {
    return Promise.all([...this.pages.entries()].map(async ([pageId, page]) => {
      const opener = await this.openerIdentities.get(pageId);
      return {
        pageId,
        url: page.url(),
        title: await page.title().catch(() => ""),
        ...(opener === undefined ? {} : { openerPageId: opener.pageId, opener }),
      };
    }));
  }

  async resolveTarget(target: ScriptPageTarget): Promise<PageId> {
    const matched = matchPageTarget(await this.listPages(), target);
    if (matched.status === "matched") return matched.pageId;
    if (matched.status === "ambiguous") {
      throw new AppError(ErrorCode.AMBIGUOUS_PAGE, "semantic page target matched multiple pages", { sessionId: "" });
    }
    throw new AppError(ErrorCode.PAGE_NOT_FOUND, "semantic page target matched no page", { sessionId: "" });
  }

  async closePage(pageId: PageId): Promise<void> {
    const page = this.pages.get(pageId);
    if (page === undefined) return;
    await page.close();
  }

  async waitForCount(target: number, timeoutMs = 10_000): Promise<boolean> {
    if (this.pages.size >= target) return true;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (result: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.countWaiters.delete(check);
        resolve(result);
      };
      const check = (): void => {
        if (this.pages.size >= target) finish(true);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.countWaiters.add(check);
      check();
    });
  }

  private notifyCountWaiters(): void {
    for (const waiter of [...this.countWaiters]) waiter();
  }
}
