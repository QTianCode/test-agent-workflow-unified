#!/usr/bin/env node
/**
 * mirror-axure-html.mjs — 镜像语雀 Axure 原型的静态资源到本地目录。
 *
 * Vendored & trimmed from @rrzu-skill/rrzu-yuque-axure-html-reader
 * (MIT, author: zhangwenquan, https://fe.rrzu.com/npm)。
 * 原脚本见 D:/Work/rrzu-yuque-axure-html-reader/rrzu-yuque-axure-html-reader。
 *
 * 本项目裁剪说明（相对原脚本）：
 *   - 移除 navigation.html 生成（本项目不渲染离线导航页）；
 *   - 移除页面拖拽脚本注入（同上）；
 *   - 移除 axure-extracted-text.txt 文本抽取（由本项目 1-prd-analysis/prd_normalize.py
 *     按 data.js 坐标做更精确的阅读顺序还原，替代之）。
 * 保留：真实 index.html 解析（调 resolve 脚本）、静态资源递归下载、
 *       页面清单发现（data/document.js）、missing_html_refs 完整性校验、
 *       mirror-manifest.txt 输出。
 *
 * 用法：
 *   node mirror-axure-html.mjs --preview-url <yuque-preview-url> [--output-dir <dir>] [--browser auto]
 *   node mirror-axure-html.mjs --index-url <axure-index-url> [--output-dir <dir>]
 */
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const RESOLVER_SCRIPT = path.join(SCRIPT_DIR, "resolve-yuque-axure-index.mjs");
const AXURE_INDEX_PATTERN = /^https?:\/\/axure\.nlark\.com\/.*\/index\.html(?:[?#].*)?$/i;
const RP_PATTERN = /\.rp(?:$|[?#/])/i;
const HTML_REFERENCE_PATTERN = /(?:src|href)=["']([^"']+)["']/gi;
const CSS_REFERENCE_PATTERN = /url\((?:["']?)([^"')]+)["']?\)/gi;
const PAGE_PATTERN = /"([^"]+\.html)"/gi;

function usage() {
  console.error([
    "Usage:",
    "  node mirror-axure-html.mjs --preview-url <yuque-preview-url> [--output-dir ./axure-pages] [--browser auto]",
    "  node mirror-axure-html.mjs --index-url <axure-index-url> [--output-dir ./axure-pages]",
  ].join("\n"));
  process.exit(2);
}

function normalizeBrowser(value) {
  const normalized = String(value || "auto").trim().toLowerCase();
  if (["edge", "msedge", "microsoft-edge", "microsoft edge"].includes(normalized)) return "edge";
  if (["chrome", "google-chrome", "chromium"].includes(normalized)) return "chrome";
  return "auto";
}

function readOption(args, names) {
  for (const name of names) {
    const index = args.findIndex((arg) => arg === name);
    if (index >= 0) return args[index + 1] || "";
    const inline = args.find((arg) => arg.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
  }
  return "";
}

function parseArgs() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) usage();

  const indexUrl = readOption(args, ["--index-url"]);
  const previewUrl = readOption(args, ["--preview-url"]);
  const outputDir = readOption(args, ["--output-dir"]) || "./axure-pages";
  const browser = normalizeBrowser(readOption(args, ["--browser"]) || "auto");

  return { indexUrl, previewUrl, outputDir, browser };
}

function rejectRp(value) {
  if (RP_PATTERN.test(String(value || ""))) {
    throw new Error(`Rejected .rp reference. Provide the real Axure index.html URL instead: ${value}`);
  }
}

function isIgnorableReference(value) {
  const trimmed = String(value || "").trim();
  return !trimmed || trimmed.startsWith("#") || /^data:/i.test(trimmed) || /^javascript:/i.test(trimmed);
}

function decodePathname(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function safeRelativePathFromUrl(url, baseUrl) {
  const target = new URL(url);
  const base = new URL(baseUrl);
  const targetPath = decodePathname(target.pathname);
  const basePath = decodePathname(base.pathname);

  if (target.host !== base.host || !targetPath.toLowerCase().startsWith(basePath.toLowerCase())) {
    throw new Error(`Rejected URL outside Axure preview root: ${url}`);
  }

  return targetPath.slice(basePath.length) || "index.html";
}

function localPath(outputRoot, relativePath) {
  const candidate = path.resolve(outputRoot, relativePath.replaceAll("/", path.sep));
  const rootWithSep = outputRoot.endsWith(path.sep) ? outputRoot : `${outputRoot}${path.sep}`;
  if (candidate !== outputRoot && !candidate.toLowerCase().startsWith(rootWithSep.toLowerCase())) {
    throw new Error(`Rejected path outside output directory: ${relativePath}`);
  }
  return candidate;
}

function collectReferences(content, extension) {
  const references = [];
  const pattern = [".html", ".htm"].includes(extension) ? HTML_REFERENCE_PATTERN : extension === ".css" ? CSS_REFERENCE_PATTERN : null;
  if (!pattern) return references;

  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(content))) references.push(match[1]);
  return references;
}

function resolveAxureIndexUrlFromPreview(previewUrl, browser) {
  const result = spawnSync(process.execPath, [RESOLVER_SCRIPT, previewUrl, "--json", "--browser", browser], {
    encoding: "utf8",
    windowsHide: true,
  });

  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout);
    throw new Error("Failed to resolve Axure index.html from preview URL.");
  }

  let payload;
  try {
    payload = JSON.parse(result.stdout);
  } catch {
    throw new Error(`Resolver returned non-JSON output: ${result.stdout.slice(0, 200)}`);
  }

  if (!payload.indexUrl) throw new Error("Resolver did not return indexUrl.");
  console.error(`Resolved Axure index.html from preview URL: ${payload.indexUrl}`);
  return payload.indexUrl;
}

