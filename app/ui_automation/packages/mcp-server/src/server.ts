import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  INSTRUCTIONS,
  SKILL_RESOURCE_MARKDOWN,
  SKILL_RESOURCE_URI,
} from "@ui-auto-agent/agent-skill";
import { ToolSchemas, type ToolName } from "./tools.js";
import {
  handleAssert,
  handleClick,
  handleCloseSession,
  handleCreateSession,
  handleGetCapabilities,
  handleHover,
  handleListSessions,
  handleListPages,
  handleSwitchPage,
  handleToggle,
  handleGetTrace,
  handleStartRecording,
  handleStopRecording,
  handleListScripts,
  handleGetScript,
  handleSaveScript,
  handleScrollUntilVisible,
  handleReplayScript,
  handleNavigate,
  handleNavigationHistory,
  handlePressKey,
  handleKeySequence,
  handleUpload,
  handleDownload,
  handleDrag,
  handleReadAttr,
  handleReadText,
  handleScreenshot,
  handleScroll,
  handleSelect,
  handleSnapshot,
  handleType,
  handleWait,
  handleListHarnessCases,
  handleGetFeatureMenu,
  handleGetHarnessCase,
  handleValidateHarnessCase,
  handleCreateHarnessCase,
  handleStartHarnessFlow,
  handleFinishHarnessRequest,
  handleDryRunHarnessFlow,
  handleGetHarnessFlowReport,
  handleGetVisualRequest,
  handleSubmitVisualCandidate,
  handleResumeFlow,
  handleStartBatch,
  handleGetBatchReport,
  isScreenshotResponse,
  isVisualRequestResponse,
  type HandlerContext,
  type HandlerResult,
  type VisualRequestResponse,
} from "./handlers.js";

/** 工具描述 — 设计文档 §5.3 */
const DESCRIPTIONS: Record<ToolName, string> = {
  get_feature_menu: "After environment preflight, show concise user-selectable Harness features and limitations",
  list_cases: "List Harness cases, examples and templates",
  get_case: "Read a Harness case definition",
  validate_case: "Validate a Harness case definition",
  create_case: "Create a case from a local template",
  start_flow: "Run a Harness case and return its flow report",
  finish_request: "Finish a request-level Harness archive and write its aggregate summary",
  dry_run_flow: "Validate a Harness case without executing it",
  get_flow_report: "Read a persisted Harness flow report",
  get_visual_request: "Read a paused visual fallback request and screenshot metadata",
  submit_visual_candidate: "Submit a validated visual candidate for a paused flow",
  resume_flow: "Resume a paused flow after visual confirmation",
  start_batch: "Run a Harness case for selected CSV rows",
  get_batch_report: "Read a persisted batch report",
  get_capabilities: "Get backend capabilities + supportedLocatorKinds + limits",
  create_session: "Create a new browser session, returns session_id",
  close_session: "Close a session and release its browser resources",
  list_sessions: "List active sessions (summary)",
  list_pages: "List pages/tabs in a session",
  switch_page: "Switch the active page/tab",
  get_trace: "Query recorded trace steps for a session",
  start_recording: "Start capturing manual Web UI events in a visible session page",
  stop_recording: "Stop manual recording and compile it into a canonical AOTA script",
  list_scripts: "List canonical AOTA script metadata in this server process",
  get_script: "Read a canonical AOTA script by script id",
  save_script: "Save an AI-optimized AOTA script as a new version",
  replay_script: "Replay a canonical AOTA script in a fresh isolated browser session",
  snapshot: "Get structured page tree with refs + snapshotId",
  screenshot: "Capture page screenshot (returned as image)",
  read_attr: "Read element attributes (including rect)",
  read_text: "Read visible text from an element",
  navigate: "Navigate to a URL (http/https only, redirect chain validated)",
  navigation_history: "Navigate back, forward, or reload without stale page refs",
  click: "Click an element",
  type: "Type text into an element",
  select: "Select option(s) in a dropdown",
  scroll: "Scroll an element or by coordinate offset",
  hover: "Hover over an element",
  toggle: "Toggle an element's checked state (checkbox/switch)",
  scroll_until_visible: "Scroll a container until a target locator becomes visible",
  press_key: "Press a keyboard key (alias: press)",
  key_sequence: "Press a sequence of keyboard keys",
  upload: "Upload files through a file input",
  download: "Click and persist a download artifact",
  drag: "Drag a structured source target pair",
  wait: "Wait for a condition (locator-visible/text/url/page-count)",
  assert: "Assert page/element state",
};

/** 每个工具的 handler（args 为 zod 解析结果，各工具不同） */
const HANDLERS = {
  get_feature_menu: handleGetFeatureMenu,
  list_cases: handleListHarnessCases,
  get_case: handleGetHarnessCase,
  validate_case: handleValidateHarnessCase,
  create_case: handleCreateHarnessCase,
  start_flow: handleStartHarnessFlow,
  finish_request: handleFinishHarnessRequest,
  dry_run_flow: handleDryRunHarnessFlow,
  get_flow_report: handleGetHarnessFlowReport,
  get_visual_request: handleGetVisualRequest,
  submit_visual_candidate: handleSubmitVisualCandidate,
  resume_flow: handleResumeFlow,
  start_batch: handleStartBatch,
  get_batch_report: handleGetBatchReport,
  get_capabilities: handleGetCapabilities,
  create_session: handleCreateSession,
  close_session: handleCloseSession,
  list_sessions: handleListSessions,
  list_pages: handleListPages,
  switch_page: handleSwitchPage,
  get_trace: handleGetTrace,
  start_recording: handleStartRecording,
  stop_recording: handleStopRecording,
  list_scripts: handleListScripts,
  get_script: handleGetScript,
  save_script: handleSaveScript,
  replay_script: handleReplayScript,
  snapshot: handleSnapshot,
  screenshot: handleScreenshot,
  read_attr: handleReadAttr,
  read_text: handleReadText,
  navigate: handleNavigate,
  navigation_history: handleNavigationHistory,
  click: handleClick,
  type: handleType,
  select: handleSelect,
  scroll: handleScroll,
  hover: handleHover,
  toggle: handleToggle,
  scroll_until_visible: handleScrollUntilVisible,
  press_key: handlePressKey,
  key_sequence: handleKeySequence,
  upload: handleUpload,
  download: handleDownload,
  drag: handleDrag,
  wait: handleWait,
  assert: handleAssert,
} as const;

