import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalAiTools } from "../local-host/local-ai-tools.mjs";
import { createMemberSpace } from "../local-host/member-space.mjs";

test("tools read code inside the repo only and never secrets", async () => {
  const t = createLocalAiTools({ dataDir: mkdtempSync(join(tmpdir(), "lat-")) });
  assert.match(await t.call("read_code", { path: "package.json", count: 5 }), /package.json lines 1-5/);
  assert.match(await t.call("read_code", { path: "../../../../.bashrc" }), /isn't readable/);
  assert.match(await t.call("read_code", { path: ".env" }), /isn't readable/);
  assert.match(await t.call("read_code", { path: "/etc/passwd" }), /isn't readable|Tool error/);
  assert.match(await t.call("nope", {}), /Unknown tool/);
});

test("queue_for_overnight hands tasks to the queue, capped per day and deduped", async () => {
  const calls = [], dataDir = mkdtempSync(join(tmpdir(), "lat-"));
  const t = createLocalAiTools({ dataDir, maxQueuedPerDay: 2, runImpl: async (cmd, args) => { calls.push([cmd, ...args]); return { code: 0, out: `queued #${calls.length}`, err: "" }; } });
  assert.match(await t.call("queue_for_overnight", { task: "Make the sleep tile show naps too" }), /queued #1/);
  assert.match(await t.call("queue_for_overnight", { task: "Make the sleep tile show naps too" }), /Already queued/);
  assert.match(await t.call("queue_for_overnight", { task: "Add a dark mode toggle to settings" }), /queued #2/);
  assert.match(await t.call("queue_for_overnight", { task: "One more change please today" }), /Already queued 2 tasks/);
  assert.match(await t.call("queue_for_overnight", { task: "short" }), /Describe the change/);
  assert.equal(calls.length, 2);
  assert.match(calls[0].at(-1), /^From the owner via Local AI: /);
});

// Fake Ollama: first round asks for a tool, second round answers with text.
function fakeToolModel() {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    if (req.method === "GET") { res.writeHead(404); return res.end(); }
    const body = JSON.parse(b); seen.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    const hadTool = body.messages.some((m) => m.role === "tool");
    if (body.tools && !hadTool) return res.end(JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "recent_changes", arguments: { count: 2 } } }] }, done: true }));
    if (body.stream) { res.end(JSON.stringify({ message: { content: "plain" }, done: true }) + "\n"); return; }
    res.end(JSON.stringify({ message: { role: "assistant", content: "Two recent changes found." }, done: true, eval_count: 10, eval_duration: 1e9 }));
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() })));
}

test("the owner's Local chat runs tools on the laptop; members never get tools", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "lat-")), ai = await fakeToolModel();
  writeFileSync(join(dataDir, "members.json"), JSON.stringify({ _owner: { ollama: ai.url, model: "m" }, "f@example.com": { name: "F", ollama: ai.url, model: "m" } }));
  const ran = [];
  const localTools = { defs: [{ type: "function", function: { name: "recent_changes" } }], call: async (name, args) => { ran.push([name, args]); return "abc123 fix\ndef456 add"; } };
  const space = createMemberSpace({ dataDir, ownerLogin: "o@example.com", localTools });
  const srv = http.createServer(async (req, res) => { const m = await space.memberOf(req); if (m) { if (await space.handle(req, res, m)) return; } else if (await space.ownerHandle(req, res)) return; res.end("x"); });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await fetch(base + "/local/ollama", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ prompt: "what changed?" }) });
    const ev = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(ran, [["recent_changes", { count: 2 }]]);
    assert.ok(ev.some((e) => e.type === "assistant" && e.message.content[0].name === "recent_changes"));
    assert.equal(ev.at(-1).result, "Two recent changes found.");
    const sid = ev.find((e) => e.type === "system").session_id;
    const h = await (await fetch(base + `/local/ollama/history?id=${sid}`)).json();
    assert.deepEqual(h.messages.map((m) => m.role), ["user", "tool", "assistant"]);
    // A member's chat goes to the same model without any tools.
    const before = ai.seen.length;
    await (await fetch(base + "/local/claude", { method: "POST", headers: { origin: "http://h", "x-forwarded-host": "h", "x-forwarded-for": "100.1.1.1", "tailscale-user-login": "f@example.com", "content-type": "application/json" }, body: JSON.stringify({ prompt: "hi" }) })).text();
    assert.equal(ai.seen.length, before + 1);
    assert.equal(ai.seen.at(-1).tools, undefined);
    assert.equal(ran.length, 1);
  } finally { srv.close(); ai.close(); }
});

test("trading tools validate symbols, call only the guarded CLIs, and never sell on Alpaca", async () => {
  const calls = [];
  const t = createLocalAiTools({ dataDir: mkdtempSync(join(tmpdir(), "lat-")), runImpl: async (cmd, args) => { calls.push([cmd.split("/").pop(), ...args]); return { code: 0, out: JSON.stringify({ ok: true }), err: "" }; } });
  await t.call("webull_paper_buy", { symbol: "vti", usd: 100 });
  await t.call("webull_paper_sell", { symbol: "VTI", quantity: "all" });
  await t.call("alpaca_buy", { symbol: "VOO", usd: 20 });
  assert.match(await t.call("webull_paper_buy", { symbol: "VTI; rm -rf /", usd: 1 }), /isn't a stock symbol/);
  assert.deepEqual(calls, [["webull", "buy", "VTI", "100", "--book", "owner"], ["webull", "sell", "VTI", "all", "--book", "owner"], ["alpaca", "buy", "VOO", "20"]]);
  assert.ok(!t.names.some((n) => /alpaca_sell/.test(n)));
});
