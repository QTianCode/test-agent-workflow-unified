import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { access, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * fixtures 静态站 — 设计文档 §13
 * 本地 HTTP server，serving 基准页面（不依赖外部公网实时状态）。
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_PAGES_DIR = path.join(__dirname, "..", "pages");
const COMPILED_PAGES_DIR = path.join(__dirname, "..", "..", "pages");

async function resolvePagesDir(): Promise<string> {
  try {
    await access(SOURCE_PAGES_DIR);
    return SOURCE_PAGES_DIR;
  } catch {
    return COMPILED_PAGES_DIR;
  }
}

/** 非 /fixtures/*.html 的特殊路由 → 页面文件（任务断言需要的落地页） */
const SPECIAL_ROUTES: Record<string, string> = {
  "/home": "home.html",
  "/products": "spa-list.html",
  "/signup/done": "signup-done.html",
  "/order/confirmed": "order-confirmed.html",
  "/oauth/start": "oauth-start.html",
  "/oauth/authorize": "oauth-authorize.html",
  "/dashboard": "dashboard.html",
  "/popup-login": "popup-login.html",
  "/popup-login-form.html": "popup-login-form.html",
  "/counter": "counter.html",
  "/iframe": "iframe.html",
  "/file-transfer": "file-transfer.html",
  "/drag-keyboard": "drag-keyboard.html",
  "/recording-contexts": "recording-contexts.html",
  "/visual-fallback": "visual-fallback.html",
  "/visual-grounding": "visual-grounding.html",
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
};

export interface FixtureServerHandle {
  port: number;
  close(): Promise<void>;
}

/** 启动基准站点，返回 handle（含 close） */
export function startFixtureServer(port = 3000): Promise<FixtureServerHandle> {
  const pagesDirPromise = resolvePagesDir();
  const server: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://localhost:${port}`);
      let file: string;

      if (url.pathname.startsWith("/fixtures/")) {
        // 静态基准页面：/fixtures/login.html → pages/login.html
        file = path.basename(url.pathname);
      } else if (SPECIAL_ROUTES[url.pathname] !== undefined) {
        file = SPECIAL_ROUTES[url.pathname];
      } else {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
      }

      const ext = path.extname(file).toLowerCase();
      const pagesDir = await pagesDirPromise;
      const body = await readFile(path.join(pagesDir, file));
      res.writeHead(200, { "Content-Type": MIME[ext] ?? "text/plain" });
      res.end(body);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => {
      const actualPort = (server.address() as AddressInfo).port;
      resolve({
        port: actualPort,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          }),
      });
    });
  });
}
