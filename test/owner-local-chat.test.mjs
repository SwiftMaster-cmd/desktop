import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createMemberSpace } from "../local-host/member-space.mjs";
import { createCoop } from "../local-host/coop.mjs";

const OWNER = "owner@example.com", FRIEND = "friend@example.com", COLLIDER = "owner-local";
const headers = (login = OWNER, origin = "http://pop-os.example") => ({
  "x-forwarded-for": "100.1.2.3", "x-forwarded-host": "pop-os.example",
  ...(login ? { "tailscale-user-login": login } : {}),
  ...(origin ? { origin } : {}), "content-type": "application/json",
});
const delta = (content, done = false) => JSON.stringify({ message: { content }, done });
const eventsOf = (text) => text.trim().split("\n").filter(Boolean).map(JSON.parse);
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
async function until(check) { const end = Date.now() + 3000; while (!check()) { if (Date.now() > end) throw new Error("Timed out waiting for test stream."); await pause(); } }
async function listen(server) { await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); return `http://127.0.0.1:${server.address().port}`; }

async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "owner-local-")), seen = [], held = new Map();
  const upstream = http.createServer(async (req, res) => {
    let text = ""; for await (const chunk of req) text += chunk;
    if (req.method === "GET") { res.writeHead(404); res.end(); return; } // usage tracking probes (/api/ps, /api/version) aren't chats
    const body = JSON.parse(text), prompt = body.messages.at(-1).content;
    const record = { body, closed: false }; seen.push(record); res.on("close", () => { record.closed = true; });
    if (prompt === "http-error") { res.writeHead(500); res.end("unavailable"); return; }
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    if (prompt.startsWith("hold")) { held.set(prompt, res); res.write(delta("Partial") + "\n"); return; }
    if (prompt === "unterminated") { res.end(delta("Final héllo", true)); return; }
    if (prompt === "truncated") { res.end(delta("Partial") + "\n"); return; }
    if (prompt === "stream-error") { res.end(delta("Partial") + "\n" + JSON.stringify({ error: "Model unavailable." }) + "\n"); return; }
    res.end(delta("<think>hidden</think> Hello there", true) + "\n");
  });
  const upstreamUrl = await listen(upstream);
  await writeFile(join(dataDir, "members.json"), JSON.stringify({
    _owner: { ollama: upstreamUrl, model: "tiny:1b" },
    [FRIEND]: { ollama: upstreamUrl, model: "member:1b" },
    [COLLIDER]: { ollama: upstreamUrl, model: "member:1b" },
  }));
  const space = createMemberSpace({ dataDir, ownerLogin: OWNER }), coop = createCoop({ dataDir, ownerLogin: OWNER });
  const server = http.createServer(async (req, res) => {
    const member = await space.memberOf(req);
    if (member) { if (await space.handle(req, res, member)) return; }
    else if (coop.wall(req, res)) return;
    else if (await space.ownerHandle(req, res)) return;
    res.writeHead(200); res.end("SERVED " + req.url);
  });
  const base = await listen(server);
  t.after(async () => {
    for (const res of held.values()) res.destroy();
    server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => upstream.close(resolve))]);
    await rm(dataDir, { recursive: true, force: true });
  });
  const get = (path, login = OWNER) => fetch(base + path, { headers: headers(login), redirect: "manual" });
  const post = (path, body, login = OWNER, origin) => fetch(base + path, { method: "POST", headers: headers(login, origin), body: JSON.stringify(body), redirect: "manual" });
  const complete = (prompt) => held.get(prompt).end(delta(" done", true) + "\n");
  return { dataDir, base, seen, held, get, post, complete };
}

