// Member spaces: a second person (another Tailscale login listed in DATA_DIR/members.json) gets their own chat,
// powered by THEIR OWN model (e.g. Ollama on their PC, reached over a Tailscale share), and their own small store.
// They never reach the owner's Claude/Codex, terminal, photos, health, money, files, overnight work or any
// /api, /local or /mcp route other than the few below. Notes/plan/contacts come from their own Firebase account.
//
// members.json (private, never in the repo):
//   { "friend@example.com": { "name": "Friend", "ollama": "http://100.x.y.z:11434", "model": "qwen3:8b" } }
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const SYSTEM = (name) => `You are ${name ? name + "'s" : "a"} friendly, capable personal assistant. Help with anything they ask: answering questions, explaining things, writing and editing, planning, brainstorming, math, and code. Be direct and useful. Reply in clear Markdown, short by default, with bullet lists or a small table when it helps. If you don't know something current (news, prices), say so plainly.`;
const json = (res, status, v) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(v)); };
const readBody = async (req, max = 200_000) => { let s = ""; for await (const c of req) { s += c; if (s.length > max) throw Object.assign(new Error("Too large."), { status: 413 }); } return s ? JSON.parse(s) : {}; };
const slugOf = (login) => login.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 60);
const UUID = /^[0-9a-f-]{36}$/i;

// Strips a leading <think>…</think> block (reasoning models) from a streamed reply.
export function thinkFilter() {
  let buf = "", state = "start";
  return (chunk, end = false) => {
    if (state === "pass") return chunk;
    if (state === "lead") { const t = chunk.replace(/^\s+/, ""); if (t) state = "pass"; return t; }
    buf += chunk;
    if (state === "start") {
      const t = buf.trimStart();
      if (t.length < 7 && "<think>".startsWith(t) && !end) return "";
      if (!t.startsWith("<think>")) { state = "pass"; const out = buf; buf = ""; return out; }
      state = "thinking";
    }
    const i = buf.indexOf("</think>");
    if (i < 0) return "";
    const out = buf.slice(i + 8).replace(/^\s+/, ""); buf = ""; state = out ? "pass" : "lead"; return out;
  };
}

