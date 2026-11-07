import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export interface SpawnMcpClientOptions {
  command: string;
  args?: string[];
  timeoutMs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface McpTextContent {
  type: "text";
  text: string;
}

export interface McpImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export type McpContent = McpTextContent | McpImageContent;

export interface McpInitializeResult {
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  serverInfo?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpToolResult {
  content: McpContent[];
  [key: string]: unknown;
}

export interface McpClient {
  initialize(): Promise<McpInitializeResult>;
  callTool(name: string, args?: Record<string, unknown>): Promise<McpToolResult>;
  listTools(): Promise<{ tools: Array<Record<string, unknown>> }>;
  readResource(uri: string): Promise<{ contents: Array<Record<string, unknown>> }>;
  close(): Promise<void>;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface PendingRequest {
  method: string;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function sanitizeError(value: unknown): string {
  let text = value instanceof Error ? value.message : String(value);
  text = text
    .replace(/authorization\s*:\s*[^\r\n]*/gi, "[redacted-header]")
    .replace(/(?:bearer\s+)[^\s,;]+/gi, "[redacted-token]")
    .replace(/(?:token|api[_ -]?key|cookie|password|secret)[^\s,;:=]*\s*[:=]\s*[^\s,;]+/gi, "[redacted]");
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

function normalizeContent(value: unknown): McpContent[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): McpContent[] => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      return [{ type: "text", text: record.text }];
    }
    if (
      record.type === "image" &&
      typeof record.data === "string" &&
      typeof record.mimeType === "string"
    ) {
      return [{ type: "image", data: record.data, mimeType: record.mimeType }];
    }
    return [];
  });
}

export function spawnMcpClient(options: SpawnMcpClientOptions): McpClient {
  const child: ChildProcessWithoutNullStreams = spawn(options.command, options.args ?? [], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<number, PendingRequest>();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let nextId = 1;
  let closed = false;
  let childError: Error | undefined;
  let stderr = "";

  const failPending = (error: unknown): void => {
    const safeError = error instanceof Error ? error : new Error(sanitizeError(error));
    for (const [id, request] of pending) {
      if (request.timer !== undefined) clearTimeout(request.timer);
      pending.delete(id);
      request.reject(safeError);
    }
  };

  child.stderr.on("data", (chunk: Buffer | string) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-2000);
  });
  child.on("error", (error) => {
    childError = new Error(`MCP stdio process error: ${sanitizeError(error)}`);
    failPending(childError);
  });
  child.on("close", (code, signal) => {
    if (childError === undefined && !closed) {
      const detail = stderr.trim() === "" ? "" : ` (stderr: ${sanitizeError(stderr.trim())})`;
      childError = new Error(`MCP stdio process exited (${code ?? "signal"}${signal ? `/${signal}` : ""})${detail}`);
    }
    if (!closed && childError !== undefined) failPending(childError);
  });

  const lineReader = createInterface({ input: child.stdout });
  lineReader.on("line", (line) => {
    let message: JsonRpcResponse;
    try {
      message = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return;
    }
    if (typeof message.id !== "number") return;
    const request = pending.get(message.id);
    if (request === undefined) return;
    pending.delete(message.id);
    if (request.timer !== undefined) clearTimeout(request.timer);
    if (message.error !== undefined) {
      const stderrDetail = stderr.trim() === "" ? "" : `; stderr: ${sanitizeError(stderr.trim())}`;
      request.reject(new Error(`MCP ${request.method} failed: ${sanitizeError(message.error.message ?? "unknown error")}${stderrDetail}`));
      return;
    }
    request.resolve(message.result);
  });

  const request = <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
    if (closed) return Promise.reject(new Error("MCP client is closed"));
    if (childError !== undefined) return Promise.reject(childError);
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            if (!pending.delete(id)) return;
            try {
              child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } })}\n`);
            } catch {
              // The process may already have exited.
            }
            reject(new Error(`MCP request ${method} timed out after ${timeoutMs}ms`));
            failPending(new Error("MCP stdio process terminated after timeout"));
            child.kill();
          }, timeoutMs)
        : undefined;
      const pendingRequest: PendingRequest = {
        method,
        resolve: (value) => resolve(value as T),
        reject,
        ...(timer === undefined ? {} : { timer }),
      };
      pending.set(id, pendingRequest);
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (error) {
        pending.delete(id);
        if (timer !== undefined) clearTimeout(timer);
        reject(new Error(`MCP request ${method} could not be sent: ${sanitizeError(error)}`));
      }
    });
  };

  const notify = (method: string, params?: Record<string, unknown>): void => {
    if (closed) return;
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    } catch {
      // The process may already have exited; the next request reports the cause.
    }
  };

  return {
    initialize: async () => {
      const result = await request<McpInitializeResult>("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "ui-auto-agent-mcp-client", version: "0.1.0" },
      });
      notify("notifications/initialized");
      return result;
    },
    callTool: async (name, args = {}) => {
      const result = await request<{ content?: unknown }>("tools/call", { name, arguments: args });
      return { ...(result as Record<string, unknown>), content: normalizeContent(result?.content) };
    },
    listTools: () => request<{ tools: Array<Record<string, unknown>> }>("tools/list"),
    readResource: (uri) => request<{ contents: Array<Record<string, unknown>> }>("resources/read", { uri }),
    close: async () => {
      if (closed) return;
      closed = true;
      lineReader.close();
      failPending(new Error("MCP client closed"));
      if (!child.killed) child.kill();
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        child.once("close", () => resolve());
        setTimeout(resolve, 1000);
      });
    },
  };
}
