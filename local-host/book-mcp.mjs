#!/usr/bin/env node
// A tiny stdio MCP server that gives a member's room Claude only their own paper book (bookTools): status, quotes,
// buy/sell inside their book rules, and money-move requests that still need both people to type "approve T-xxxxxx".
// Usage: node book-mcp.mjs <book>   (book is validated by bookTools; "owner" is refused)
import { createInterface } from "node:readline";
import { bookTools } from "./local-ai-tools.mjs";

export function createBookMcp(book, { tools = bookTools(book) } = {}) {
  const list = tools.defs.map(({ function: f }) => ({ name: f.name, description: f.description, inputSchema: f.parameters }));
  return async function handle(msg) {
    const { id, method, params } = msg ?? {};
    if (id === undefined || id === null) return null; // notifications
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return ok({ protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "book", version: "1" } });
    if (method === "tools/list") return ok({ tools: list });
    if (method === "tools/call") {
      const name = String(params?.name ?? "");
      if (!tools.names.includes(name)) return ok({ content: [{ type: "text", text: `Unknown tool ${name}.` }], isError: true });
      const text = await tools.call(name, params?.arguments ?? {});
      return ok({ content: [{ type: "text", text }], isError: /^Tool error:/.test(text) });
    }
    if (method === "ping") return ok({});
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${method}` } };
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const handle = createBookMcp(process.argv[2]);
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    const out = await handle(msg).catch((e) => ({ jsonrpc: "2.0", id: msg?.id, error: { code: -32603, message: String(e.message).slice(0, 300) } }));
    if (out) process.stdout.write(JSON.stringify(out) + "\n");
  });
}
