import { z } from "zod";

/**
 * M1 工具 schema — 设计文档 §5.3
 * 统一 Locator union + 各工具入参。pageId 只在工具顶层（§5.2 单一来源）。
 */

/**
 * frame 嵌套 locator — 与 web-driver 的 toNestedFrameLocator 支持集对齐：
 * role / text / label / menuItem / testId / css / xpath。
 * ref / coord / nl 在 frame 内无效（driver 会抛 STALE_REF），故不放开。
 */
const FrameNestedLocatorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("role"), role: z.string(), name: z.string().optional() }),
  z.object({ kind: z.literal("text"), text: z.string(), exact: z.boolean().optional() }),
  z.object({ kind: z.literal("label"), label: z.string() }),
  z.object({
    kind: z.literal("menuItem"),
    name: z.string(),
    exact: z.boolean().optional(),
    menu: z.union([
      z.object({ kind: z.literal("role"), role: z.string(), name: z.string().optional() }),
      z.object({ kind: z.literal("css"), selector: z.string() }),
      z.object({ kind: z.literal("testId"), id: z.string() }),
    ]).optional(),
  }),
  z.object({ kind: z.literal("testId"), id: z.string() }),
  z.object({ kind: z.literal("css"), selector: z.string() }),
  z.object({ kind: z.literal("xpath"), expr: z.string() }),
]);

/** Locator union — 设计文档 §5.2 */
export const LocatorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ref"), ref: z.string(), snapshotId: z.string() }),
  z.object({ kind: z.literal("role"), role: z.string(), name: z.string().optional() }),
  z.object({ kind: z.literal("text"), text: z.string(), exact: z.boolean().optional() }),
  z.object({ kind: z.literal("label"), label: z.string() }),
  z.object({
    kind: z.literal("menuItem"),
    name: z.string(),
    exact: z.boolean().optional(),
    menu: z.union([
      z.object({ kind: z.literal("role"), role: z.string(), name: z.string().optional() }),
      z.object({ kind: z.literal("css"), selector: z.string() }),
      z.object({ kind: z.literal("testId"), id: z.string() }),
    ]).optional(),
  }),
  z.object({ kind: z.literal("testId"), id: z.string() }),
  z.object({ kind: z.literal("css"), selector: z.string() }),
  z.object({ kind: z.literal("xpath"), expr: z.string() }),
  z.object({ kind: z.literal("coord"), x: z.number(), y: z.number() }),
  z.object({ kind: z.literal("nl"), description: z.string() }),
  z.object({ kind: z.literal("frame"), selector: z.string(), locator: FrameNestedLocatorSchema }),
]);

/** wait condition — 设计文档 §5.3 */
const WaitConditionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("locator-visible"), locator: LocatorSchema }),
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("url"), url: z.string() }),
  z.object({ type: z.literal("page-count"), count: z.number().int().positive(), timeoutMs: z.number().int().positive().max(120_000).optional() }),
]);

/** create_session options */
const CreateSessionOptionsSchema = z.object({
  browser: z.enum(["chromium", "firefox", "webkit"]).optional(),
  cdpEndpoint: z.string().url().optional(),
  headless: z.boolean().optional(),
  viewport: z.object({ width: z.number(), height: z.number() }).optional(),
  locale: z.string().optional(),
});

const ScreenshotClipSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

/** 断言 kind + expected（boolean 用于 visible/enabled/exists，string 用于 text/value/url） */
const AssertKindSchema = z.enum(["visible", "enabled", "text", "exists", "value", "url"]);
const AssertExpectedSchema = z.union([z.string(), z.boolean()]);