async function startChat(fixture, prompt, sessionId = randomUUID()) {
  const response = await fixture.post("/local/ollama", { prompt, sessionId });
  assert.equal(response.status, 200);
  const reader = response.body.getReader(), decoder = new TextDecoder(); let text = "";
  while (!text.includes('"stream_event"')) {
    const part = await reader.read(); if (part.done) throw new Error("Stream ended before its first answer."); text += decoder.decode(part.value, { stream: true });
  }
  return { sessionId, runId: eventsOf(text).find((ev) => ev.type === "local_run").runId, async finish() {
    for (;;) { const part = await reader.read(); if (part.done) break; text += decoder.decode(part.value, { stream: true }); }
    text += decoder.decode(); return eventsOf(text);
  } };
}

test("owner Local chat uses the configured model and reserved private transcript storage", async (t) => {
  const f = await setup(t), response = await f.post("/local/ollama", { prompt: "hello" });
  const events = eventsOf(await response.text()), sid = events.find((ev) => ev.type === "system").session_id;
  assert.equal(events.at(-1).result, "Hello there");
  assert.equal(f.seen[0].body.model, "tiny:1b");
  const list = await (await f.get("/local/ollama/sessions")).json();
  assert.equal(list.sessions[0].id, sid); assert.equal(list.sessions[0].running, false);
  assert.deepEqual((await (await f.get(`/local/ollama/history?id=${sid}`)).json()).messages.map((m) => m.role), ["user", "assistant"]);
  assert.equal(JSON.parse(await readFile(join(f.dataDir, "members", "_owner-local", "chats", sid + ".json"), "utf8")).messages[1].text, "Hello there");
  const memberHistory = await (await f.get(`/local/claude/history?id=${sid}`, COLLIDER)).json();
  assert.deepEqual(memberHistory.messages, [], "member slug owner-local cannot collide with reserved owner storage");
  const rename = await f.post("/local/ollama/rename", { id: sid, title: "My local chat" });
  assert.equal(rename.status, 200);
  assert.equal((await (await f.get("/local/ollama/sessions")).json()).sessions[0].title, "My local chat");
});

test("owner Local routes reject members, unknown users, anonymous proxy visitors and cross-site writes", async (t) => {
  const f = await setup(t);
  assert.equal((await f.get("/local/ollama/sessions", FRIEND)).status, 403);
  assert.equal((await f.get("/local/ollama/sessions", "stranger@example.com")).status, 302);
  assert.equal((await f.get("/local/ollama/sessions", null)).status, 302);
  assert.equal((await f.post("/local/ollama", { prompt: "hello" }, OWNER, "http://evil.example")).status, 403);
  assert.equal((await f.post("/local/ollama", { prompt: "hello" }, OWNER, null)).status, 403);
  assert.equal((await f.get("/local/ollama/not-a-route")).status, 404);
  assert.equal(f.seen.length, 0);
});

test("owner Local consumes a final NDJSON record without a newline", async (t) => {
  const f = await setup(t), events = eventsOf(await (await f.post("/local/ollama", { prompt: "unterminated" })).text());
  assert.equal(events.at(-1).result, "Final héllo");
  assert.equal(events.some((ev) => ev.type === "local_error"), false);
});

test("truncated and error streams surface errors while retaining partial transcript text", async (t) => {
  const f = await setup(t);
  for (const prompt of ["truncated", "stream-error", "http-error"]) {
    const events = eventsOf(await (await f.post("/local/ollama", { prompt })).text());
    const error = events.find((ev) => ev.type === "local_error");
    assert.ok(error, prompt);
    if (prompt === "truncated") assert.match(error.error, /stopped before finishing/);
    const sid = events.find((ev) => ev.type === "system").session_id;
    const history = await (await f.get(`/local/ollama/history?id=${sid}`)).json();
    assert.equal(history.running, false);
    assert.equal(history.messages[0].text, prompt);
    if (prompt !== "http-error") assert.equal(history.messages[1].text, "Partial");
  }
});

