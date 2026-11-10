#!/usr/bin/env node
/**
 * 用**本仓库内化的真实 Harness** 校验编译器产出的 case。
 *
 * 为什么需要它：本地 `case-v1.schema.json` 只镜像了契约的**子集**，它能通过不代表
 * 真实 Harness 认。历史踩过的坑：
 *   - `http://foo bar/path` 本地放行，Harness 的 `z.string().url()` 判 Invalid url；
 *   - `retry` 被误读成必填（实际 zod `.default({})` 让它可选）。
 * 这类差异只有对着真实构建产物跑一遍才能发现。
 *
 * 用法：
 *   node app/ui_automation/tools/verify_against_harness.mjs [case目录]
 *
 * 默认校验 `<REQ>/automation/cases`。Harness 位置取环境变量 `UI_HARNESS_DIST`，
 * 缺省 `<repo>/app/ui_automation/packages/harness/dist/src`。
 * **Harness 构建产物不存在时以退出码 2 明确跳过**，而不是假装通过。
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

const SKIP_EXIT = 2;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(UI_ROOT, "..", "..");
const HARNESS_DIST =
  process.env.UI_HARNESS_DIST || path.join(UI_ROOT, "packages", "harness", "dist", "src");

const targetDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(REPO_ROOT, "demo", "automation", "cases");

if (!existsSync(HARNESS_DIST)) {
  console.error(`[skip] 未找到 Harness 构建产物：${HARNESS_DIST}`);
  console.error(`       先在 app/ui_automation 下运行 pnpm -r build 后重试。`);
  process.exit(SKIP_EXIT);
}

function loadYaml() {
  for (const candidate of [
    path.join(UI_ROOT, "node_modules", "yaml"),
    path.join(UI_ROOT, "packages", "harness", "node_modules", "yaml"),
    "yaml",
  ]) {
    try {
      return require(candidate);
    } catch {
      /* 继续尝试下一个来源 */
    }
  }
  throw new Error("无法加载 yaml 解析库（尝试过 ui_automation 的 node_modules 与全局 yaml）");
}

const YAML = loadYaml();
const { parseCaseDefinition } = require(path.join(HARNESS_DIST, "case-schema.js"));
const { dryRunCase } = require(path.join(HARNESS_DIST, "dry-run.js"));

if (!existsSync(targetDir)) {
  console.error(`[fail] 目录不存在：${targetDir}`);
  process.exit(1);
}

const caseFiles = readdirSync(targetDir)
  .filter((name) => name.endsWith(".yaml") || name.endsWith(".yml"))
  .filter((name) => name.startsWith("case-"))
  .sort();

if (caseFiles.length === 0) {
  console.error(`[fail] ${targetDir} 下没有 case-*.yaml，无法验证（是不是没先跑 compile？）`);
  process.exit(1);
}

let failed = 0;
let warned = 0;

for (const name of caseFiles) {
  const raw = YAML.parse(readFileSync(path.join(targetDir, name), "utf8"));
  const label = `${name} (${raw?.name ?? "?"})`;

  let definition;
  try {
    definition = parseCaseDefinition(raw);
  } catch (error) {
    failed += 1;
    console.error(`[FAIL] ${label}: 真实 schema 拒绝 -> ${error.message}`);
    continue;
  }

  let result;
  try {
    result = dryRunCase(definition);
  } catch (error) {
    failed += 1;
    console.error(`[FAIL] ${label}: dry-run 抛错 -> ${error.message}`);
    continue;
  }

  const blocking = (result.issues ?? []).filter((issue) => issue.severity === "blocked");
  const warnings = (result.issues ?? []).filter((issue) => issue.severity === "warning");

  if (result.status === "blocked" || blocking.length > 0) {
    failed += 1;
    console.error(`[FAIL] ${label}: schema 通过，但 dry-run=${result.status}`);
    for (const issue of blocking) {
      console.error(`       ${issue.code} ${issue.stepId ?? ""} ${issue.message}`);
    }
    continue;
  }

  if (warnings.length > 0) {
    warned += 1;
    console.log(`[WARN] ${label}: dry-run=${result.status}`);
    for (const issue of warnings) {
      console.log(`       ${issue.code} ${issue.stepId ?? ""} ${issue.message}`);
    }
    continue;
  }

  console.log(`[PASS] ${label}: schema 通过, dry-run=${result.status}`);
  console.log(
    `       导航审查=${result.navigationReview.status}, requiredInputs=${
      result.inputContract.required.join(",") || "无"
    }`
  );
}

console.log("");
console.log(`校验目录：${targetDir}`);
console.log(`结论：${caseFiles.length - failed} 通过 / ${failed} 失败 / ${warned} 警告`);

process.exit(failed > 0 ? 1 : 0);
