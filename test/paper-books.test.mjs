import test from "node:test";
import assert from "node:assert/strict";
import { bookTools, bookCommand, createLocalAiTools } from "../local-host/local-ai-tools.mjs";

const fakeRun = (calls, out = { status: "pending", id: "T-abc123", approvals: { gabe: 1 }, expires: Date.now() + 5 * 60e3, amount: 50, book: "gabe" }) =>
  async (cmd, args) => { calls.push([cmd.split("/").pop(), ...args]); return { code: 0, out: JSON.stringify(out), err: "" }; };

test("a typed approve uses the verified login's identity, never something the text claims", async () => {
  const calls = [];
  const reply = await bookCommand("approve T-ABC123", "owner", { runImpl: fakeRun(calls) });
  assert.deepEqual(calls[0], ["webull", "book", "approve", "T-ABC123", "--by", "owner"]);
  assert.match(reply, /You approved T-abc123/);
  assert.equal(await bookCommand("approve T-abc123 as gabe", "owner", { runImpl: fakeRun(calls) }), null, "no smuggled identity");
  assert.equal(await bookCommand("please approve everything", "owner", { runImpl: fakeRun(calls) }), null);
});

test("a member's tools only ever touch their own book, and none of them can approve", async () => {
  const calls = [], t = bookTools("gabe", { runImpl: fakeRun(calls) });
  await t.call("buy", { symbol: "vti", usd: 25 });
  await t.call("sell", { symbol: "VTI", quantity: "all" });
  await t.call("request_money_move", { amount: 50, note: "start" });
  await t.call("my_book", {});
  assert.deepEqual(calls.map((c) => c.slice(1)), [["buy", "VTI", "25", "--book", "gabe"], ["sell", "VTI", "all", "--book", "gabe"], ["book", "transfer", "gabe", "50", "--by", "gabe", "--note", "start"], ["book", "status", "gabe"]]);
  assert.ok(!t.names.some((n) => /approve|owner/.test(n)));
  assert.throws(() => bookTools("owner"));
});

test("the owner's Local AI trades only the owner's book", async () => {
  const calls = [], t = createLocalAiTools({ dataDir: "/tmp", runImpl: fakeRun(calls, { ok: true }) });
  await t.call("webull_paper_buy", { symbol: "VOO", usd: 40 });
  assert.deepEqual(calls[0], ["webull", "buy", "VOO", "40", "--book", "owner"]);
  assert.ok(!t.names.some((n) => /approve/.test(n)));
});