/** 直接按工具名调用 handler（供 benchmarks / e2e in-process 复用） */
export function callTool(
  ctx: HandlerContext,
  name: "get_visual_request",
  args: unknown,
): Promise<HandlerResult>;
export function callTool(
  ctx: HandlerContext,
  name: Exclude<ToolName, "get_visual_request">,
  args: unknown,
): Promise<Exclude<HandlerResult, VisualRequestResponse>>;
export async function callTool(
  ctx: HandlerContext,
  name: ToolName,
  args: unknown,
): Promise<HandlerResult> {
  const handler = HANDLERS[name];
  return (await handler(ctx, args as never)) as unknown as HandlerResult;
}

/** 组装 McpServer，注册 M1 工具集 + L1 instructions + L2 resource */
export function buildServer(ctx: HandlerContext): McpServer {
  const server = new McpServer(
    { name: "ui-auto-agent", version: "0.1.0" },
    { instructions: INSTRUCTIONS },
  );

  for (const name of Object.keys(ToolSchemas) as ToolName[]) {
    const schema = ToolSchemas[name];
    const handler = HANDLERS[name];
    server.registerTool(
      name,
      { description: DESCRIPTIONS[name], inputSchema: schema },
      async (args: unknown) => {
        const result = (await handler(
          ctx,
          args as never,
        )) as unknown as HandlerResult;
        if (isScreenshotResponse(result)) {
          return {
            content: [
              {
                type: "image" as const,
                data: result.image.toString("base64"),
                mimeType: result.mimeType,
              },
              {
                type: "text" as const,
                text: JSON.stringify({
                  ok: true,
                  metadata: result.metadata,
                  traceStepRef: result.traceStepRef,
                }),
              },
            ],
          };
        }
        if (isVisualRequestResponse(result)) {
          return {
            content: [
              { type: "image" as const, data: result.image.toString("base64"), mimeType: result.mimeType },
              { type: "text" as const, text: JSON.stringify(result.data) },
            ],
          };
        }
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
        };
      },
    );
  }

  // L2：完整 skill Markdown，通过 MCP resources 读取（设计文档 §10）
  server.registerResource(
    "ui-auto-agent-guide",
    SKILL_RESOURCE_URI,
    { title: "ui-auto-agent Skill Guide" },
    async () => ({
      contents: [
        {
          uri: SKILL_RESOURCE_URI,
          mimeType: "text/markdown",
          text: SKILL_RESOURCE_MARKDOWN,
        },
      ],
    }),
  );

  server.registerResource(
    "automation-script",
    new ResourceTemplate("script://{scriptId}", {
      list: async () => ({
        resources: [...(await loadScripts(ctx)).values()].map((script) => ({
          uri: `script://${script.id}`,
          name: script.name,
          mimeType: "application/json",
        })),
      }),
    }),
    { title: "Automation script", description: "Canonical M2 AOTA script", mimeType: "application/json" },
    async (uri, variables) => {
      const rawScriptId = variables.scriptId;
      const scriptId = Array.isArray(rawScriptId) ? rawScriptId[0] : rawScriptId;
      const script = (await loadScripts(ctx)).get(scriptId);
      if (script === undefined) {
        return { contents: [{ uri: uri.toString(), mimeType: "application/json", text: JSON.stringify({ error: "script not found" }) }] };
      }
      return { contents: [{ uri: uri.toString(), mimeType: "application/json", text: JSON.stringify(script, null, 2) }] };
    },
  );

  // 动态 trace 资源：工具返回的 trace://{sessionId} 可由 MCP 客户端按需读取。
  server.registerResource(
    "session-trace",
    new ResourceTemplate("trace://{sessionId}", {
      list: async () => ({
        resources: ctx.sessionStore.list().map((session) => ({
          uri: `trace://${session.id}`,
          name: `trace-${session.id}`,
          mimeType: "application/json",
        })),
      }),
    }),
    { title: "Session trace", description: "Recorded tool steps for a browser session", mimeType: "application/json" },
    async (uri, variables) => {
      const rawSessionId = variables.sessionId;
      const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;
      return {
        contents: [{
          uri: uri.toString(),
          mimeType: "application/json",
          text: ctx.traceStore.exportJson(sessionId),
        }],
      };
    },
  );

  return server;
}

async function loadScripts(ctx: HandlerContext) {
  if (ctx.scriptStore === undefined) return ctx.scripts;
  const loaded = await ctx.scriptStore.load();
  for (const [id, script] of loaded) ctx.scripts.set(id, script);
  return ctx.scripts;
}