async function downloadUrl(url, destination, indexUrl) {
  const response = await fetch(url, {
    headers: {
      referer: indexUrl,
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/148 Safari/537.36",
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);

  const buffer = Buffer.from(await response.arrayBuffer());
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, buffer);
}

function addDownload(url, { queue, queued, baseUrl }) {
  rejectRp(url);
  const target = new URL(url);
  const base = new URL(baseUrl);
  if (target.host !== base.host) return;
  if (!decodePathname(target.pathname).toLowerCase().startsWith(decodePathname(base.pathname).toLowerCase())) return;

  target.hash = "";
  const normalized = target.href;
  if (!queued.has(normalized)) {
    queued.add(normalized);
    queue.push(normalized);
  }
}

async function processQueue(context) {
  const { queue, downloaded, failed, outputRoot, baseUrl, indexUrl } = context;
  while (queue.length > 0) {
    const url = queue.shift();
    const relativePath = safeRelativePathFromUrl(url, baseUrl);
    const destination = localPath(outputRoot, relativePath);

    try {
      await downloadUrl(url, destination, indexUrl);
      downloaded.push(relativePath);
    } catch (error) {
      failed.push(`${relativePath} -> ${error.message}`);
      continue;
    }

    const extension = path.extname(destination).toLowerCase();
    if (![".html", ".htm", ".css"].includes(extension)) continue;

    const content = await fs.readFile(destination, "utf8");
    for (const reference of collectReferences(content, extension)) {
      if (isIgnorableReference(reference)) continue;
      rejectRp(reference);
      addDownload(new URL(reference, url).href, context);
    }
  }
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const options = parseArgs();
  let indexUrl = options.indexUrl || options.previewUrl;
  if (!indexUrl) usage();

  if (!AXURE_INDEX_PATTERN.test(indexUrl)) {
    console.error("Input is not an Axure index.html URL. Treating it as a Yuque preview URL...");
    indexUrl = resolveAxureIndexUrlFromPreview(indexUrl, options.browser);
  }

  rejectRp(indexUrl);
  const index = new URL(indexUrl);
  if (!["http:", "https:"].includes(index.protocol)) throw new Error("IndexUrl must use http or https.");
  if (!index.pathname.toLowerCase().endsWith("/index.html")) {
    throw new Error("IndexUrl must point to a real Axure index.html file.");
  }

  const baseUrl = new URL(".", index).href;
  const outputRoot = path.resolve(options.outputDir);
  await fs.mkdir(outputRoot, { recursive: true });

  const context = { queue: [], queued: new Set(), downloaded: [], failed: [], outputRoot, baseUrl, indexUrl };
  addDownload(index.href, context);
  addDownload(new URL("resources/scripts/player/init.js", baseUrl).href, context);
  addDownload(new URL("data/document.js", baseUrl).href, context);
  addDownload(new URL("resources/images/transparent.gif", baseUrl).href, context);
  addDownload(new URL("resources/images/favicon_play.ico", baseUrl).href, context);
  await processQueue(context);

  const documentPath = localPath(outputRoot, "data/document.js");
  if (!(await fileExists(documentPath))) throw new Error("Unable to download data/document.js.");

  const documentContent = await fs.readFile(documentPath, "utf8");
  const pageNames = [];
  const seenPages = new Set();
  PAGE_PATTERN.lastIndex = 0;
  let pageMatch;
  while ((pageMatch = PAGE_PATTERN.exec(documentContent))) {
    const pageName = pageMatch[1];
    if (pageName.toLowerCase() === "index.html" || seenPages.has(pageName)) continue;
    seenPages.add(pageName);
    pageNames.push(pageName);
  }

  for (const pageName of pageNames) {
    rejectRp(pageName);
    addDownload(new URL(pageName, baseUrl).href, context);
  }
  await processQueue(context);

  const pages = [];
  for (const pageName of pageNames) {
    const decodedName = decodePathname(pageName);
    if (await fileExists(localPath(outputRoot, decodedName))) {
      pages.push(decodedName.replaceAll("\\", "/"));
    }
  }

  const missing = [];
  for (const page of pages) {
    const html = await fs.readFile(localPath(outputRoot, page), "utf8");
    for (const reference of collectReferences(html, ".html")) {
      if (isIgnorableReference(reference) || /^https?:/i.test(reference)) continue;
      const targetUrl = new URL(reference, new URL(page, baseUrl)).href;
      const target = new URL(targetUrl);
      const base = new URL(baseUrl);
      if (target.host !== base.host) continue;
      if (!decodePathname(target.pathname).toLowerCase().startsWith(decodePathname(base.pathname).toLowerCase())) continue;
      const relativePath = safeRelativePathFromUrl(targetUrl, baseUrl);
      if (!(await fileExists(localPath(outputRoot, relativePath)))) missing.push(`${page}: ${reference}`);
    }
  }

  const manifest = [
    `index_url=${indexUrl}`,
    `pages=${pages.length}`,
    `downloaded=${context.downloaded.length}`,
    `failed=${context.failed.length}`,
    `missing_html_refs=${missing.length}`,
    "",
    "[pages]",
    ...pages,
    "",
    "[failed]",
    ...context.failed,
    "",
    "[missing_html_refs]",
    ...missing,
  ];

  await fs.writeFile(localPath(outputRoot, "mirror-manifest.txt"), `${manifest.join("\n")}\n`, "utf8");
  console.log(manifest.slice(0, 6).join("\n"));
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error));
  process.exit(1);
});
