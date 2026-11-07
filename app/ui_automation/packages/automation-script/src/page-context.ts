import type { ScriptTarget } from "./script.js";

export interface PageIdentity {
  pageId: string;
  url: string;
  title: string;
  openerPageId?: string;
  opener?: {
    url: string;
    title: string;
  };
}

type ScriptPageOpenerTarget =
  | { urlPattern: string; title?: string }
  | { urlPattern?: string; title: string };

export type ScriptPageTarget =
  | { urlPattern: string; title?: string; opener?: ScriptPageOpenerTarget }
  | { urlPattern?: string; title: string; opener?: ScriptPageOpenerTarget }
  | { urlPattern?: string; title?: string; opener: ScriptPageOpenerTarget };

export type ScriptFrameTarget =
  | { name: string; urlPattern?: string; element?: ScriptTarget }
  | { name?: string; urlPattern: string; element?: ScriptTarget }
  | { name?: string; urlPattern?: string; element: ScriptTarget };

export type PageMatchResult =
  | { status: "matched"; pageId: string }
  | { status: "not-found" }
  | { status: "ambiguous"; pageIds: string[] };

function matchesStableSignals(
  page: PageIdentity,
  target: { urlPattern?: string; title?: string },
): boolean {
  return (
    (target.urlPattern === undefined || page.url.includes(target.urlPattern)) &&
    (target.title === undefined || page.title === target.title)
  );
}

export function matchPageTarget(
  pages: PageIdentity[],
  target: ScriptPageTarget,
): PageMatchResult {
  const hasDirectSignal =
    (typeof target.urlPattern === "string" && target.urlPattern.length > 0) ||
    (typeof target.title === "string" && target.title.length > 0);
  const hasOpenerSignal =
    target.opener !== undefined &&
    ((typeof target.opener.urlPattern === "string" && target.opener.urlPattern.length > 0) ||
      (typeof target.opener.title === "string" && target.opener.title.length > 0));
  if (!hasDirectSignal && !hasOpenerSignal) return { status: "not-found" };

  const pagesById = new Map(pages.map((page) => [page.pageId, page]));
  const matches = pages.filter((page) => {
    if (!matchesStableSignals(page, target)) return false;
    if (target.opener === undefined) return true;
    const opener = page.opener ?? (page.openerPageId === undefined ? undefined : pagesById.get(page.openerPageId));
    return opener !== undefined && ((target.opener.urlPattern === undefined || opener.url.includes(target.opener.urlPattern)) && (target.opener.title === undefined || opener.title === target.opener.title));
  });

  if (matches.length === 0) return { status: "not-found" };
  if (matches.length === 1) {
    return { status: "matched", pageId: matches[0]!.pageId };
  }
  return {
    status: "ambiguous",
    pageIds: matches.map((page) => page.pageId),
  };
}
