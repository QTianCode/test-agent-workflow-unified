import { describe, expect, it } from "vitest";
import { spawnMcpClient, type McpContent } from "../src/index.js";

const SERVER_SCRIPT = String.raw`
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:req.id, result:{protocolVersion:'2025-06-18', capabilities:{}, serverInfo:{name:'fake',version:'1'}}})+'\n');
    return;
  }
  if (req.method === 'tools/call') {
    const name = req.params?.name;
    if (name === 'slow') return;
    if (name === 'fail') {
      process.stderr.write('Authorization: bearer secret-token\\n');
      process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:req.id, error:{code:-32000,message:'failed with cookie=private'}})+'\n');
      return;
    }
    if (name === 'exit') {
      process.stderr.write('Authorization: bearer exit-secret\\n');
      process.exit(7);
    }
    const content = name === 'media'
      ? [{type:'text',text:'hello'}, {type:'image',data:'aGVsbG8=',mimeType:'image/png'}]
      : [{type:'text',text:JSON.stringify({echo:req.params?.arguments ?? {}})}];
    setTimeout(() => process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:req.id, result:{content,isError:false}})+'\n'), name === 'media' ? 5 : 25);
  }
});
`;

describe("spawnMcpClient", () => {
  it("initializes, matches concurrent ids, and parses text/image content", async () => {
    const client = spawnMcpClient({ command: process.execPath, args: ["-e", SERVER_SCRIPT] });
    try {
      await expect(client.initialize()).resolves.toMatchObject({ protocolVersion: "2025-06-18" });
      const [one, two] = await Promise.all([
        client.callTool("echo", { value: 1 }),
        client.callTool("media", {}),
      ]);
      expect(one.content).toEqual([{ type: "text", text: JSON.stringify({ echo: { value: 1 } }) }]);
      expect(two.content).toEqual([
        { type: "text", text: "hello" },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
      ] satisfies McpContent[]);
    } finally {
      await client.close();
      await client.close();
    }
  });

  it("propagates sanitized stderr/exit/error details", async () => {
    const client = spawnMcpClient({ command: process.execPath, args: ["-e", SERVER_SCRIPT] });
    try {
      await client.initialize();
      await expect(client.callTool("fail", {})).rejects.toSatisfy((error: unknown) => {
        const text = String(error);
        return text.includes("failed") && text.includes("redacted-header") && !text.includes("secret-token") && !text.includes("private") && !text.includes("Authorization");
      });
    } finally {
      await client.close();
    }
  });

  it("times out, kills the child, rejects pending work, and closes idempotently", async () => {
    const client = spawnMcpClient({ command: process.execPath, args: ["-e", SERVER_SCRIPT], timeoutMs: 250 });
    await client.initialize();
    await expect(client.callTool("slow", {})).rejects.toThrow(/timed out|timeout/i);
    await expect(client.close()).resolves.toBeUndefined();
    await expect(client.close()).resolves.toBeUndefined();
  });

  it("surfaces child process errors and exits", async () => {
    const client = spawnMcpClient({ command: "definitely-not-a-real-command" });
    await expect(client.initialize()).rejects.toThrow();
    await client.close();
  });

  it("sanitizes stderr when the child exits during a request", async () => {
    const client = spawnMcpClient({ command: process.execPath, args: ["-e", SERVER_SCRIPT] });
    await client.initialize();
    await expect(client.callTool("exit", {})).rejects.toSatisfy((error: unknown) => {
      const text = String(error);
      return text.includes("exited") && text.includes("redacted-header") && !/authorization|bearer|exit-secret/i.test(text);
    });
    await client.close();
  });

  it("rejects requests immediately after the child has exited", async () => {
    const client = spawnMcpClient({ command: process.execPath, args: ["-e", SERVER_SCRIPT], timeoutMs: 5_000 });
    await client.initialize();
    await expect(client.callTool("exit", {})).rejects.toThrow(/exited/i);
    const startedAt = Date.now();
    await expect(client.callTool("echo", {})).rejects.toThrow(/exited|terminated/i);
    expect(Date.now() - startedAt).toBeLessThan(250);
    await client.close();
  });
});