export const ToolSchemas = {
  get_feature_menu: z.object({}),
  list_cases: z.object({}),
  get_case: z.object({ case_name: z.string(), source: z.enum(["case", "example", "template"]).optional() }),
  validate_case: z.object({ case_name: z.string(), source: z.enum(["case", "example", "template"]).optional() }),
  create_case: z.object({ template_name: z.string(), case_name: z.string() }),
  start_flow: z.object({ case_name: z.string(), source: z.enum(["case", "example"]).optional(), inputs: z.record(z.string()).optional(), flow_run_id: z.string().optional(), request_run_id: z.string().optional(), agent_model: z.string().optional(), defer_finish: z.boolean().optional() }),
  finish_request: z.object({ request_run_id: z.string(), status: z.enum(["passed", "failed", "cancelled"]).optional() }),
  dry_run_flow: z.object({ case_name: z.string(), source: z.enum(["case", "example"]).optional() }),
  get_flow_report: z.object({ flow_run_id: z.string() }),
  get_visual_request: z.object({ flow_run_id: z.string() }),
  submit_visual_candidate: z.object({ flow_run_id: z.string(), step_id: z.string(), candidate: z.object({ x: z.number(), y: z.number(), kind: z.enum(["box", "point"]).optional(), width: z.number().positive().optional(), height: z.number().positive().optional() }), confidence: z.number().min(0).max(1).optional(), reason: z.string().optional(), confirmed: z.boolean().optional() }),
  resume_flow: z.object({ flow_run_id: z.string(), confirmed: z.boolean().optional() }),
  start_batch: z.object({ case_name: z.string(), csv_text: z.string(), csv_path: z.string().optional(), source: z.enum(["case", "example"]).optional(), row_numbers: z.array(z.number().int().min(2)).optional(), stop_on_error: z.boolean().optional(), reject_secrets_in_csv: z.boolean().optional(), copy_input_artifact: z.boolean().optional() }),
  get_batch_report: z.object({ batch_run_id: z.string() }),
  get_capabilities: z.object({ session_id: z.string().optional() }),
  create_session: z.object({ options: CreateSessionOptionsSchema.optional() }),
  close_session: z.object({ session_id: z.string() }),
  list_sessions: z.object({}),
  list_pages: z.object({ session_id: z.string() }),
  switch_page: z.object({ session_id: z.string(), pageId: z.string() }),
  get_trace: z.object({ session_id: z.string(), from: z.number().int().nonnegative().optional(), to: z.number().int().nonnegative().optional() }),
  start_recording: z.object({ session_id: z.string(), pageId: z.string().optional(), name: z.string().optional() }),
  stop_recording: z.object({ session_id: z.string() }),
  list_scripts: z.object({ session_id: z.string().optional() }),
  get_script: z.object({ script_id: z.string() }),
  save_script: z.object({ script: z.unknown() }),
  replay_script: z.object({ script_id: z.string(), inputs: z.record(z.string()).optional() }),

  snapshot: z.object({ session_id: z.string(), pageId: z.string().optional(), frame: z.object({ selector: z.string().optional(), name: z.string().optional(), urlPattern: z.string().optional() }).optional() }),
  screenshot: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    fullPage: z.boolean().optional(),
    clip: ScreenshotClipSchema.optional(),
  }),
  read_attr: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    locator: LocatorSchema,
    attrs: z.array(z.string()),
    frame: z.object({ selector: z.string().optional(), name: z.string().optional(), urlPattern: z.string().optional() }).optional(),
  }),
  read_text: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    frame: z.object({ selector: z.string().optional(), name: z.string().optional(), urlPattern: z.string().optional() }).optional(),
    locator: LocatorSchema,
  }),

  navigate: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    url: z.string(),
    waitUntil: z.enum(["load", "domcontentloaded", "networkidle"]).optional(),
  }),
  click: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    locator: LocatorSchema,
    button: z.enum(["left", "right", "middle"]).optional(),
    doubleClick: z.boolean().optional(),
    modifiers: z.array(z.enum(["Shift", "Control", "Alt", "Meta"])).optional(),
  }),
  type: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    locator: LocatorSchema,
    text: z.string(),
    clearFirst: z.boolean().optional(),
  }),
  select: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    locator: LocatorSchema,
    values: z.array(z.string()),
  }),
  scroll: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    target: LocatorSchema,
    dx: z.number(),
    dy: z.number(),
  }),
  hover: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    locator: LocatorSchema,
  }),
  toggle: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    locator: LocatorSchema,
    checked: z.boolean(),
    force: z.boolean().optional(),
  }),
  scroll_until_visible: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    locator: LocatorSchema,
    maxScrolls: z.number().int().positive(),
    stepY: z.number(),
  }),
  press_key: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    key: z.string(),
  }),
  navigation_history: z.object({ session_id: z.string(), pageId: z.string().optional(), direction: z.enum(["back", "forward", "reload"]) }),
  upload: z.object({ session_id: z.string(), pageId: z.string().optional(), locator: LocatorSchema, filePath: z.union([z.string(), z.array(z.string())]) }),
  download: z.object({ session_id: z.string(), pageId: z.string().optional(), locator: LocatorSchema, suggestedName: z.string().optional() }),
  drag: z.object({ session_id: z.string(), pageId: z.string().optional(), source: LocatorSchema, target: LocatorSchema }),
  key_sequence: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    keys: z.array(z.union([
      z.string(),
      z.object({ key: z.string(), event: z.enum(["down", "up", "press"]) }),
    ])).min(1),
  }),
  wait: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    condition: WaitConditionSchema,
  }),
  assert: z.object({
    session_id: z.string(),
    pageId: z.string().optional(),
    kind: AssertKindSchema,
    locator: LocatorSchema.optional(),
    expected: AssertExpectedSchema.optional(),
    match: z.enum(["exact", "contains", "glob"]).optional(),
    frame: z.object({ selector: z.string().optional(), name: z.string().optional(), urlPattern: z.string().optional() }).optional(),
  }),
} as const;

export type ToolName = keyof typeof ToolSchemas;