export function createMemberSpace({ dataDir, ownerLogin = "", fetchImpl = fetch } = {}) {
  const file = join(dataDir, "members.json");
  let members = {}, loadedAt = 0;
  async function load() {
    if (Date.now() - loadedAt < 10_000) return members;
    loadedAt = Date.now();
    try { const raw = JSON.parse(await readFile(file, "utf8")); members = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.trim().toLowerCase(), v])); } catch { members = {}; }
    return members;
  }
  const loginOf = (req) => String(req.headers["tailscale-user-login"] ?? "").trim().toLowerCase();
  const viaProxy = (req) => Boolean(req.headers["x-forwarded-for"]);

  /** The member making this request, or null (owner, unknown guest, or local). Only trusts Tailscale Serve's identity header. */
  async function memberOf(req) {
    const login = loginOf(req);
    if (!login || !viaProxy(req) || (ownerLogin && login === ownerLogin.toLowerCase())) return null;
    const m = (await load())[login];
    return m ? { login, slug: slugOf(login), name: String(m.name ?? login.split("@")[0]), ollama: String(m.ollama ?? "").replace(/\/$/, ""), model: String(m.model ?? "qwen3:8b"), system: typeof m.system === "string" ? m.system.slice(0, 4000) : "" } : null;
  }

  const dir = (m, ...p) => join(dataDir, "members", m.slug, ...p);
  const readJson = async (p, d) => { try { return JSON.parse(await readFile(p, "utf8")); } catch { return d; } };
  async function writeJson(p, v) { await mkdir(join(p, ".."), { recursive: true, mode: 0o700 }); const tmp = p + ".tmp"; await writeFile(tmp, JSON.stringify(v), { mode: 0o600 }); await rename(tmp, p); }
  const runs = new Map(); // runId|sessionId -> AbortController

  async function chat(req, res, m) {
    const { prompt, sessionId: given } = await readBody(req);
    const text = String(prompt ?? "").trim().slice(0, 20_000);
    if (!text) return json(res, 400, { error: "Type a message first." });
    if (!m.ollama) return json(res, 503, { error: "Your AI isn't set up yet." });
    const sessionId = UUID.test(given ?? "") ? given : randomUUID(), runId = randomUUID();
    const chatFile = dir(m, "chats", sessionId + ".json"), index = dir(m, "sessions.json");
    const convo = await readJson(chatFile, { messages: [] });
    if (runs.has(sessionId)) return json(res, 409, { error: "Still answering the last message." });
    const ctrl = new AbortController(); runs.set(runId, ctrl); runs.set(sessionId, ctrl);
    req.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
    const send = (ev) => res.write(JSON.stringify(ev) + "\n");
    send({ type: "local_run", runId }); send({ type: "system", session_id: sessionId });
    const started = Date.now(), filter = thinkFilter();
    let answer = "", error = null;
    try {
      const history = convo.messages.filter((x) => x.role === "user" || x.role === "assistant").slice(-20).map(({ role, text }) => ({ role, content: text }));
      const r = await fetchImpl(`${m.ollama}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, signal: ctrl.signal,
        body: JSON.stringify({ model: m.model, stream: true, think: false, messages: [{ role: "system", content: m.system || SYSTEM(m.name) }, ...history, { role: "user", content: text }] }) });
      if (!r.ok) throw new Error(`Your AI answered ${r.status}. Is Ollama running with ${m.model}?`);
      const dec = new TextDecoder(); let buf = "";
      for await (const c of r.body) {
        buf += dec.decode(c, { stream: true }); let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;
          const ev = JSON.parse(line); if (ev.error) throw new Error(ev.error);
          const piece = filter(ev.message?.content ?? "", ev.done === true);
          if (piece) { answer += piece; send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } }); }
        }
      }
    } catch (e) { error = e.name === "AbortError" ? "Stopped." : /fetch failed|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/i.test(String(e.cause?.code ?? e.message)) ? "Can't reach your AI. Is your PC on, with Ollama running?" : e.message; }
    finally { runs.delete(runId); runs.delete(sessionId); }
    const now = new Date().toISOString();
    convo.messages.push({ role: "user", text, at: now }, ...(answer ? [{ role: "assistant", text: answer, at: now }] : []));
    await writeJson(chatFile, convo);
    const list = (await readJson(index, [])).filter((s) => s.id !== sessionId);
    const prev = (await readJson(index, [])).find((s) => s.id === sessionId);
    list.unshift({ id: sessionId, title: prev?.title ?? text.replace(/\s+/g, " ").slice(0, 60), custom: prev?.custom ?? false, updatedAt: now });
    await writeJson(index, list.slice(0, 100));
    if (error) send({ type: "local_error", error });
    send({ type: "result", result: answer, is_error: !!error && !answer, duration_ms: Date.now() - started });
    res.end();
  }

  /** Handles every non-static request from a member. Returns false only for static assets and /coop, which may fall through. */
  async function handle(req, res, m) {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    if (p.startsWith("/coop")) return false;
    if (!/^\/(api|local|mcp)(\/|$)/.test(p)) {
      if (!["GET", "HEAD"].includes(req.method)) return json(res, 405, { error: "Not allowed." }), true;
      return false; // the app's own files
    }
    if (req.method !== "GET") {
      const origin = req.headers.origin, host = req.headers["x-forwarded-host"] ?? req.headers.host;
      try { if (!origin || new URL(origin).host !== host) return json(res, 403, { error: "Cross-site request rejected." }), true; } catch { return json(res, 403, { error: "Cross-site request rejected." }), true; }
    }
    try {
      if (p === "/local/status" && req.method === "GET") return json(res, 200, { available: true, version: "member", terminals: [], member: m.name }), true;
      if (p === "/local/update-status" && req.method === "GET") return json(res, 200, { state: "current", automaticRefresh: false }), true;
      if (p === "/local/agents/tasks" && req.method === "GET") return json(res, 200, { tasks: [] }), true;
      if (p === "/local/claude" && req.method === "POST") return await chat(req, res, m), true;
      if (p === "/local/claude/sessions" && req.method === "GET") {
        const list = await readJson(dir(m, "sessions.json"), []);
        return json(res, 200, { sessions: list.map((s) => ({ ...s, running: runs.has(s.id) })) }), true;
      }
      if (p === "/local/claude/history" && req.method === "GET") {
        const id = url.searchParams.get("id") ?? "";
        if (!UUID.test(id)) return json(res, 400, { error: "Bad conversation id." }), true;
        const c = await readJson(dir(m, "chats", id + ".json"), { messages: [] });
        return json(res, 200, { messages: c.messages.map(({ role, text }) => ({ role, text })), running: runs.has(id) }), true;
      }
      if (p === "/local/claude/stop" && req.method === "POST") { const { runId, sessionId } = await readBody(req); (runs.get(runId) ?? runs.get(sessionId))?.abort(); return json(res, 200, { ok: true }), true; }
      if (p === "/local/claude/rename" && req.method === "POST") {
        const { id, title } = await readBody(req), clean = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        if (!UUID.test(id ?? "") || !clean) return json(res, 400, { error: "Give it a name." }), true;
        const list = await readJson(dir(m, "sessions.json"), []), s = list.find((x) => x.id === id);
        if (!s) return json(res, 404, { error: "Conversation not found." }), true;
        Object.assign(s, { title: clean, custom: true }); await writeJson(dir(m, "sessions.json"), list);
        return json(res, 200, { ok: true, title: clean }), true;
      }
      if (p === "/local/claude/brief" && req.method === "POST") return json(res, 200, { brief: "" }), true;
      if (p === "/local/store") {
        const ns = String(req.method === "GET" ? url.searchParams.get("ns") : "").replace(/[^a-z0-9-]/gi, "").slice(0, 60);
        if (req.method === "GET") return json(res, 200, { data: ns ? await readJson(dir(m, "store", ns + ".json"), {}) : {} }), true;
        if (req.method === "POST") {
          const b = await readBody(req), n = String(b.ns ?? "").replace(/[^a-z0-9-]/gi, "").slice(0, 60);
          if (!n) return json(res, 400, { error: "Missing ns." }), true;
          const f = dir(m, "store", n + ".json"), cur = await readJson(f, {});
          if (b.op === "set" && typeof b.key === "string") cur[b.key.slice(0, 120)] = b.value;
          else if (b.op === "append" && typeof b.key === "string") (cur[b.key.slice(0, 120)] ??= []).push(b.value);
          else if (b.op === "delete" && typeof b.key === "string") delete cur[b.key];
          if (JSON.stringify(cur).length > 500_000) return json(res, 413, { error: "Store full." }), true;
          await writeJson(f, cur); return json(res, 200, { data: cur }), true;
        }
      }
      return json(res, 403, { error: "Not available in your space." }), true;
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); else res.end(); return true; }
  }

  return { memberOf, handle, load };
}
