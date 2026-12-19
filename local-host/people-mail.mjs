// Short notes between the owner and Gabe. Separate from People side chat: a note is opened,
// read and answered. An assistant replies here only when someone asks, and that reply is not
// posted into the room.
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const PARTIES = ["owner", "gabe"];
const ASKS = ["claude", "grok", "codex", "ai"];
const ASK_NAME = { claude: "Claude", grok: "Grok", codex: "Codex", ai: "Local AI" };
const json = (res, status, v) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(v)); };
const readBody = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 8_000) throw Object.assign(new Error("Too long."), { status: 413 }); } return s ? JSON.parse(s) : {}; };
const fail = (status, error) => { throw Object.assign(new Error(error), { status }); };

export function plainNote(raw) {
  const text = String(raw ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[\[ASK:[^\]]*\]\]/gi, "")
    .replace(/\[\[(?:LEVEL_UP|OWNER_APPROVAL_REQUIRED|OPEN_VAULT)\]\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (text || "Couldn't write a short reply.").slice(0, 1200);
}

export function createPeopleMail({ dir, names = { owner: "Bossman", gabe: "Gabe" }, now = () => Date.now(), onNote = () => {} } = {}) {
  const file = join(dir, "box.json");
  let state = null, loading = null, writes = Promise.resolve(), asks = Promise.resolve();
  const watchers = new Map();
  const askedAt = [];
  const empty = () => ({ schema: 1, threads: [], read: { owner: {}, gabe: {} } });
  const load = () => state ? Promise.resolve(state) : (loading ??= readFile(file, "utf8").then((raw) => {
    const saved = JSON.parse(raw);
    if (saved?.schema !== 1 || !Array.isArray(saved.threads) || !saved.read) throw new Error("bad");
    return saved;
  }).catch((error) => {
    if (error.code === "ENOENT") return empty();
    throw Object.assign(new Error("Notes are unavailable. Existing notes were preserved."), { status: 503 });
  }).then((saved) => (state = saved)));
  const serial = (fn) => { const job = writes.then(fn); writes = job.catch(() => {}); return job; };
  async function persist() {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID() + ".tmp";
    try { await writeFile(temp, JSON.stringify(state), { mode: 0o600 }); await rename(temp, file); }
    finally { await rm(temp, { force: true }); }
  }
  const other = (party) => (party === "owner" ? "gabe" : "owner");
  const display = (party) => names[party] || (party === "owner" ? "Bossman" : "Gabe");
  const unreadCount = (party) => state.threads.filter((thread) => unread(party, thread)).length;
  function unread(party, thread) {
    const seen = state.read[party]?.[thread.id];
    const at = seen ? thread.messages.findIndex((m) => m.id === seen) : -1;
    return thread.messages.slice(at + 1).some((m) => m.from !== party);
  }
  function viewList(party) {
    const threads = [...state.threads].sort((a, b) => (a.updated < b.updated ? 1 : -1)).map((thread) => {
      const last = thread.messages.at(-1);
      return { id: thread.id, subject: thread.subject, from: last?.from ?? "", name: last?.name ?? "", preview: String(last?.body ?? "").slice(0, 90), at: thread.updated, unread: unread(party, thread), count: thread.messages.length };
    });
    return { unread: unreadCount(party), threads };
  }
  function viewThread(party, id) {
    const thread = state.threads.find((item) => item.id === id);
    if (!thread) fail(404, "That note is gone.");
    return { unread: unreadCount(party), thread: { id: thread.id, subject: thread.subject }, messages: thread.messages.map(({ id: mid, from, name, body, at }) => ({ id: mid, from, name, body, at, mine: from === party })) };
  }
  async function add(party, body) {
    await load();
    const text = String(body?.body ?? "").trim();
    if (!text) fail(400, "Write the note first.");
    if (text.length > 2000) fail(400, "Keep the note under 2000 characters.");
    const ask = body?.ask == null || body.ask === "" ? null : String(body.ask);
    if (ask && !ASKS.includes(ask)) fail(400, "That assistant isn't here.");
    let thread = null;
    if (body?.thread) {
      if (typeof body.thread !== "string" || body.thread.length > 80) fail(400, "That note is gone.");
      thread = state.threads.find((item) => item.id === body.thread);
      if (!thread) fail(404, "That note is gone.");
      if (thread.messages.length >= 50) fail(413, "This note is full. Start a new one.");
    }
    const at = new Date(now()).toISOString();
    const message = { id: randomUUID(), from: party, name: display(party), body: text, at };
    if (!thread) {
      const subject = String(body?.subject ?? "").trim().replace(/\s+/g, " ");
      if (!subject) fail(400, "Add a subject.");
      if (subject.length > 80) fail(400, "Keep the subject under 80 characters.");
      thread = { id: randomUUID(), subject, created: at, updated: at, messages: [message] };
      state.threads.push(thread);
      if (state.threads.length > 100) state.threads.splice(0, state.threads.length - 100);
    } else {
      thread.messages.push(message);
      thread.updated = at;
    }
    state.read[party][thread.id] = message.id;
    await persist();
    const note = { ...message, subject: thread.subject, thread: thread.id };
    try { onNote(note); } catch {}
    return { message: { ...message, mine: true }, thread: { id: thread.id, subject: thread.subject }, unread: unreadCount(party), ask: ask ? { id: ask, thread: thread.id, body: text, subject: thread.subject } : null };
  }
  async function mark(party, threadId) {
    await load();
    const thread = state.threads.find((item) => item.id === threadId);
    if (!thread) fail(404, "That note is gone.");
    const latest = thread.messages.at(-1);
    if (!latest || state.read[party][thread.id] === latest.id) return { unread: unreadCount(party), unchanged: true };
    state.read[party][thread.id] = latest.id;
    await persist();
    return { unread: unreadCount(party) };
  }
  function broadcast() {
    for (const [res, party] of watchers) {
      try { res.write(`data: ${JSON.stringify({ type: "mail", unread: unreadCount(party) })}\n\n`); } catch {}
    }
  }
  async function runAsk(pending, ctx) {
    const recent = askedAt.filter((t) => now() - t < 3600e3);
    askedAt.length = 0; askedAt.push(...recent);
    if (askedAt.length >= 20) return appendAsk(pending, pending.id, "Replies are paused for a bit.");
    const agent = ctx.agents?.[pending.id];
    if (!agent) return appendAsk(pending, pending.id, `${ASK_NAME[pending.id]} isn't available.`);
    askedAt.push(now());
    let reply = "";
    try {
      const asker = await ctx.asker().catch(() => ({ role: "member", name: display("gabe"), book: "gabe" }));
      const transcript = await serial(async () => {
        await load();
        const thread = state.threads.find((item) => item.id === pending.thread);
        return (thread?.messages ?? []).map((m) => `${m.name}: ${m.body}`).join("\n").slice(-4000);
      });
      reply = plainNote(await agent({
        question: `This is a private note between ${display("owner")} and ${display("gabe")}, not the side chat. Both of them will open it and read it. Reply in plain sentences, no code fence, under 400 characters.\n\nSubject: ${pending.subject}\n${pending.body}`,
        transcript, asker, people: [display("owner"), display("gabe")], peers: [], room: "people-mail", ownerOnly: false,
        signal: AbortSignal.timeout(90_000),
      }));
    } catch (error) {
      reply = `${ASK_NAME[pending.id]} couldn't answer: ${String(error?.message ?? "unavailable").slice(0, 160)}`;
    }
    await appendAsk(pending, pending.id, reply);
  }
  async function appendAsk(pending, from, body) {
    await serial(async () => {
      await load();
      const thread = state.threads.find((item) => item.id === pending.thread);
      if (!thread || thread.messages.length >= 50) return;
      const at = new Date(now()).toISOString();
      const message = { id: randomUUID(), from, name: ASK_NAME[from] || from, body: plainNote(body), at };
      thread.messages.push(message); thread.updated = at;
      await persist();
      try { onNote({ ...message, subject: thread.subject, thread: thread.id }); } catch {}
    });
    broadcast();
  }
  async function handle(req, res, party, ctx = {}) {
    if (!PARTIES.includes(party)) return json(res, 404, { error: "No private notes here." }), true;
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/local/people/mail") {
      const thread = url.searchParams.get("thread");
      return json(res, 200, await serial(async () => { await load(); return thread ? viewThread(party, thread) : viewList(party); })), true;
    }
    if (req.method === "POST" && url.pathname === "/local/people/mail/read") {
      const body = await readBody(req);
      const saved = await serial(() => mark(party, typeof body.thread === "string" ? body.thread : ""));
      if (!saved.unchanged) broadcast();
      return json(res, 200, { ok: true, unread: saved.unread }), true;
    }
    if (req.method === "POST" && url.pathname === "/local/people/mail") {
      const body = await readBody(req);
      if (body?.ask && !ctx.agents?.[body.ask]) fail(400, `${ASK_NAME[body.ask] || "That assistant"} isn't available.`);
      const saved = await serial(() => add(party, body));
      broadcast();
      if (saved.ask) { const job = asks.then(() => runAsk(saved.ask, ctx)); asks = job.catch(() => {}); }
      return json(res, 200, { ok: true, message: saved.message, thread: saved.thread, unread: saved.unread }), true;
    }
    return json(res, 405, { error: "Not allowed." }), true;
  }
  return {
    handle,
    summary: (party) => serial(async () => { await load(); return { unread: unreadCount(party), with: display(other(party)) }; }),
    unread: (party) => serial(async () => { await load(); return unreadCount(party); }),
    watch(res, party) { if (PARTIES.includes(party)) watchers.set(res, party); },
    unwatch(res) { watchers.delete(res); },
  };
}
