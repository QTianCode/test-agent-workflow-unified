import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { runStdioServer } from "../src/index.js";

type TestProcessLike = EventEmitter & {
  exit: (code?: number) => void;
};

describe("stdio graceful shutdown", () => {
  it("disposes driver and session timer before closing server and transport once", async () => {
    const events: string[] = [];
    const processLike = Object.assign(new EventEmitter(), {
      exit: vi.fn((code?: number) => { events.push(`exit:${code ?? 0}`); }),
    }) as TestProcessLike;
    const driver = {
      dispose: vi.fn(async () => { events.push("driver.dispose"); }),
    };
    const transport = {
      close: vi.fn(async () => { events.push("transport.close"); }),
    };
    const ctx = {
      sessionStore: { dispose: vi.fn(() => { events.push("sessionStore.dispose"); }) },
    };
    const server = {
      connect: vi.fn(async () => { events.push("server.connect"); }),
      close: vi.fn(async () => {
        events.push("server.close");
        await transport.close();
      }),
    };

    await runStdioServer({
      createContext: () => ({ ctx, driver }),
      buildServer: () => server,
      transport,
      processLike,
    });

    processLike.emit("SIGTERM");
    await vi.waitFor(() => expect(events).toEqual([
      "server.connect",
      "driver.dispose",
      "sessionStore.dispose",
      "server.close",
      "transport.close",
      "exit:0",
    ]));

    processLike.emit("SIGINT");
    await Promise.resolve();
    expect(driver.dispose).toHaveBeenCalledOnce();
    expect(ctx.sessionStore.dispose).toHaveBeenCalledOnce();
    expect(server.close).toHaveBeenCalledOnce();
    expect(transport.close).toHaveBeenCalledOnce();
    expect(processLike.exit).toHaveBeenCalledOnce();
  });

  it("falls back to transport close when the server has no close method", async () => {
    const events: string[] = [];
    const processLike = Object.assign(new EventEmitter(), {
      exit: vi.fn((code?: number) => { events.push(`exit:${code ?? 0}`); }),
    }) as TestProcessLike;
    const driver = { dispose: vi.fn(async () => { events.push("driver.dispose"); }) };
    const ctx = { sessionStore: { dispose: vi.fn(() => { events.push("sessionStore.dispose"); }) } };
    const server = { connect: vi.fn(async () => { events.push("server.connect"); }) };
    const transport = { close: vi.fn(async () => { events.push("transport.close"); }) };

    await runStdioServer({
      createContext: () => ({ ctx, driver }),
      buildServer: () => server,
      transport,
      processLike,
    });

    processLike.emit("SIGINT");
    await vi.waitFor(() => expect(events).toEqual([
      "server.connect",
      "driver.dispose",
      "sessionStore.dispose",
      "transport.close",
      "exit:0",
    ]));
    expect(transport.close).toHaveBeenCalledOnce();
  });
});