test("a member cannot stop or occupy an owner Local run even with its run and session IDs", async (t) => {
  const f = await setup(t), run = await startChat(f, "hold-owner");
  const ownerRecord = f.seen[0];
  const live = (await (await f.get("/local/ollama/sessions")).json()).sessions;
  assert.equal(live.length, 1, "first in-flight conversation appears before any transcript is persisted");
  assert.equal(live[0].id, run.sessionId);
  assert.equal(live[0].running, true);
  assert.deepEqual((await (await f.get("/local/claude/sessions", FRIEND)).json()).sessions, [], "ephemeral sessions stay owner-only");
  assert.equal((await f.post("/local/claude/stop", { runId: run.runId, sessionId: run.sessionId }, FRIEND)).status, 200);
  const memberResponse = await f.post("/local/claude", { prompt: "member hello", sessionId: run.sessionId }, FRIEND);
  assert.equal(memberResponse.status, 200, "member session IDs are independently scoped");
  assert.equal(eventsOf(await memberResponse.text()).at(-1).result, "Hello there");
  assert.equal((await (await f.get(`/local/ollama/history?id=${run.sessionId}`)).json()).running, true);
  assert.equal(ownerRecord.closed, false, "member stop must not abort the owner's upstream request");
  f.complete("hold-owner");
  assert.equal((await run.finish()).at(-1).result, "Partial done");
});

test("explicit owner stop persists the partial reply and permits continuing the same conversation", async (t) => {
  const f = await setup(t), run = await startChat(f, "hold-stop");
  assert.equal((await f.post("/local/ollama/stop", { runId: run.runId, sessionId: run.sessionId })).status, 200);
  const events = await run.finish();
  assert.equal(events.find((ev) => ev.type === "local_error").error, "Stopped.");
  const history = await (await f.get(`/local/ollama/history?id=${run.sessionId}`)).json();
  assert.equal(history.running, false);
  assert.deepEqual(history.messages.map((m) => m.text), ["hold-stop", "Partial"]);
  assert.equal((await (await f.get("/local/ollama/sessions")).json()).sessions[0].running, false);
  const continuation = await f.post("/local/ollama", { prompt: "continue", sessionId: run.sessionId });
  assert.equal(eventsOf(await continuation.text()).at(-1).result, "Hello there");
  assert.deepEqual(f.seen.at(-1).body.messages.slice(1).map((m) => m.content), ["hold-stop", "Partial", "continue"]);
  await until(() => f.seen[0].closed);
});

test("concurrent owner conversations preserve both index rows and a concurrent rename", async (t) => {
  const f = await setup(t);
  const first = await startChat(f, "hold-first"), second = await startChat(f, "hold-second");
  const live = (await (await f.get("/local/ollama/sessions")).json()).sessions;
  assert.equal(live.length, 2);
  assert.ok(live.every((s) => s.running));
  f.complete("hold-first"); f.complete("hold-second");
  const completed = await Promise.all([first.finish(), second.finish()]);
  assert.ok(completed.every((events) => events.at(-1).result === "Partial done"));
  let sessions = (await (await f.get("/local/ollama/sessions")).json()).sessions;
  assert.deepEqual(new Set(sessions.map((s) => s.id)), new Set([first.sessionId, second.sessionId]));
  assert.ok(sessions.every((s) => !s.running));
  const third = await startChat(f, "hold-third");
  f.complete("hold-third");
  const [renamed, thirdEvents] = await Promise.all([
    f.post("/local/ollama/rename", { id: first.sessionId, title: "Kept custom title" }),
    third.finish(),
  ]);
  assert.equal(renamed.status, 200);
  assert.equal(thirdEvents.at(-1).result, "Partial done");
  sessions = (await (await f.get("/local/ollama/sessions")).json()).sessions;
  assert.equal(sessions.length, 3);
  assert.equal(sessions.find((s) => s.id === first.sessionId).title, "Kept custom title");
  assert.equal(sessions.find((s) => s.id === first.sessionId).custom, true);
  for (const run of [first, second, third]) {
    const history = await (await f.get(`/local/ollama/history?id=${run.sessionId}`)).json();
    assert.equal(history.messages[1].text, "Partial done");
  }
});
