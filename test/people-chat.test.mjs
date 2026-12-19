import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPeopleChat, approvalCode } from "../local-host/people-chat.mjs";

test("approval codes are found in natural sentences", () => {
  assert.equal(approvalCode("approve T-3f9a21"), "T-3f9a21");
  assert.equal(approvalCode("ok I approve t-3f9a21 go ahead"), "t-3f9a21");
  assert.equal(approvalCode("approved"), null);
  assert.equal(approvalCode("T-3f9a21 looks good"), null, "needs the word approve");
});

test("two people chat live; an approval runs as the person who wrote it; @ai answers with the conversation", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "pc-")), approvals = [], asked = [];
  const chat = createPeopleChat({ dataDir, names: { owner: "Boss", gabe: "Gabe" },
    bookCommand: async (text, who) => { approvals.push([text, who]); return "Done: approved by both."; },
    askAI: async (q) => { asked.push(q); return "Approval went through; $100 is in Gabe's book."; } });
  const srv = http.createServer(async (req, res) => { const who = req.headers["x-who"]; if (!(await chat.handle(req, res, who))) { res.writeHead(404); res.end(); } });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}`, h = (who) => ({ "x-who": who, origin: base, "content-type": "application/json" });
  try {
    const got = []; const sr = await fetch(base + "/local/people/stream", { headers: { "x-who": "owner" } }); const rd = sr.body.getReader();
    (async () => { const dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) break; got.push(dec.decode(value)); } })().catch(() => {});
    await fetch(base + "/local/people/send", { method: "POST", headers: h("gabe"), body: JSON.stringify({ text: "hey, I approve T-abc123" }) });
    await fetch(base + "/local/people/send", { method: "POST", headers: h("owner"), body: JSON.stringify({ text: "@ai did it go through?", visibility: "owner" }) }); // the owner's private lane
    await new Promise((ok) => setTimeout(ok, 150));
    assert.deepEqual(approvals, [["approve T-abc123", "gabe"]]);
    assert.match(asked[0].transcript, /Gabe: hey, I approve/);
    const hist = await (await fetch(base + "/local/people/history", { headers: h("gabe") })).json();
    assert.equal(hist.me, "gabe");
    assert.deepEqual(hist.messages.map((m) => m.from), ["gabe", "system"], "owner agent work is private");
    const ownerHist = await (await fetch(base + "/local/people/history", { headers: h("owner") })).json();
    assert.deepEqual(ownerHist.messages.map((m) => m.from), ["gabe", "system", "owner", "ai"]);
    assert.equal(ownerHist.messages.at(-1).visibility, "owner");
    assert.match(hist.messages[1].text, /Gabe approved T-ABC123\. Done/);
    assert.equal(hist.presence.owner.online, true);
    assert.ok(got.join("").includes('"type":"message"'), "live stream delivered messages");
    assert.equal((await fetch(base + "/local/people/send", { method: "POST", headers: { ...h("gabe"), origin: "http://evil" }, body: "{}" })).status, 403);
    assert.ok(readFileSync(join(dataDir, "people-chat", "room.jsonl"), "utf8").split("\n").filter(Boolean).length === 4);
    rd.cancel().catch(() => {});
  } finally { srv.closeAllConnections(); srv.close(); }
});

test("a member's typed kalshi command runs as that member and does not wake an agent", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "pc-kalshi-")), ran = [];
  const chat = createPeopleChat({ dataDir, names: { owner: "Boss", gabe: "Gabe" },
    bookCommand: async (text, who) => who === "owner" ? null : `ran ${text.trim()} for ${who}`,
    agents: { claude: async () => { ran.push("agent"); return "should not run"; } } });
  const srv = http.createServer(async (req, res) => { if (!(await chat.handle(req, res, req.headers["x-who"]))) { res.writeHead(404); res.end(); } });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}`, headers = (who) => ({ "x-who": who, origin: base, "content-type": "application/json" });
  try {
    await fetch(base + "/local/people/send", { method: "POST", headers: headers("gabe"), body: JSON.stringify({ text: "kalshi positions" }) });
    await new Promise((ok) => setTimeout(ok, 80));
    const hist = await (await fetch(base + "/local/people/history", { headers: headers("owner") })).json();
    assert.match(hist.messages.map((m) => m.text).join("\n"), /ran kalshi positions for gabe/);
    assert.deepEqual(ran, []);
    await fetch(base + "/local/people/send", { method: "POST", headers: headers("owner"), body: JSON.stringify({ text: "kalshi positions" }) });
    await new Promise((ok) => setTimeout(ok, 80));
    const after = await (await fetch(base + "/local/people/history", { headers: headers("owner") })).json();
    assert.equal(after.messages.filter((m) => m.from === "owner").at(-1).text, "kalshi positions");
    assert.equal(after.messages.some((m) => /for owner/.test(m.text)), false);
    assert.deepEqual(ran, []);
  } finally { srv.closeAllConnections(); srv.close(); rmSync(dataDir, { recursive: true, force: true }); }
});

