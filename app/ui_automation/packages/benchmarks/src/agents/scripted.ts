import type { AssertionReq, Snapshot } from "@ui-auto-agent/driver-contract";
import {
  callTool,
  isScreenshotResponse,
  type HandlerContext,
  type ToolName,
  type ToolResponse,
} from "@ui-auto-agent/mcp-server";
import type { BenchmarkTask } from "../types.js";
import type { RunMetrics } from "../metrics.js";
import { task01FormLoginSubmit } from "../tasks/01-form-login-submit.js";
import { task02SpaNavigateFilter } from "../tasks/02-spa-navigate-filter.js";
import { task05DropdownFormFill } from "../tasks/05-dropdown-form-fill.js";
import { task06ScrollLoadCrossClick } from "../tasks/06-scroll-load-cross-click.js";
import { task07AssertStateChange } from "../tasks/07-assert-state-change.js";
import { task08ErrorRecoveryStaleRef } from "../tasks/08-error-recovery-stale-ref.js";
import { task09MultiStepEcommerce } from "../tasks/09-multi-step-ecommerce.js";
import { task03OauthRedirect } from "../tasks/03-oauth-redirect.js";
import { task04PopupLogin } from "../tasks/04-popup-login.js";
import { task10CrossPageSwitch } from "../tasks/10-cross-page-switch.js";

/**
 * scripted 确定性参考 agent — 设计文档 §13
 * 对每个 M1 任务写死一组工具调用序列（不经过 LLM），回归验证工具层/driver/fixtures 端到端正确性。
 * 用结构化 locator（role/text/css），不用硬编码 ref（ref 是 snapshot 动态分配的）。
 */

const FIXTURE = "http://localhost:3000";

const TASKS: BenchmarkTask[] = [
  task01FormLoginSubmit,
  task02SpaNavigateFilter,
  task03OauthRedirect,
  task04PopupLogin,
  task05DropdownFormFill,
  task06ScrollLoadCrossClick,
  task07AssertStateChange,
  task08ErrorRecoveryStaleRef,
  task09MultiStepEcommerce,
  task10CrossPageSwitch,
];

interface CallStats {
  toolCalls: number;
  tokenEstimate: number;
  recovered: boolean;
}

async function call(
  ctx: HandlerContext,
  name: Exclude<ToolName, "get_visual_request">,
  args: Record<string, unknown>,
  stats: CallStats,
): Promise<ToolResponse> {
  stats.toolCalls += 1;
  const result = await callTool(ctx, name, args);
  if (isScreenshotResponse(result)) {
    throw new Error("unexpected screenshot response in scripted agent");
  }
  stats.tokenEstimate += JSON.stringify(result).length / 4;
  return result;
}

function requireOk(r: ToolResponse, action: string): ToolResponse {
  if (!r.ok) {
    throw new Error(`${action} failed: ${JSON.stringify(r.error)}`);
  }
  return r;
}

async function createSession(
  ctx: HandlerContext,
  stats: CallStats,
): Promise<string> {
  const s = requireOk(await call(ctx, "create_session", {}, stats), "create_session");
  return (s.data as { session_id: string }).session_id;
}

async function mustAssert(
  ctx: HandlerContext,
  sessionId: string,
  assertion: AssertionReq,
  stats: CallStats,
  pageId?: string,
): Promise<void> {
  const r = await call(ctx, "assert", { session_id: sessionId, ...(pageId ? { pageId } : {}), ...assertion }, stats);
  requireOk(r, "assert");
}

