import { pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildServer } from "./server.js";
import { createContext } from "./context.js";
import { resolveWorkspaceRoot } from "@ui-auto-agent/harness";

// 库 API（供 benchmarks / e2e 复用）
export { buildServer, callTool } from "./server.js";
export { createContext } from "./context.js";
export { ToolSchemas, LocatorSchema } from "./tools.js";
export type { ToolName } from "./tools.js";
export type {
  HandlerContext,
  HandlerResult,
  ToolResponse,
  ToolError,
  ScreenshotResponse,
  VisualRequestResponse,
  ManageableDriver,
} from "./handlers.js";
export { isScreenshotResponse, isVisualRequestResponse } from "./handlers.js";

type StdioContext = { sessionStore?: { dispose?: () => void } };
type StdioDriver = { dispose(): Promise<void> };
type StdioServer = { connect(transport: StdioTransport): Promise<void>; close?: () => Promise<void> };
type StdioTransport = { close?: () => Promise<void> };
type StdioProcess = {
  once(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  exit(code?: number): void;
};

export async function runStdioServer<TContext extends StdioContext>(options: {
  createContext: () => { ctx: TContext; driver: StdioDriver };
  buildServer: (ctx: TContext) => StdioServer;
  transport: StdioTransport;
  processLike?: StdioProcess;
}): Promise<{ shutdown: (exitCode?: number) => Promise<void> }> {
  const processLike = options.processLike ?? process;
  const { ctx, driver } = options.createContext();
  const server = options.buildServer(ctx);
  let shutdownPromise: Promise<void> | undefined;

  const shutdown = (exitCode: number, exit: boolean): Promise<void> => {
    if (shutdownPromise !== undefined) return shutdownPromise;
    shutdownPromise = (async () => {
      try {
        await driver.dispose();
      } catch (error) {
        console.error("ui-auto-agent mcp-server driver cleanup failed:", error);
      }
      try {
        ctx.sessionStore?.dispose?.();
      } catch (error) {
        console.error("ui-auto-agent mcp-server session cleanup failed:", error);
      }
      try {
        await server.close?.();
      } catch (error) {
        console.error("ui-auto-agent mcp-server close failed:", error);
      }
      if (server.close === undefined) {
        try {
          await options.transport.close?.();
        } catch (error) {
          console.error("ui-auto-agent mcp-server transport close failed:", error);
        }
      }
      if (exit) processLike.exit(exitCode);
    })();
    return shutdownPromise;
  };

  const onSignal = (): void => {
    void shutdown(0, true);
  };
  processLike.once("SIGINT", onSignal);
  processLike.once("SIGTERM", onSignal);

  try {
    await server.connect(options.transport);
  } catch (error) {
    await shutdown(1, false);
    throw error;
  }

  return { shutdown: (exitCode = 0) => shutdown(exitCode, true) };
}

async function main(): Promise<void> {
  const rootResult = resolveWorkspaceRoot();
  if (!rootResult.ok) throw new Error(rootResult.error.message);
  await runStdioServer({
    createContext: () => createContext({ workspaceRoot: rootResult.workspaceRoot }),
    buildServer,
    transport: new StdioServerTransport(),
  });
}

// 仅当作为 stdio 入口直接执行时才启动（被 import 时不触发）
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("ui-auto-agent mcp-server fatal:", err);
    process.exit(1);
  });
}