const waitFor = async (check) => { for (let n = 0; n < 100; n++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); } throw new Error("Timed out waiting for room state"); };
async function fixture({ agent, agents, maxAgentPerHour } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "pc-private-"));
  const chat = createPeopleChat({ dataDir, names: { owner: "Boss", guest: "Ana", member: "Gabe" }, agents: agents ?? { claude: agent ?? (async () => "answer") }, maxAgentPerHour,
    askerFor: (who) => ({ role: who === "owner" ? "owner" : who === "member" ? "member" : "guest", name: who === "owner" ? "Boss" : "Ana", ...(who === "member" ? { book: "gabe" } : {}) }) });
  const srv = http.createServer(async (req, res) => { if (!(await chat.handle(req, res, req.headers["x-who"]))) { res.writeHead(404); res.end(); } });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (who, path, body) => fetch(base + "/local/people/" + path, { method: body ? "POST" : "GET", headers: { "x-who": who, origin: base, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { chat, call, history: async (who) => (await call(who, "history")).json(), close: () => { srv.closeAllConnections(); srv.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

// Owner AI turns are shared with the room by default (owner's decision, 2026-12-12); the private lane
// (visibility "owner") is what these privacy tests cover.
test("owner requests, progress, errors and complete Kit replies never reach guest/member history, SSE, presence or agent context", async () => {
  let release; const held = new Promise((r) => { release = r; }), asked = [], chunks = [];
  const longReply = "private-result-" + "x".repeat(5000) + "\n```view\n<script>kit.note('complete');</script>\n```";
  const t = await fixture({ agent: async (ctx) => { asked.push(ctx); if (ctx.asker.role === "owner") { await ctx.onProgress({ status: "working", provider: "claude" }); await held; return longReply; } return "Public answer"; } });
  let reader;
  try {
    const stream = await t.call("guest", "stream"); reader = stream.body.getReader();
    (async () => { const decoder = new TextDecoder(); for (;;) { const { value, done } = await reader.read(); if (done) return; chunks.push(decoder.decode(value)); } })().catch(() => {});
    await t.call("owner", "send", { text: "@claude private-question-918", visibility: "owner" });
    await waitFor(() => asked.length === 1);
    const guestDuring = await t.history("guest"), ownerDuring = await t.history("owner");
    assert.equal(guestDuring.running ?? null, null, "a private run is invisible to guests");
    assert.equal(guestDuring.presence.claude, undefined, "private typing stays private");
    assert.equal(ownerDuring.running.provider, "claude");
    assert.equal(asked[0].ownerOnly, true);
    assert.equal(guestDuring.messages.length, 0);
    release();
    const ownReply = await waitFor(async () => (await t.history("owner")).messages.find((m) => m.from === "claude" && m.kind === "ai"));
    assert.equal(ownReply.visibility, "owner"); assert.equal(ownReply.text, longReply, "rich reply is not cut off at 4000 characters");
    await t.call("guest", "send", { text: "@claude public question", role: "owner", visibility: "owner" });
    await waitFor(async () => (await t.history("guest")).messages.some((m) => m.text === "Public answer"));
    assert.equal(asked[1].asker.role, "guest");
    assert.equal(asked[1].ownerOnly, false);
    assert.doesNotMatch(asked[1].transcript, /private-question|private-result|Claude is working/);
    for (const who of ["guest", "member"]) {
      const h = await t.history(who);
      assert.ok(h.messages.every((m) => m.visibility !== "owner"));
      assert.doesNotMatch(JSON.stringify(h), /private-question|private-result/);
    }
    await new Promise((r) => setTimeout(r, 20));
    assert.doesNotMatch(chunks.join(""), /private-question|private-result|"visibility":"owner"/);
    assert.ok(chunks.join("").includes("Public answer"));
  } finally { release(); await reader?.cancel().catch(() => {}); t.close(); }
});

test("room turns are serialized with receipt-time context; guest sticky controls cannot replace or stop the owner's agent", async () => {
  const asked = []; let release; const held = new Promise((r) => { release = r; });
  const t = await fixture({ agent: async (ctx) => { asked.push(ctx); if (asked.length === 1) await held; return `answer ${asked.length}`; } });
  try {
    await t.call("owner", "send", { text: "@claude! first-owner" });
    await waitFor(() => asked.length === 1);
    await t.call("owner", "send", { text: "second-owner" });
    await t.call("guest", "send", { text: "@claude!!" });
    await t.call("guest", "send", { text: "later-guest-context" });
    await t.call("owner", "send", { text: "third-owner" });
    assert.equal(asked.length, 1, "second native session cannot start while first is active");
    release();
    await waitFor(async () => (await t.history("owner")).messages.filter((m) => m.kind === "ai").length === 4);
    assert.deepEqual(asked.map((c) => c.question), ["first-owner", "second-owner", "later-guest-context", "third-owner"], "the owner's @claude! answers the guest too");
    assert.deepEqual(asked.map((c) => c.asker.role), ["owner", "owner", "guest", "owner"], "each at their own level");
    assert.doesNotMatch(asked[1].transcript, /later-guest-context|third-owner|answer 1/, "queued turn keeps the accepted context, not later messages");
    await t.call("owner", "send", { text: "@claude!!" });
    await t.call("owner", "send", { text: "Shared human message" });
    assert.ok((await t.history("guest")).messages.some((m) => m.text === "Shared human message"));
  } finally { release(); t.close(); }
});

test("a guest cannot exhaust owner reply quota or stop owner work; owner stop has a stale-turn check", async () => {
  let began = false;
  const t = await fixture({ maxAgentPerHour: 1, agent: async (ctx) => {
    if (ctx.asker.role !== "owner") return "public reply";
    began = true;
    await new Promise((resolve) => ctx.signal.addEventListener("abort", resolve, { once: true }));
    throw new Error("private-runtime-error");
  } });
  try {
    await t.call("guest", "send", { text: "@claude hello" });
    await waitFor(async () => (await t.history("guest")).messages.some((m) => m.text === "public reply"));
    await t.call("owner", "send", { text: "@claude work", visibility: "owner" });
    await waitFor(() => began);
    const { running } = await t.history("owner");
    assert.equal((await t.call("guest", "stop", { id: running.id })).status, 403);
    assert.equal((await t.call("owner", "stop", { id: "old-turn" })).status, 409);
    assert.equal((await t.call("owner", "stop", { id: running.id })).status, 200);
    await waitFor(async () => (await t.history("owner")).messages.some((m) => m.text === "(Claude stopped.)"));
    assert.equal((await t.history("owner")).running, null);
    assert.doesNotMatch(JSON.stringify(await t.history("guest")), /stopped|private-runtime-error/);
  } finally { t.close(); }
});

test("view store is scoped to private bot messages and the room; guests, spoofed sources and stale versions are refused", async () => {
  const t = await fixture(), other = await fixture();
  try {
    await t.call("owner", "send", { text: "@claude make a view", visibility: "owner" });
    const source = await waitFor(async () => (await t.history("owner")).messages.find((m) => m.kind === "ai"));
    const endpoint = `view-store?message=${source.id}&ns=game`;
    assert.equal((await t.call("guest", endpoint)).status, 403);
    assert.equal((await t.call("member", endpoint, { ns: "game", op: "set", key: "best", value: 9 })).status, 403);
    assert.equal((await other.call("owner", endpoint)).status, 403, "message from another room is not a valid capability");
    const human = (await t.history("owner")).messages.find((m) => m.from === "owner");
    assert.equal((await t.call("owner", `view-store?message=${human.id}&ns=game`)).status, 403);
    assert.deepEqual(await (await t.call("owner", endpoint)).json(), { data: {}, version: 0 });
    const set = await t.call("owner", endpoint, { ns: "game", op: "set", key: "best", value: 9, version: 0 });
    assert.deepEqual(await set.json(), { data: { best: 9 }, version: 1 });
    assert.equal((await t.call("owner", endpoint, { ns: "game", op: "set", key: "best", value: 1, version: 0 })).status, 409);
    assert.equal((await t.call("owner", endpoint, { ns: "game", op: "set", key: "__proto__", value: {}, version: 1 })).status, 400);
    assert.equal((await t.call("owner", endpoint, { ns: "game", op: "set", key: "best", value: 99 })).status, 409, "writes require the version from a fresh read");
    const concurrent = await Promise.all([1, 2].map((value) => t.call("owner", endpoint, { ns: "game", op: "append", key: "scores", value, version: 1 })));
    assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409], "one concurrent stale writer is refused");
    const latest = await (await t.call("owner", endpoint)).json();
    assert.equal(latest.data.best, 9); assert.equal(latest.data.scores.length, 1);
  } finally { t.close(); other.close(); }
});

test("prompts keep whole recent messages within 64k bytes and omit operational progress", async () => {
  let asked;
  const t = await fixture({ agent: async (ctx) => { asked = ctx; return "done"; } });
  try {
    await t.chat.post("claude", "omitted-large-kit-" + "x".repeat(90_000), { visibility: "owner", kind: "ai" });
    await t.chat.post("claude", "operational-progress-only", { visibility: "owner", kind: "agent-progress" });
    for (let n = 0; n < 20; n++) await t.chat.post("owner", `prior-${n}:` + "я".repeat(3000), { visibility: "owner" });
    await t.call("owner", "send", { text: "@claude current-question", visibility: "owner" });
    await waitFor(() => asked);
    assert.equal(asked.question, "current-question");
    assert.ok(Buffer.byteLength(asked.transcript, "utf8") <= 64_000);
    assert.match(asked.transcript, /prior-19:/);
    assert.doesNotMatch(asked.transcript, /operational-progress-only|omitted-large-kit|current-question/);
    assert.ok(asked.transcript.split("\n").every((line) => /^Boss: prior-\d+:я+$/.test(line)), "whole messages, no broken rich documents");
  } finally { t.close(); }
});

test("by default the owner's AI turns are shared with the room; only the private lane hides them", async () => {
  const t = await fixture();
  try {
    await t.call("owner", "send", { text: "@claude shared-question" });
    await waitFor(async () => (await t.history("guest")).messages.some((m) => m.from === "claude" && m.kind === "ai"));
    const guest = await t.history("guest");
    assert.ok(guest.messages.some((m) => m.text === "@claude shared-question"));
    assert.equal(guest.ownerAgentRepliesPrivate, false);
  } finally { t.close(); }
});

test("members talk to the owner's @claude! without tagging it; not while the owner is in the private lane; it stops with the owner's @claude!!", async () => {
  const asked = [];
  const t = await fixture({ agent: async (ctx) => { asked.push(ctx); return "ok"; } });
  try {
    await t.call("owner", "send", { text: "@claude! hi all" });
    await t.call("member", "send", { text: "what's VTI at?" });
    await waitFor(() => asked.length === 2);
    assert.equal(asked[1].question, "what's VTI at?"); assert.equal(asked[1].asker.role, "member");
    await t.call("owner", "send", { text: "@claude!!" });
    await t.call("member", "send", { text: "still there?" });
    await t.call("owner", "send", { text: "@claude! secret", visibility: "owner" });
    await waitFor(() => asked.length === 3);
    await t.call("member", "send", { text: "hello?" });
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(asked.map((c) => c.question), ["hi all", "what's VTI at?", "secret"], "no reply to members after stop, or while private");
  } finally { t.close(); }
});

test("a member talks to Grok in their own lane; a guest still needs the owner", async () => {
  const asked = [];
  const t = await fixture({ agents: { grok: async (ctx) => { asked.push(ctx); return "checked"; } } });
  try {
    await t.call("owner", "send", { text: "@grok! check the split" });
    await waitFor(() => asked.length === 1);
    await t.call("member", "send", { text: "set my own caps" });
    await waitFor(() => asked.length === 2);
    assert.equal(asked[1].asker.role, "member"); assert.equal(asked[1].asker.book, "gabe");
    assert.equal((await t.history("owner")).permissions.pending.length, 0, "Gabe's Grok turn is not an owner-tool request");
    assert.ok((await t.history("member")).messages.some((m) => m.from === "grok" && m.text === "checked"));
    await t.call("guest", "send", { text: "show me the accounts" });
    await waitFor(async () => (await t.history("owner")).permissions.pending.length === 1);
    assert.equal(asked.length, 2, "a guest does not enter Grok");
  } finally { t.close(); }
});

test("a member's requests never run on the owner's tools: no approval prompt, a note pointing to their own space", async () => {
  const asked = [];
  const t = await fixture({ agents: { codex: async (ctx) => { asked.push(ctx); return "Shared Codex answer"; } } });
  try {
    await t.call("owner", "send", { text: "@codex! build together" });
    await waitFor(() => asked.length === 1);
    await t.call("member", "send", { text: "use the owner's accounts" });
    await waitFor(async () => (await t.history("owner")).messages.some((m) => /outside .* own space/.test(m.text)));
    assert.equal((await t.history("owner")).permissions.pending.length, 0, "nothing for the owner to approve");
    assert.equal(asked.length, 1, "the member never enters the owner runtime");
  } finally { await t.close(); }
});
for (const speaker of ["guest"]) test(`${speaker} joins shared @codex! without tagging, with once/session approvals and revocation`, async () => {
  const asked = [];
  const t = await fixture({ agents: { codex: async (ctx) => { asked.push(ctx); return "Shared Codex answer"; } } });
  const pending = async (question) => (await t.history("owner")).permissions.pending.find((p) => p.question === question);
  const approve = (item, action) => t.call("owner", "permission", { id: item.id, version: item.version, action });
  try {
    await t.call("owner", "send", { text: "@codex! build together" });
    await waitFor(() => asked.length === 1);
    await t.call(speaker, "send", { text: "first idea" });
    await waitFor(() => pending("first idea"));
    const first = await pending("first idea");
    assert.equal(first.agent, "codex"); assert.equal(first.requester, speaker);
    assert.equal(asked.length, 1, "an unapproved participant never enters the owner runtime");
    assert.equal((await t.call(speaker, "permission", { id: first.id, version: first.version, action: "session" })).status, 403);
    assert.equal((await approve(first, "once")).status, 200);
    await waitFor(() => asked.length === 2);
    assert.equal(asked[1].delegation.kind, "once"); assert.equal(asked[1].delegation.requester, speaker);
    assert.match(asked[1].question, /first idea/); assert.equal(asked[1].ownerOnly, false);
    assert.ok((await t.history(speaker)).messages.some((m) => m.from === "codex" && m.text === "Shared Codex answer"));

    await t.call(speaker, "send", { text: "second idea" });
    await waitFor(() => pending("second idea"));
    assert.equal(asked.length, 2, "once approval does not cover the next message");
    assert.equal((await approve(await pending("second idea"), "session")).status, 200);
    await waitFor(() => asked.length === 3);
    const grant = (await t.history("owner")).permissions.grants[0];
    await t.call(speaker, "send", { text: "continue that idea" });
    await waitFor(() => asked.length === 4);
    assert.equal(asked[3].delegation.kind, "session"); assert.equal(asked[3].delegation.grantId, grant.id);
    const other = speaker === "member" ? "guest" : "member";
    await t.call(other, "send", { text: "someone else's idea" });
    await waitFor(async () => (await t.history("owner")).messages.some((m) => /outside .* own space/.test(m.text)));
    assert.equal(asked.length, 4, "another participant never inherits the grant");
    assert.equal((await approve(grant, "revoke")).status, 200);
    await t.call(speaker, "send", { text: "idea after revocation" });
    await waitFor(() => pending("idea after revocation"));
    assert.equal(asked.length, 4, "revocation restores approval before execution");

    await t.call("guest", "send", { text: "@codex!!" });
    await t.call(speaker, "send", { text: "owner agent still here" });
    await waitFor(() => pending("owner agent still here"));
    await t.call("owner", "send", { text: "@codex!!" });
    const count = (await t.history("owner")).permissions.pending.length;
    await t.call(speaker, "send", { text: "after owner stopped" });
    await t.call("owner", "send", { text: "@codex! private work", visibility: "owner" });
    await waitFor(() => asked.length === 5);
    await t.call(speaker, "send", { text: "private followup" });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal((await t.history("owner")).permissions.pending.length, count, "stopped and private agents do not follow public messages");
    assert.equal(asked.length, 5);
  } finally { t.close(); }
});

test("every posted message reaches onMessage (the owner's push hook), including system trading news", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
  const { createPeopleChat } = await import("../local-host/people-chat.mjs");
  const dir = await mkdtemp(join(tmpdir(), "pc-push-")), seen = [];
  try {
    const chat = createPeopleChat({ dataDir: dir, onMessage: (m) => seen.push([m.from, m.kind ?? null, m.text]) });
    await chat.post("gabe", "yo"); await chat.post("system", "📈 bought $5 SPY", { kind: "trading" });
    assert.deepEqual(seen, [["gabe", null, "yo"], ["system", "trading", "📈 bought $5 SPY"]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("history tells each person which assistants exist and which one their @x!! would end (drives @ autofill)", async () => {
  const t = await fixture({ agent: async () => "ok" });
  try {
    let h = await t.history("owner"); assert.deepEqual(h.agents, ["claude"]); assert.equal(h.active, null);
    await t.call("owner", "send", { text: "@claude! hi" });
    await waitFor(async () => (await t.history("owner")).active === "claude");
    assert.equal((await t.history("guest")).active, null, "a guest's !! can't end the owner's agent, so it isn't theirs to end");
    await t.call("owner", "send", { text: "@claude!!" });
    await waitFor(async () => (await t.history("owner")).active === null);
  } finally { t.close(); }
});

test("replies quote the room's own message; reactions toggle per person", async () => {
  const t = await fixture();
  try {
    const parent = (await (await t.call("member", "send", { text: "lunch?" })).json()).message;
    const reply = (await (await t.call("owner", "send", { text: "yes", replyTo: parent.id })).json()).message;
    assert.equal(reply.reply.text, "lunch?"); assert.equal(reply.reply.name, "Gabe");
    await t.call("owner", "react", { id: parent.id, emoji: "❤️", active: true });
    await t.call("member", "react", { id: parent.id, emoji: "❤️", active: true });
    let m = (await t.history("owner")).messages.find((x) => x.id === parent.id);
    assert.deepEqual(m.reactions, [{ emoji: "❤️", count: 2, me: true }]);
    await t.call("owner", "react", { id: parent.id, emoji: "❤️", active: false });
    m = (await t.history("member")).messages.find((x) => x.id === parent.id);
    assert.deepEqual(m.reactions, [{ emoji: "❤️", count: 1, me: true }]);
    assert.equal((await t.call("owner", "react", { id: parent.id, emoji: "💩", active: true })).status, 400);
  } finally { t.close(); }
});

test("agents hand off silently with [[ASK:x]]: the tag never shows, they can go back and forth, and hops are capped", async () => {
  const calls = [];
  const t = await fixture({ agents: {
    claude: async (ctx) => { calls.push(["claude", ctx]); return "Claude's take\n[[ASK:grok]]"; },
    grok: async (ctx) => { calls.push(["grok", ctx]); return "Grok disagrees\n[[ASK:claude]]"; },
  } });
  try {
    await t.call("owner", "send", { text: "@claude what do you think?" });
    await waitFor(async () => (await t.history("owner")).messages.filter((m) => m.kind === "ai").length === 5);
    await new Promise((r) => setTimeout(r, 50));
    const replies = (await t.history("owner")).messages.filter((m) => m.kind === "ai");
    assert.deepEqual(replies.map((m) => m.from), ["claude", "grok", "claude", "grok", "claude"], "1 asked + 4 hand-offs, then stops");
    assert.ok(replies.every((m) => !m.text.includes("[[ASK")), "the hand-off tag is silent");
    assert.deepEqual(calls[0][1].peers.map((p) => p.id), ["grok"]);
    assert.equal(calls[1][1].handoffFrom, "Claude");
    assert.match(calls[1][1].question, /^what do you think\?\n\n\(Hand-off: Claude asked you/);
    assert.match(calls[2][1].question, /^what do you think\?\n\n\(Hand-off: Grok asked you/, "the person's question stays the request");
    assert.deepEqual(calls[4][1].peers, [], "no more hand-offs offered at the cap");
  } finally { await t.close(); }
});

test("a guest's agent can't hand off to Codex or Grok", async () => {
  const calls = [];
  const t = await fixture({ agents: {
    claude: async (ctx) => { calls.push(["claude", ctx]); return "Guest answer [[ASK:codex]]"; },
    codex: async (ctx) => { calls.push(["codex", ctx]); return "never"; },
  } });
  try {
    await t.call("guest", "send", { text: "@claude hi" });
    await waitFor(async () => (await t.history("guest")).messages.some((m) => m.kind === "ai"));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(calls.map((c) => c[0]), ["claude"]);
    assert.deepEqual(calls[0][1].peers, []);
    assert.equal((await t.history("guest")).messages.find((m) => m.kind === "ai").text, "Guest answer");
  } finally { await t.close(); }
});
