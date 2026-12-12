import test from "node:test";
import assert from "node:assert/strict";
import { createBookMcp } from "../local-host/book-mcp.mjs";
import { bookTools, bookCommand } from "../local-host/local-ai-tools.mjs";

test("book MCP lists only the member's book tools and runs them against their own book", async () => {
  const calls = [];
  const tools = bookTools("gabe", { runImpl: async (bin, args) => { calls.push(args); return { code: 0, out: JSON.stringify({ cash: 100 }), err: "" }; } });
  const h = createBookMcp("gabe", { tools });
  assert.equal((await h({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).result.serverInfo.name, "book");
  assert.equal(await h({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const names = (await h({ jsonrpc: "2.0", id: 2, method: "tools/list" })).result.tools.map((t) => t.name);
  assert.deepEqual(names.slice(0, 5), ["my_book", "stock_quote", "buy", "sell", "request_money_move"]); assert.ok(names.includes("alpaca_my_book") && !names.some((n) => n.includes("approve")));
  const r = await h({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "my_book", arguments: {} } });
  assert.match(r.result.content[0].text, /100/); assert.deepEqual(calls[0], ["book", "status", "gabe"]);
  assert.equal((await h({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "approve", arguments: {} } })).result.isError, true);
  assert.throws(() => createBookMcp("owner"), /bad book/);
});

test("typed approve on a finished transfer says so instead of repeating Done; 'show me my books' is understood", async () => {
  const done = (doneAt) => async () => ({ code: 0, out: JSON.stringify({ id: "T-b0e744", status: "done", amount: 100, book: "owner", approvals: { owner: 1, gabe: 1 }, doneAt }), err: "" });
  assert.match(await bookCommand("approve T-b0e744", "gabe", { runImpl: done(Date.now()) }), /^Done: T-b0e744 approved by both/);
  assert.match(await bookCommand("approve T-b0e744", "gabe", { runImpl: done(Date.now() - 60_000) }), /already finished earlier; nothing changed/);
  const seen = [];
  await bookCommand("Show me my books", "gabe", { runImpl: async (b, a) => { seen.push(a); return { code: 0, out: "{}", err: "" }; } });
  assert.deepEqual(seen[0], ["book", "status", "gabe"]);
  assert.equal(await bookCommand("I booked a table", "gabe", { runImpl: async () => { throw new Error("no"); } }), null);
});