function findRef(snapshot: Snapshot, role: string, name: string): string | undefined {
  const stack = [...snapshot.tree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.role === role && node.name === name) return node.ref;
    if (node.children) stack.push(...node.children);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 各任务脚本
// ---------------------------------------------------------------------------

async function task01(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/login.html` }, stats), "navigate");
  requireOk(await call(ctx, "snapshot", { session_id: id }, stats), "snapshot");
  requireOk(await call(ctx, "type", { session_id: id, locator: { kind: "role", role: "textbox", name: "Username" }, text: "demouser" }, stats), "type username");
  requireOk(await call(ctx, "type", { session_id: id, locator: { kind: "role", role: "textbox", name: "Password" }, text: "demopass" }, stats), "type password");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Login" } }, stats), "click login");
  for (const a of task01FormLoginSubmit.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task02(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/spa-list.html` }, stats), "navigate");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "link", name: "Products" } }, stats), "click products");
  requireOk(await call(ctx, "type", { session_id: id, locator: { kind: "role", role: "textbox", name: "Search" }, text: "phone" }, stats), "type search");
  for (const a of task02SpaNavigateFilter.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task05(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/signup.html` }, stats), "navigate");
  requireOk(await call(ctx, "select", { session_id: id, locator: { kind: "role", role: "combobox", name: "Country" }, values: ["China"] }, stats), "select country");
  requireOk(await call(ctx, "type", { session_id: id, locator: { kind: "role", role: "textbox", name: "Name" }, text: "Test User" }, stats), "type name");
  requireOk(await call(ctx, "type", { session_id: id, locator: { kind: "role", role: "textbox", name: "Email" }, text: "test@example.com" }, stats), "type email");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Submit" } }, stats), "click submit");
  for (const a of task05DropdownFormFill.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task06(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/infinite-list.html` }, stats), "navigate");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Load All" } }, stats), "click load all");
  for (const a of task06ScrollLoadCrossClick.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task07(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/toggle.html` }, stats), "navigate");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Toggle" } }, stats), "click on");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Toggle" } }, stats), "click off");
  for (const a of task07AssertStateChange.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task08(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/re-render.html` }, stats), "navigate");
  const snap1 = requireOk(await call(ctx, "snapshot", { session_id: id }, stats), "snapshot1");
  const snapshot1 = (snap1.data as { snapshot: Snapshot }).snapshot;
  const oldRef = findRef(snapshot1, "textbox", "Name");
  if (oldRef === undefined) throw new Error("no Name textbox ref");

  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Refresh" } }, stats), "click refresh");

  // 重新 snapshot → 新 snapshotId，使旧 ref 表失效
  requireOk(await call(ctx, "snapshot", { session_id: id }, stats), "re-snapshot");

  // 用旧 ref（旧 snapshotId）→ 预期 STALE_REF
  const stale = await call(ctx, "type", { session_id: id, locator: { kind: "ref", ref: oldRef, snapshotId: snapshot1.snapshotId }, text: "x" }, stats);
  if (stale.ok || (stale.error?.code ?? "") !== "STALE_REF") {
    throw new Error(`expected STALE_REF, got ${JSON.stringify(stale)}`);
  }
  stats.recovered = true;

  // 用结构化 locator 继续完成任务
  requireOk(await call(ctx, "type", { session_id: id, locator: { kind: "role", role: "textbox", name: "Name" }, text: "test" }, stats), "type name");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Submit" } }, stats), "click submit");
  for (const a of task08ErrorRecoveryStaleRef.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task09(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/shop.html` }, stats), "navigate");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "css", selector: ".product:nth-child(2) .add-to-cart" } }, stats), "add 2nd to cart");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Checkout" } }, stats), "checkout");
  requireOk(await call(ctx, "type", { session_id: id, locator: { kind: "role", role: "textbox", name: "Address" }, text: "123 Main St" }, stats), "type address");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Place Order" } }, stats), "place order");
  for (const a of task09MultiStepEcommerce.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task03(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/oauth-start.html` }, stats), "navigate");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Login with OAuth" } }, stats), "oauth login");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Allow" } }, stats), "allow");
  for (const a of task03OauthRedirect.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task04(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/popup-login.html` }, stats), "navigate");
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Login" } }, stats), "open popup");
  requireOk(await call(ctx, "wait", { session_id: id, condition: { type: "page-count", count: 2, timeoutMs: 5_000 } }, stats), "wait popup");
  let pages = (requireOk(await call(ctx, "list_pages", { session_id: id }, stats), "list pages").data as { pages: Array<{ pageId: string }> }).pages;
  const popup = pages[1]?.pageId;
  if (!popup) throw new Error("popup page not created");
  requireOk(await call(ctx, "type", { session_id: id, pageId: popup, locator: { kind: "role", role: "textbox", name: "Username" }, text: "demo" }, stats), "popup username");
  requireOk(await call(ctx, "type", { session_id: id, pageId: popup, locator: { kind: "role", role: "textbox", name: "Password" }, text: "secret" }, stats), "popup password");
  requireOk(await call(ctx, "click", { session_id: id, pageId: popup, locator: { kind: "role", role: "button", name: "Submit" } }, stats), "popup submit");
  pages = (requireOk(await call(ctx, "list_pages", { session_id: id }, stats), "list pages").data as { pages: Array<{ pageId: string }> }).pages;
  const main = pages[0]?.pageId;
  if (!main) throw new Error("main page missing");
  requireOk(await call(ctx, "switch_page", { session_id: id, pageId: main }, stats), "switch main");
  for (const a of task04PopupLogin.success.assertions) await mustAssert(ctx, id, a, stats);
  await call(ctx, "close_session", { session_id: id }, stats);
}

async function task10(ctx: HandlerContext, stats: CallStats): Promise<void> {
  const id = await createSession(ctx, stats);
  requireOk(await call(ctx, "navigate", { session_id: id, url: `${FIXTURE}/fixtures/counter.html` }, stats), "navigate");
  await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "+1" } }, stats);
  await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "+1" } }, stats);
  requireOk(await call(ctx, "click", { session_id: id, locator: { kind: "role", role: "button", name: "Open Counter B" } }, stats), "open counter B");
  requireOk(await call(ctx, "wait", { session_id: id, condition: { type: "page-count", count: 2, timeoutMs: 5_000 } }, stats), "wait counter B");
  let pages = (requireOk(await call(ctx, "list_pages", { session_id: id }, stats), "list pages").data as { pages: Array<{ pageId: string; url: string }> }).pages;
  const pageA = pages.find((p) => p.url.includes("/counter") && !p.url.includes("?b=1"))?.pageId;
  const pageB = pages.find((p) => p.url.includes("?b=1"))?.pageId ?? pages.find((p) => p.pageId !== pageA)?.pageId;
  if (!pageA || !pageB) throw new Error("two pages required");
  await call(ctx, "click", { session_id: id, pageId: pageB, locator: { kind: "role", role: "button", name: "+1" } }, stats);
  requireOk(await call(ctx, "switch_page", { session_id: id, pageId: pageA }, stats), "switch page A");
  for (const a of task10CrossPageSwitch.success.assertions) await mustAssert(ctx, id, a, stats, pageA);
  await call(ctx, "close_session", { session_id: id }, stats);
}

const SCRIPTS: Record<string, (ctx: HandlerContext, stats: CallStats) => Promise<void>> = {
  [task01FormLoginSubmit.id]: task01,
  [task02SpaNavigateFilter.id]: task02,
  [task05DropdownFormFill.id]: task05,
  [task06ScrollLoadCrossClick.id]: task06,
  [task07AssertStateChange.id]: task07,
  [task08ErrorRecoveryStaleRef.id]: task08,
  [task09MultiStepEcommerce.id]: task09,
  [task03OauthRedirect.id]: task03,
  [task04PopupLogin.id]: task04,
  [task10CrossPageSwitch.id]: task10,
};

/** 运行单个任务的 scripted 序列，返回指标 */
export async function runScriptedTask(
  task: BenchmarkTask,
  ctx: HandlerContext,
): Promise<RunMetrics> {
  const stats: CallStats = { toolCalls: 0, tokenEstimate: 0, recovered: false };
  const start = Date.now();

  let success = false;
  try {
    const script = SCRIPTS[task.id];
    if (script === undefined) {
      throw new Error(`no scripted agent for task ${task.id}`);
    }
    await script(ctx, stats);
    success = true;
  } catch {
    success = false;
  }

  return {
    taskId: task.id,
    success,
    toolCalls: stats.toolCalls,
    tokenEstimate: Math.round(stats.tokenEstimate),
    durationMs: Date.now() - start,
    recovered: stats.recovered,
    traceCompleteness: 1,
  };
}

export { TASKS };
