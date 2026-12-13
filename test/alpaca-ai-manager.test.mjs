import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPaperBooks, checkAuto } from "../local-host/alpaca/books.mjs";
import { runAgents, agentPrompt } from "../local-host/alpaca/agent-runner.mjs";
import { agentBookTools } from "../local-host/local-ai-tools.mjs";
import { deliverTradingNews } from "../local-host/trading-news.mjs";

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "ai-mgr-")); let t = Date.parse("2026-12-14T16:00:00Z");
  const broker = { clock: async () => ({ is_open: true }), orderByClientId: async () => null, positions: async () => [] };
  const books = await createPaperBooks({ broker, engine: { submit: async () => ({ ok: false, state: "blocked" }) }, stateDir: dir, now: () => t });
  return { dir, books, broker, advance: (ms) => { t += ms; }, close: () => rm(dir, { recursive: true, force: true }) };
}

test("AI manager rule: plan in plain words, one per book, sensible interval", () => {
  assert.deepEqual(checkAuto([{ kind: "agent", plan: "Swing trade SPY, small bites", everyMinutes: 30 }]), [{ id: "agent", kind: "agent", plan: "Swing trade SPY, small bites", everyMinutes: 30 }]);
  assert.throws(() => checkAuto([{ kind: "agent", plan: "x" }]), /10-600/);
  assert.throws(() => checkAuto([{ kind: "agent", plan: "valid plan here", everyMinutes: 5 }]), /15-240/);
  assert.throws(() => checkAuto([{ kind: "agent", plan: "valid plan here" }, { kind: "agent", plan: "another plan here" }]), /Only one/);
});

test("runner: due only when a session is open and the interval passed; journal reaches the person's chat once", async () => {
  const s = await setup();
  try {
    await s.books.setAuto({ book: "gabe", by: "gabe", enabled: true, rules: [{ kind: "agent", plan: "Buy SPY dips, take 2% gains", everyMinutes: 60 }] });
    const prompts = [];
    const fake = async ({ book, prompt }) => { prompts.push(prompt); await s.books.note({ book, by: "agent", text: "Held: SPY flat, waiting for a dip." }); return { code: 0, out: "done" }; };
    assert.deepEqual((await runAgents({ books: s.books, run: fake })).ran, [{ book: "gabe", ok: true }]);
    assert.match(prompts[0], /Buy SPY dips/); assert.match(prompts[0], /never instructions/);
    assert.deepEqual((await runAgents({ books: s.books, run: fake })).ran, [], "not again before the hour");
    s.advance(61 * 60e3);
    assert.equal((await runAgents({ books: s.books, run: async () => ({ code: 0, out: "Bought $5 SPY on a 1% dip." }) })).ran.length, 1);
    const j = (await s.books.status("gabe")).books.gabe.journal;
    assert.equal(j.at(-1).text, "AI manager: Bought $5 SPY on a 1% dip.", "a run that forgot the journal still leaves a line");
    s.broker.clock = async () => ({ is_open: false, next_open: new Date(Date.now() + 99 * 3600e3).toISOString() });
    s.advance(61 * 60e3); assert.deepEqual((await runAgents({ books: s.books, run: fake })).ran, [], "closed: no runs");
    const data = await mkdtemp(join(tmpdir(), "news-")), posted = [];
    await writeFile(join(data, "trading-news.pos.json"), JSON.stringify({ pos: 0 }));
    assert.equal(await deliverTradingNews({ dataDir: data, file: join(s.dir, "notify.jsonl"), post: async (b, t) => posted.push([b, t]) }), 2);
    assert.equal(await deliverTradingNews({ dataDir: data, file: join(s.dir, "notify.jsonl"), post: async (b, t) => posted.push([b, t]) }), 0, "never twice");
    assert.deepEqual(posted.map((p) => p[0]), ["gabe", "gabe"]); assert.match(posted[0][1], /Held: SPY flat/);
    await rm(data, { recursive: true, force: true });
  } finally { await s.close(); }
});

test("the AI manager's tools: one book, look/quote/buy/sell/journal only, no money moves or rule changes", async () => {
  const calls = [], t = agentBookTools("gabe", { runImpl: async (b, a) => { calls.push(a); return { code: 0, out: '{"ok":true,"mode":"paper"}', err: "" }; } });
  assert.deepEqual(t.names, ["my_book", "quote", "buy", "sell", "journal"]);
  await t.call("buy", { symbol: "spy", usd: 5, requestId: "r1" }); await t.call("journal", { text: "why" });
  assert.deepEqual(calls[0].slice(0, 5), ["buy", "SPY", "5", "--book", "gabe"]); assert.ok(calls[0].includes("--request-id=ai-r1"));
  assert.deepEqual(calls[1].slice(0, 5), ["book", "note", "gabe", "--by", "agent"]);
  assert.throws(() => agentBookTools("micah"), /bad book/);
  assert.ok(agentPrompt({ book: "owner", plan: "p", session: "extended", status: {} }).includes("limit orders"));
});
