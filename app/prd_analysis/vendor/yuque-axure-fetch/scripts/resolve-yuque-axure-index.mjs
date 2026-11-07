#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const PROXY_PORT = Number(process.env.CDP_PROXY_PORT || 3456);
const PROXY_ORIGIN = `http://127.0.0.1:${PROXY_PORT}`;
const AXURE_INDEX_PATTERN = /https:\/\/axure\.nlark\.com\/prod\/axure\/[^/?#]+\/index\.html(?:[?#][^\s"'<>]*)?/i;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CHECK_BROWSER_ACCESS_SCRIPT = path.join(SCRIPT_DIR, "check-browser-access.mjs");

function usage() {
  console.error("Usage: node resolve-yuque-axure-index.mjs <yuque-preview-url> [--json] [--keep-open]");
  process.exit(2);
}

const args = process.argv.slice(2);
const previewUrl = args.find((arg) => !arg.startsWith("--"));
const outputJson = args.includes("--json");
const keepOpen = args.includes("--keep-open");
const browserArgIndex = args.findIndex((arg) => arg === "--browser");
const browserInlineArg = args.find((arg) => arg.startsWith("--browser="));
const browser = normalizeBrowser(
  browserInlineArg ? browserInlineArg.split("=").slice(1).join("=") : (browserArgIndex >= 0 ? args[browserArgIndex + 1] : process.env.YUQUE_CDP_BROWSER || "auto")
);

if (!previewUrl) usage();

function normalizeBrowser(value) {
  const normalized = String(value || "auto").trim().toLowerCase();
  if (["edge", "msedge", "microsoft-edge", "microsoft edge"].includes(normalized)) return "edge";
  if (["chrome", "google-chrome", "chromium"].includes(normalized)) return "chrome";
  return "auto";
}

function browserDisplayName(value = browser) {
  if (value === "edge") return "Edge";
  if (value === "chrome") return "Chrome";
  return "Chrome/Edge";
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

async function getJson(path, timeoutMs = 15000) {
  const response = await fetch(`${PROXY_ORIGIN}${path}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`CDP Proxy returned non-JSON response from ${path}: ${text.slice(0, 200)}`);
  }
}

async function postEval(targetId, script, timeoutMs = 15000) {
  const response = await fetch(`${PROXY_ORIGIN}/eval?target=${encodeURIComponent(targetId)}`, {
    method: "POST",
    body: script,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`CDP Proxy returned non-JSON eval response: ${text.slice(0, 200)}`);
  }
  if (payload?.error) throw new Error(payload.error);
  return payload?.value;
}

async function ensureProxyReady() {
  try {
    const health = await getJson("/health", 3000);
    // 冲突判定：仅当运行中代理绑定的是「具体浏览器」且与本次请求不同才算冲突；
    // 运行中为 auto（可连任意浏览器）时，显式 chrome/edge 请求不冲突。
    if (health?.status === "ok" && browser !== "auto" && health.browser && health.browser !== "auto" && health.browser !== browser) {
      throw new Error(
        [
          `CDP Proxy is already running with ${browserDisplayName(health.browser)}, but this run requested ${browserDisplayName(browser)}.`,
          "Use another CDP_PROXY_PORT, or stop the existing cdp-proxy process and retry.",
        ].join("\n")
      );
    }
    const targets = await getJson("/targets", 3000);
    if (Array.isArray(targets)) return;
  } catch (error) {
    if (String(error?.message || "").includes("already running")) throw error;
  }

  const check = spawnSync(process.execPath, [CHECK_BROWSER_ACCESS_SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, YUQUE_CDP_BROWSER: browser },
    windowsHide: true,
  });
  if (check.stdout) process.stderr.write(check.stdout);
  if (check.stderr) process.stderr.write(check.stderr);

  try {
    const targets = await getJson("/targets", 5000);
    if (Array.isArray(targets)) return;
  } catch {}

  throw new Error(
    [
      `CDP Proxy is not ready at ${PROXY_ORIGIN}.`,
      "Run the bundled browser access dependency check first:",
      `node "${CHECK_BROWSER_ACCESS_SCRIPT}"`,
      `Then make sure the Yuque document is accessible in your logged-in ${browserDisplayName()}.`,
    ].join("\n")
  );
}

function buildExtractionScript() {
  return String.raw`(() => {
    const candidates = new Map();
    const add = (value, source) => {
      if (!value) return;
      try {
        const absolute = new URL(value, location.href).href;
        if (/^https:\/\/axure\.nlark\.com\/prod\/axure\/[^/?#]+\/index\.html(?:[?#].*)?$/i.test(absolute)) {
          candidates.set(absolute, { url: absolute, source });
        }
      } catch (_) {}
    };

    document.querySelectorAll("iframe, frame").forEach((node) => {
      add(node.getAttribute("src"), "iframe[src]");
      add(node.src, "iframe.src");
      // 语雀 .rp 附件卡的预览是「office 包装页」iframe（同源），真实 Axure
      // index.html 在包装页内层 iframe。同源时直接读 contentDocument 两层提取。
      try {
        const innerDoc = node.contentDocument;
        if (innerDoc) {
          innerDoc.querySelectorAll("iframe, frame").forEach((inner) => {
            add(inner.getAttribute("src") || inner.src, "office-iframe>" + (inner.getAttribute("src") ? "iframe[src]" : "iframe.src"));
          });
          try {
            node.contentWindow.performance.getEntriesByType("resource").forEach((entry) => {
              add(entry.name, "office-iframe>performance:" + (entry.initiatorType || "resource"));
            });
          } catch (_) {}
        }
      } catch (_) {}
    });
    document.querySelectorAll("a[href], script[src], link[href]").forEach((node) => {
      add(node.getAttribute("href") || node.getAttribute("src"), node.tagName.toLowerCase() + " attribute");
    });
    performance.getEntriesByType("resource").forEach((entry) => {
      add(entry.name, "performance:" + (entry.initiatorType || "resource"));
    });

    return {
      pageUrl: location.href,
      title: document.title,
      userAgent: navigator.userAgent,
      readyState: document.readyState,
      localDocCards: document.querySelectorAll("ne-card[data-card-name='localdoc']").length,
      iframeUrls: Array.from(document.querySelectorAll("iframe, frame")).map((node) => node.src).filter(Boolean),
      candidates: Array.from(candidates.values()),
    };
  })()`;
}

// 语雀 .rp 附件卡的预览 iframe 是懒加载的：卡片进入视口后才挂载，离开视口会
// 卸载。因此解析前必须把 localdoc 卡片逐个滚进视口（滚到页底反而会让卡片出屏）。
function buildScrollCardsScript(cardIndex) {
  return String.raw`(() => {
    const cards = Array.from(document.querySelectorAll("ne-card[data-card-name='localdoc']"));
    if (!cards.length) return { cards: 0, scrolled: null };
    const target = cards[Math.min(cardIndex, cards.length - 1)];
    target.scrollIntoView({ block: "center" });
    return { cards: cards.length, scrolled: cardIndex };
  })()`;
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  await ensureProxyReady();

  let targetId = "";
  try {
    const tab = await getJson(`/new?url=${encodeURIComponent(previewUrl)}`, 30000);
    targetId = tab?.targetId || tab?.id || "";
    if (!targetId) throw new Error(`Unable to create CDP tab: ${JSON.stringify(tab)}`);

    let snapshot = null;
    let cardCount = 0;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      snapshot = await postEval(targetId, buildExtractionScript(), 20000);
      const first = snapshot?.candidates?.[0];
      if (first?.url) break;
      // 语雀 .rp 附件卡（localdoc）的预览 iframe 懒加载：滚进视口才挂载。
      // 每两张 attempt 滚一张卡（含等待内层 iframe 加载的时间）。
      cardCount = snapshot?.localDocCards || 0;
      if (cardCount > 0) {
        const cardIndex = Math.min(Math.floor(attempt / 2), cardCount - 1);
        await postEval(targetId, buildScrollCardsScript(cardIndex), 20000).catch(() => null);
        await sleep(3000);
      } else {
        await sleep(1500);
      }
    }

    const first = snapshot?.candidates?.[0];
    if (!first?.url) {
      throw new Error(
        [
          "No Axure index.html iframe was found in the Yuque preview page.",
          `Page title: ${snapshot?.title || ""}`,
          `Page URL: ${snapshot?.pageUrl || previewUrl}`,
          `localdoc cards: ${snapshot?.localDocCards ?? 0}`,
          `Detected iframes: ${(snapshot?.iframeUrls || []).join(", ") || "none"}`,
          `If the document requires login, open it in ${browserDisplayName()} first and confirm the preview iframe is visible.`,
        ].join("\n")
      );
    }

    const indexUrl = first.url;
    const referer = snapshot?.pageUrl || previewUrl;
    const userAgent = snapshot?.userAgent || "Mozilla/5.0";
    const curl = [
      `curl ${shellQuote(indexUrl)} \\`,
      "  -H 'accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' \\",
      `  -H ${shellQuote(`referer: ${referer}`)} \\`,
      `  -H ${shellQuote(`user-agent: ${userAgent}`)}`,
    ].join("\n");

    const result = {
      indexUrl,
      curl,
      source: first.source,
      pageUrl: referer,
      title: snapshot?.title || "",
    };

    if (outputJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      console.log(`index_url=${indexUrl}`);
      console.log(`source=${first.source}`);
      console.log("");
      console.log(curl);
    }
  } finally {
    if (targetId && !keepOpen) {
      try {
        await getJson(`/close?target=${encodeURIComponent(targetId)}`, 5000);
      } catch {}
    }
  }
}

main().catch((error) => {
  console.error(error?.message || String(error));
  process.exit(1);
});
