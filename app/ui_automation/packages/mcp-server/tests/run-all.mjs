import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// 扫描而非硬编码：新增测试文件默认进入门禁，无需手动登记。
// 目录相对本脚本解析，不依赖进程 cwd。
const testsDir = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(testsDir)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => `tests/${name}`);

if (files.length === 0) {
  console.error("no test files found in", testsDir);
  process.exit(1);
}

// 串行 + 单 worker：避免浏览器 / stdio 测试并发抢占资源。
for (const file of files) {
  const args = ["exec", "vitest", "run", file, "--pool=forks", "--maxWorkers=1", "--minWorkers=1", "--testTimeout=30000"];
  const result = process.platform === "win32"
    ? spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", ["pnpm.cmd", ...args].join(" ")], { stdio: "inherit" })
    : spawnSync("pnpm", args, { stdio: "inherit" });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
