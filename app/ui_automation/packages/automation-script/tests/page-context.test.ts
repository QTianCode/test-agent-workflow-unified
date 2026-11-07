import { describe, expect, it } from "vitest";
import {
  matchPageTarget,
  type PageIdentity,
  type ScriptFrameTarget,
  type ScriptPageTarget,
} from "../src/index.js";

// @ts-expect-error page targets require at least one stable signal
const invalidPageTarget: ScriptPageTarget = {};
// @ts-expect-error frame targets require at least one stable signal
const invalidFrameTarget: ScriptFrameTarget = {};
void invalidPageTarget;
void invalidFrameTarget;

const pages: PageIdentity[] = [
  {
    pageId: "page-1",
    url: "http://localhost:3011/start",
    title: "Start",
  },
  {
    pageId: "page-2",
    url: "http://localhost:3011/popup-login-form.html",
    title: "Popup Login",
    openerPageId: "page-1",
  },
];

describe("matchPageTarget", () => {
  it("matches a page using its URL, title, and opener identity", () => {
    expect(
      matchPageTarget(pages, {
        urlPattern: "/popup-login-form.html",
        title: "Popup Login",
        opener: { urlPattern: "/start", title: "Start" },
      }),
    ).toEqual({ status: "matched", pageId: "page-2" });
  });

  it("prefers a frozen opener identity after the live opener changes", () => {
    const changedPages: PageIdentity[] = [
      { pageId: "page-1", url: "http://localhost:3011/after", title: "After" },
      {
        pageId: "page-2",
        url: "http://localhost:3011/popup-login-form.html",
        title: "Popup Login",
        openerPageId: "page-1",
        opener: { url: "http://localhost:3011/start", title: "Start" },
      },
    ];

    expect(matchPageTarget(changedPages, {
      urlPattern: "/popup-login-form.html",
      opener: { urlPattern: "/start", title: "Start" },
    })).toEqual({ status: "matched", pageId: "page-2" });
  });

  it("uses a frozen opener identity after the opener page closes", () => {
    expect(matchPageTarget([{
      pageId: "page-2",
      url: "http://localhost:3011/popup-login-form.html",
      title: "Popup Login",
      openerPageId: "page-1",
      opener: { url: "http://localhost:3011/start", title: "Start" },
    }], {
      opener: { urlPattern: "/start", title: "Start" },
    })).toEqual({ status: "matched", pageId: "page-2" });
  });

  it("keeps legacy openerPageId lookup compatible", () => {
    expect(matchPageTarget(pages, {
      opener: { urlPattern: "/start", title: "Start" },
    })).toEqual({ status: "matched", pageId: "page-2" });
  });

  it("reports when no page matches", () => {
    expect(matchPageTarget(pages, { title: "Missing" })).toEqual({
      status: "not-found",
    });
  });

  it("reports ambiguous page ids in input order", () => {
    expect(matchPageTarget(pages, { urlPattern: "localhost:3011" })).toEqual({
      status: "ambiguous",
      pageIds: ["page-1", "page-2"],
    });
  });

  it("does not match an empty runtime target", () => {
    expect(matchPageTarget([pages[0]!], {} as ScriptPageTarget)).toEqual({
      status: "not-found",
    });
  });
});
