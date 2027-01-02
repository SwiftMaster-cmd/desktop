// Member spaces: a second person (another Tailscale login listed in DATA_DIR/members.json) gets their own chat,
// powered by THEIR OWN model (e.g. Ollama on their PC, reached over a Tailscale share), and their own small store.
// They never reach the owner's Claude/Codex, terminal, photos, health, money, files, overnight work or any
// /api, /local or /mcp route other than the few below. Notes/plan/contacts come from their own Firebase account.
//
// members.json (private, never in the repo):
//   { "friend@example.com": { "name": "Friend", "ollama": "http://100.x.y.z:11434", "model": "qwen3:8b" } }
import { readFile, writeFile, mkdir, rename, rm, appendFile, stat } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { TOOL_GUIDE, bookTools, bookCommand } from "./local-ai-tools.mjs";
import { readLive } from "./kalshi/live.mjs";
import { pickModel, stripRouteTag } from "./llm-router.mjs";
import { agreementText } from "./member-agreement.mjs";
import { automationFor } from "./member-lanes.mjs";
const TOOL_GUIDE_TEXT = () => TOOL_GUIDE;

// Members' models (small local ones) kept claiming their real Kalshi was "simulated" and asking for keys. State the facts.
export const MEMBER_FACTS = (name, hunt) => `Facts about ${name || "this person"}'s setup (true; never contradict them):
- Their REAL, LIVE Kalshi account is already connected through the kalshi_* tools. The key is already stored safely on the laptop; never ask for API keys or passwords and tell them not to paste any.
- You can check balance/positions and place bets with the tools when they ask, inside their own rules (per-bet, daily and weekly caps).
- Automatic betting exists: their Kalshi auto hunter follows their hunt plan (kalshi tools my_hunt_plan / my_hunt_plan_set) and bets on its own within their account caps. When they say how they want it to bet, write it into the plan. Hunter is ${hunt.on ? "ON" : "OFF"}${hunt.last ? `; last run ${hunt.last.at}: ${hunt.last.line}` : ""}. Use kalshi_auto_hunter to turn it on/off or check it.
- If something truly is outside what you can do, say so in one line; the owner sees refusals and can approve a fix.`;
export const REFUSAL = /\b(I (can(no|')t|am unable|'m unable|am not able|won't|will not|do not have|don't have)|not (allowed|permitted|able to)|no access|outside (my|what I)|simulated)\b/i;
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

export function createMemberSpace({ memberClaude = null, onIssue = null, dataDir, ownerLogin = "", fetchImpl = fetch, localTools = null, peopleChat = null, beforePeople = async () => {}, kalshiRules = join(homedir(), ".local/share/kalshi-bot/rules.json"), agreements = null, ownerName = () => "the owner", lanes = null } = {}) {
  const huntFile = join(dataDir, "members", "hunters.json");
  const huntState = async (book) => { const c = await readJson(huntFile, {}); return { on: c.on?.[book] === true, last: c.last?.[book] ?? null }; };
  const withHunter = (t, book) => {
    const def = { type: "function", function: { name: "kalshi_auto_hunter", description: "Your automatic Kalshi hunter (researches every 30 min, bets on its own inside your rules). action: status | on | off.", parameters: { type: "object", properties: { action: { type: "string", enum: ["status", "on", "off"] } }, required: ["action"] } } };
    return { ...t, defs: [...t.defs, def], names: [...(t.names ?? []), "kalshi_auto_hunter"], call: async (name, args) => {
      if (name !== "kalshi_auto_hunter") return t.call(name, args);
      const a = String(args?.action ?? "status"), c = await readJson(huntFile, {});
      if (a === "on" || a === "off") { c.on = { ...(c.on ?? {}), [book]: a === "on" }; await writeJson(huntFile, c); }
      const st = await huntState(book); return JSON.stringify({ hunter: st.on ? "on" : "off", every: "30 min", last: st.last });
    } };
  };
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
    if (!m) return null;
    const rec = { login, slug: slugOf(login), name: String(m.name ?? login.split("@")[0]), ollama: String(m.ollama ?? "").replace(/\/$/, ""), model: String(m.model ?? "qwen3:8b"), book: typeof m.book === "string" && /^[a-z]{2,20}$/.test(m.book) && m.book !== "owner" ? m.book : null, system: typeof m.system === "string" ? m.system.slice(0, 4000) : "" };
    // Their own lane (member-lanes.mjs) reshapes only THEIR AI: owner-set rules first, then their lane's system text and model.
    if (lanes) { const l = await lanes.lane(rec.slug); rec.lane = l; if (l.ai.system) rec.system = (rec.system || SYSTEM(rec.name)) + "\n\n" + l.ai.system; if (l.ai.model) rec.model = l.ai.model; }
    return rec;
  }

  const dir = (m, ...p) => join(dataDir, "members", m.slug, ...p);
  const readJson = async (p, d) => { try { return JSON.parse(await readFile(p, "utf8")); } catch { return d; } };
  async function writeJson(p, v) {
    await mkdir(join(p, ".."), { recursive: true, mode: 0o700 });
    const tmp = p + "." + randomUUID() + ".tmp";
    try { await writeFile(tmp, JSON.stringify(v), { mode: 0o600, flag: "wx" }); await rename(tmp, p); }
    finally { await rm(tmp, { force: true }); }
  }
  const runs = new Map(); // member-scoped runId|sessionId -> AbortController
  const runKey = (m, id) => `${m.slug}:${id}`;
  // GPU-busy marker for the watchdog: it pauses its reviews while anyone is chatting with a Local model.
  let chatting = 0;
  const busy = (d) => { chatting = Math.max(0, chatting + d); try { writeFileSync(join(dataDir, "llm-busy.json"), JSON.stringify({ active: chatting, at: Date.now() })); } catch {} };
  const activeSessions = new Map(), indexWrites = new Map();

  // ---- tracking: one row per reply (llm-stats.jsonl) and a health probe every 5 min (llm-health.jsonl). Counts and timings only, never text.
  const STATS = join(dataDir, "llm-stats.jsonl"), HEALTH = join(dataDir, "llm-health.jsonl");
  async function track(file, row) {
    try {
      const st = await stat(file).catch(() => null);
      if (st && st.size > 5_000_000) await rename(file, file + ".1");
      await appendFile(file, JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n", { mode: 0o600 });
    } catch {}
  }
  async function gpuShare(host, model) {
    try {
      const r = await fetchImpl(`${host}/api/ps`, { signal: AbortSignal.timeout(3000) }); if (!r.ok) return null;
      const m = (await r.json()).models?.find((x) => !model || x.name === model || x.model === model) ?? null;
      return m ? { vram: m.size ? Math.round((m.size_vram ?? 0) / m.size * 100) / 100 : null, sizeGb: Math.round(m.size / 1e7) / 100, ctx: m.context_length ?? null, model: m.name } : { vram: null, model: null };
    } catch { return null; }
  }
  async function probe() {
    const hosts = new Map();
    for (const [who, m] of Object.entries(await load())) if (m?.ollama) hosts.set(String(m.ollama).replace(/\/$/, ""), String(m.model ?? ""));
    for (const [host, model] of hosts) {
      const t0 = Date.now(); let up = false, version = null;
      try { const r = await fetchImpl(`${host}/api/version`, { signal: AbortSignal.timeout(4000) }); up = r.ok; version = up ? (await r.json()).version ?? null : null; } catch {}
      const g = up ? await gpuShare(host, "") : null;
      await track(HEALTH, { host, up, ms: up ? Date.now() - t0 : null, version, loaded: g?.model ?? null, vram: g?.vram ?? null });
    }
  }
  let prober = null;
  function startTracking(everyMs = 5 * 60_000) { if (prober) return; prober = setInterval(() => probe().catch(() => {}), everyMs); prober.unref?.(); probe().catch(() => {}); }
  const readLines = async (file, sinceMs) => { const out = []; for (const f of [file + ".1", file]) { const t = await readFile(f, "utf8").catch(() => ""); for (const l of t.split("\n")) { if (!l) continue; try { const r = JSON.parse(l); if (Date.parse(r.at) >= sinceMs) out.push(r); } catch {} } } return out; };
  const q = (xs, p) => { const a = xs.filter((x) => x != null).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null; };
  const avg = (xs) => { const a = xs.filter((x) => x != null); return a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length * 10) / 10 : null; };
  /** Summary for the owner: replies, speed, waits, errors, uptime, GPU share, per-day series. */
  async function stats({ days = 7, now = Date.now() } = {}) {
    const since = now - days * 864e5, day = 864e5;
    const [rows, health] = await Promise.all([readLines(STATS, since), readLines(HEALTH, since)]);
    const last24 = rows.filter((r) => Date.parse(r.at) >= now - day), h24 = health.filter((r) => Date.parse(r.at) >= now - day);
    const uptime = (hs) => hs.length ? Math.round(hs.filter((h) => h.up).length / hs.length * 1000) / 10 : null;
    const series = [];
    for (let i = days - 1; i >= 0; i--) {
      const a = now - (i + 1) * day, b = now - i * day, r = rows.filter((x) => { const t = Date.parse(x.at); return t >= a && t < b; }), hh = health.filter((x) => { const t = Date.parse(x.at); return t >= a && t < b; });
      series.push({ day: new Date(b - 1).toISOString().slice(0, 10), replies: r.length, tokPerSec: avg(r.map((x) => x.tokPerSec)), uptime: uptime(hh) });
    }
    const by = {}; for (const r of rows) by[r.who] = (by[r.who] ?? 0) + 1;
    const lastHealth = health.at(-1) ?? null;
    return { days, replies: { day: last24.length, week: rows.length, byWho: by }, errors: { day: last24.filter((r) => !r.ok).length, week: rows.filter((r) => !r.ok).length },
      tokPerSec: { avg: avg(rows.map((r) => r.tokPerSec)), p50: q(rows.map((r) => r.tokPerSec), .5), last: rows.at(-1)?.tokPerSec ?? null },
      firstTokenMs: { p50: q(rows.map((r) => r.firstTokenMs), .5), p90: q(rows.map((r) => r.firstTokenMs), .9) },
      uptime: { day: uptime(h24), week: uptime(health), checks: health.length }, vram: { last: rows.at(-1)?.vram ?? lastHealth?.vram ?? null, avg: avg(rows.map((r) => r.vram)) },
      model: rows.at(-1)?.model ?? lastHealth?.loaded ?? null, lastSeenUp: [...health].reverse().find((h) => h.up)?.at ?? null, up: lastHealth?.up ?? null, series };
  }
  async function updateSessions(m, update) {
    const index = dir(m, "sessions.json");
    const job = (indexWrites.get(index) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const list = update(await readJson(index, []));
      await writeJson(index, list);
      return list;
    });
    indexWrites.set(index, job);
    try { return await job; }
    finally { if (indexWrites.get(index) === job) indexWrites.delete(index); }
  }

  async function chat(req, res, m) {
    const { prompt, sessionId: given } = await readBody(req);
    const text = String(prompt ?? "").trim().slice(0, 20_000);
    if (!text) return json(res, 400, { error: "Type a message first." });
    // Typed book commands (approve T-xxxxxx, my book) are answered here, never by the model; identity = this login.
    const who = m.login === "owner" ? "owner" : m.book;
    // Then the member's own lane automations (lane.json, their account only): a match replies without the model.
    {
      const answer = (who ? await bookCommand(text, who) : null) || (m.lane ? automationFor(m.lane, text)?.reply || null : null);
      if (answer) {
        const sid = UUID.test(given ?? "") ? given : randomUUID();
        res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
        for (const ev of [{ type: "local_run", runId: randomUUID() }, { type: "system", session_id: sid }, { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: answer } } }, { type: "result", result: answer, duration_ms: 0 }]) res.write(JSON.stringify(ev) + "\n");
        const f = dir(m, "chats", sid + ".json"), c = await readJson(f, { messages: [] }), now = new Date().toISOString();
        c.messages.push({ role: "user", text, at: now }, { role: "assistant", text: answer, at: now }); await writeJson(f, c);
        await updateSessions(m, (saved) => [{ id: sid, title: saved.find((x) => x.id === sid)?.title ?? text.slice(0, 60), custom: false, updatedAt: now }, ...saved.filter((x) => x.id !== sid)].slice(0, 100));
        return res.end();
      }
    }
    if (!m.ollama) return json(res, 503, { error: "Your AI isn't set up yet." });
    const sessionId = UUID.test(given ?? "") ? given : randomUUID(), runId = randomUUID();
    const chatFile = dir(m, "chats", sessionId + ".json");
    const convo = await readJson(chatFile, { messages: [] });
    if (runs.has(runKey(m, sessionId))) return json(res, 409, { error: "Still answering the last message." });
    const ctrl = new AbortController(); runs.set(runKey(m, runId), ctrl); runs.set(runKey(m, sessionId), ctrl);
    const live = { scope: m.slug, id: sessionId, title: text.replace(/\s+/g, " ").slice(0, 60), custom: false, updatedAt: new Date().toISOString(), user: text, partial: "", steps: [] };
    activeSessions.set(runKey(m, sessionId), live);
    // A viewer leaving (app backgrounded, network blip) does NOT stop the answer: it keeps going and is saved;
    // the reopened app follows it through /history like a Claude run. Only Stop ends it early.
    busy(+1);
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
    const send = (ev) => !res.destroyed && !res.writableEnded && res.write(JSON.stringify(ev) + "\n");
    send({ type: "local_run", runId }); send({ type: "system", session_id: sessionId });
    const started = Date.now(), filter = thinkFilter();
    let answer = "", error = null, firstAt = null, done = null, route = { model: m.model, numCtx: null, tier: "fast", why: "" }; const steps = [];
    try {
      // Model split (llm-router.mjs): the fast model by default, the deep one (members.json "_owner".deep) for messages that need thought;
      // the deep model also gets a longer memory of the conversation. Context window sized to each request.
      const tier0 = pickModel({ cfg: m, text }).tier, ask = stripRouteTag(text) || text;
      const history = convo.messages.filter((x) => x.role === "user" || x.role === "assistant").slice(tier0 === "deep" ? -40 : -20).map(({ role, text }) => ({ role, content: text }));
      const tools = m.tools && localTools ? localTools : m.book ? withHunter(bookTools(m.book), m.book) : null;
      if (m.book && memberClaude && m.engine !== "ollama") {
        // Members' "Claude" is real Claude (lightest model, their own tools, their weekly allowance), not the local model.
        route = { model: "claude-haiku", numCtx: null, tier: "claude", why: "member" };
        const transcript = history.map((x) => `${x.role === "user" ? m.name || "Member" : "Claude"}: ${x.content}`).join("\n").slice(-12000);
        const out = String(await memberClaude({ question: ask, transcript, asker: { role: "member", name: m.name || m.book, book: m.book, ...(lanes ? { workspace: await lanes.ensure(m.slug) } : {}) }, people: [], signal: ctrl.signal }) ?? "").trim() || "(no answer)";
        firstAt = Date.now(); answer = out; live.partial = out;
        for (const piece of out.match(/[\s\S]{1,48}/g) ?? []) send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } });
      } else if (tools) {
        // Owner only: up to 6 rounds of tool calls, each tool run here on the laptop; the final answer is sent as text.
        // While Kalshi is in play the owner's model sees the live digest (<=900 chars) without spending a tool call.
        const kl = m.slug === "_owner-local" ? readLive(dataDir) : null;
        const facts = m.book ? "\n\n" + MEMBER_FACTS(m.name, await huntState(m.book)) : "";
        const msgs = [{ role: "system", content: (m.system || SYSTEM(m.name)) + facts + "\n\n" + TOOL_GUIDE_TEXT() + (kl ? `\n\nKalshi live (auto-updated, ${Math.round((Date.now() - Date.parse(kl.at)) / 1000)}s old):\n${kl.digest}` : "") }, ...history, { role: "user", content: ask }];
        route = pickModel({ cfg: m, text, messages: msgs, toolDefs: tools.defs, purpose: "tools" });
        for (let round = 0; round < 6; round++) {
          const r = await fetchImpl(`${m.ollama}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, signal: ctrl.signal,
            body: JSON.stringify({ model: route.model, stream: false, think: false, tools: tools.defs, messages: msgs, options: { num_ctx: route.numCtx } }) });
          if (!r.ok) throw new Error(`Your AI answered ${r.status}. Is Ollama running with ${route.model}?`);
          const d = await r.json(); if (d.error) throw new Error(String(d.error));
          const calls = round < 5 ? d.message?.tool_calls ?? [] : [];
          if (!calls.length) {
            done = d; const out = filter(d.message?.content ?? "", true).trim() || "(no answer)";
            firstAt = Date.now(); answer = out; live.partial = out;
            for (const piece of out.match(/[\s\S]{1,48}/g) ?? []) send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } });
            break;
          }
          msgs.push({ role: "assistant", content: d.message?.content ?? "", tool_calls: calls });
          for (const c of calls) {
            const id = randomUUID(), name = String(c.function?.name ?? ""), input = c.function?.arguments ?? {};
            send({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
            const result = await tools.call(name, input);
            send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: result.startsWith("Tool error") }] } });
            steps.push({ role: "tool", name, input, ok: !result.startsWith("Tool error") }); live.steps = steps;
            msgs.push({ role: "tool", content: result, tool_name: name });
          }
        }
        if (!answer) throw new Error("Your AI didn't finish. Try asking more simply.");
      } else {
      const plain = [{ role: "system", content: m.system || SYSTEM(m.name) }, ...history, { role: "user", content: ask }];
      route = pickModel({ cfg: m, text, messages: plain });
      const r = await fetchImpl(`${m.ollama}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, signal: ctrl.signal,
        body: JSON.stringify({ model: route.model, stream: true, think: false, messages: plain, options: { num_ctx: route.numCtx } }) });
      if (!r.ok) throw new Error(`Your AI answered ${r.status}. Is Ollama running with ${route.model}?`);
      const dec = new TextDecoder(); let buf = "", completed = false;
      const line = (text) => {
        if (!text.trim()) return;
        const ev = JSON.parse(text); if (ev.error) throw new Error(String(ev.error));
        const piece = filter(ev.message?.content ?? "", ev.done === true);
        if (ev.done === true) done = ev;
        if (piece) { if (!firstAt) firstAt = Date.now(); answer += piece; live.partial = answer; send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } }); }
        if (ev.done === true) completed = true;
      };
      for await (const c of r.body) {
        buf += dec.decode(c, { stream: true }); let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          line(buf.slice(0, i)); buf = buf.slice(i + 1);
        }
      }
      buf += dec.decode();
      if (buf.trim()) line(buf); // The final NDJSON record need not have a trailing newline.
      if (!completed) throw new Error("Your AI stopped before finishing the reply. Please try again.");
      }
    } catch (e) { error = e.name === "AbortError" ? "Stopped." : /fetch failed|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/i.test(String(e.cause?.code ?? e.message)) ? "Can't reach your AI. Is your PC on, with Ollama running?" : e.message; }
    try {
      const now = new Date().toISOString();
      convo.messages.push({ role: "user", text, at: now }, ...steps.map((x) => ({ ...x, at: now })), ...(answer ? [{ role: "assistant", text: answer, at: now }] : []));
      await writeJson(chatFile, convo);
      await updateSessions(m, (saved) => {
        const prev = saved.find((s) => s.id === sessionId), list = saved.filter((s) => s.id !== sessionId);
        list.unshift({ id: sessionId, title: prev?.title ?? text.replace(/\s+/g, " ").slice(0, 60), custom: prev?.custom ?? false, updatedAt: now });
        return list.slice(0, 100);
      });
      if (m.book && (error || REFUSAL.test(answer))) { const issue = { who: m.name || m.book, agent: route.tier === "claude" ? "Claude" : "Local AI", asked: text, got: String(error || answer) }; try { onIssue ? onIssue(issue) : peopleChat?.post("system", `🚫 ${issue.who} hit a wall\n**Asked:** ${issue.asked.replace(/\s+/g, " ").slice(0, 240)}\n**Got:** ${issue.got.replace(/\s+/g, " ").slice(0, 300)}`, { kind: "member-issue", visibility: "owner" }); } catch {} }
      if (error) send({ type: "local_error", error });
      send({ type: "result", result: answer, is_error: !!error && !answer, duration_ms: Date.now() - started });
      const ns = 1e9, firstMs = firstAt ? firstAt - started : null, totalMs = Date.now() - started;
      (async () => { const g = error ? null : await gpuShare(m.ollama, route.model); await track(STATS, { who: m.slug, model: route.model, tier: route.tier, why: route.why, numCtx: route.numCtx, ok: !error, error: error ? String(error).slice(0, 120) : null,
        promptTokens: done?.prompt_eval_count ?? null, outTokens: done?.eval_count ?? null,
        tokPerSec: done?.eval_count && done?.eval_duration ? Math.round(done.eval_count / (done.eval_duration / ns) * 10) / 10 : null,
        promptTokPerSec: done?.prompt_eval_count && done?.prompt_eval_duration ? Math.round(done.prompt_eval_count / (done.prompt_eval_duration / ns) * 10) / 10 : null,
        loadMs: done?.load_duration ? Math.round(done.load_duration / 1e6) : null, firstTokenMs: firstMs, totalMs, vram: g?.vram ?? null, ctx: g?.ctx ?? null }); })();
    } finally {
      runs.delete(runKey(m, runId)); runs.delete(runKey(m, sessionId));
      activeSessions.delete(runKey(m, sessionId)); busy(-1);
      res.end();
    }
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
    // The agreement (member-agreement.mjs) comes first: one acceptance per person, shared with their door login by book.
    const agreeKey = m.book ? `book:${m.book}` : `member:${m.slug}`;
    if (agreements) await agreements.ready;
    const unagreed = !!agreements && agreements.needs(agreeKey);
    try {
      if (p === "/local/agreement" && req.method === "GET") return json(res, 200, { needed: unagreed, ...agreementText(ownerName()) }), true;
      if (p === "/local/agreement" && req.method === "POST") {
        if (!agreements) return json(res, 200, { ok: true }), true;
        const b = await readBody(req).catch(() => ({}));
        try { await agreements.accept(agreeKey, { name: m.name, version: b.version, confirms: b.confirms }); return json(res, 200, { ok: true }), true; }
        catch (e) { return json(res, e.status ?? 400, { ok: false, error: e.message }), true; }
      }
      if (unagreed && req.method !== "GET") return json(res, 428, { error: "Read and accept the agreement first.", agreement: true }), true;
      if (p === "/local/status" && req.method === "GET") return json(res, 200, { available: true, version: "member", terminals: [], member: m.name, agreement: { needed: unagreed } }), true;
      if (p === "/local/update-status" && req.method === "GET") return json(res, 200, { state: "current", automaticRefresh: false }), true;
      if (p === "/local/agents/tasks" && req.method === "GET") return json(res, 200, { tasks: [] }), true;
      if (p === "/local/claude" && req.method === "POST") return await chat(req, res, m), true;
      if (p === "/local/claude/sessions" && req.method === "GET") {
        const active = [...activeSessions.values()].filter((s) => s.scope === m.slug);
        const list = await readJson(dir(m, "sessions.json"), []);
        const merged = new Map(list.map((s) => [s.id, s]));
        for (const { scope, ...s } of active) merged.set(s.id, { ...s, ...merged.get(s.id), updatedAt: s.updatedAt });
        const sessions = [...merged.values()].map((s) => ({ ...s, running: runs.has(runKey(m, s.id)) })).sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
        return json(res, 200, { sessions }), true;
      }
      if (p === "/local/claude/history" && req.method === "GET") {
        const id = url.searchParams.get("id") ?? "";
        if (!UUID.test(id)) return json(res, 400, { error: "Bad conversation id." }), true;
        const c = await readJson(dir(m, "chats", id + ".json"), { messages: [] }), live = activeSessions.get(runKey(m, id));
        const saved = c.messages.map(({ role, text, name, input }) => role === "tool" ? { role, name, input } : { role, text });
        const inflight = live ? [{ role: "user", text: live.user }, ...live.steps.map(({ name, input }) => ({ role: "tool", name, input })), ...(live.partial ? [{ role: "assistant", text: live.partial }] : [])] : [];
        return json(res, 200, { messages: [...saved, ...inflight], running: runs.has(runKey(m, id)) }), true;
      }
      if (p === "/local/claude/stop" && req.method === "POST") { const { runId, sessionId } = await readBody(req); (runs.get(runKey(m, runId)) ?? runs.get(runKey(m, sessionId)))?.abort(); return json(res, 200, { ok: true }), true; }
      if (p === "/local/claude/rename" && req.method === "POST") {
        const { id, title } = await readBody(req), clean = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        if (!UUID.test(id ?? "") || !clean) return json(res, 400, { error: "Give it a name." }), true;
        await updateSessions(m, (list) => {
          const s = list.find((x) => x.id === id);
          if (!s) throw Object.assign(new Error("Conversation not found."), { status: 404 });
          Object.assign(s, { title: clean, custom: true });
          return list;
        });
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
      if (lanes && p.startsWith("/local/lanes") && !p.startsWith("/local/lanes/admin") && !unagreed) return await lanes.handle(req, res, m, { readBody, json });
      if (p.startsWith("/local/people") && m.book && peopleChat) { await beforePeople(); return peopleChat.handle(req, res, m.book); } // live chat with the owner
      return json(res, 403, { error: "Not available in your space." }), true;
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); else res.end(); return true; }
  }

  /** The owner's "Local" chat: the same engine at /local/ollama*, on members.json "_owner" ({ ollama, model }). Call only after the owner check. */
  async function ownerHandle(req, res) {
    const url = new URL(req.url, "http://x");
    if (!url.pathname.startsWith("/local/ollama")) return false;
    const o = (await load())["_owner"] ?? {};
    const me = { tools: true, login: "owner", slug: "_owner-local", name: "", ollama: String(o.ollama ?? "").replace(/\/$/, ""), model: String(o.model ?? "qwen3.5:4b"), deep: typeof o.deep === "string" && o.deep ? o.deep : null, fastCtx: o.fastCtx, deepCtx: o.deepCtx, system: typeof o.system === "string" ? o.system : "" };
    const sub = url.pathname.slice("/local/ollama".length);
    if (sub === "/stats" && req.method === "GET") return json(res, 200, await stats({ days: Math.min(30, Math.max(1, Number(url.searchParams.get("days")) || 7)) })), true;
    if (!["", "/sessions", "/history", "/stop", "/rename", "/brief"].includes(sub)) return json(res, 404, { error: "Not found." }), true;
    req.url = "/local/claude" + sub + url.search;
    return handle(req, res, me);
  }

  /** Kalshi live wake: one short headless owner Local AI turn in a dedicated "Kalshi live" chat. Sized for a 4k-context model:
   *  tiny system prompt, the <=900-char digest, last 4 messages, 4 small tools, 3 rounds. Returns "busy" if the owner is mid-chat. */
  // Never give the 4B Local AI wake the global kill switch (kalshi_stop): truncated tickers caused false halts.
  const WAKE_TOOLS = ["kalshi_live", "kalshi_market", "kalshi_rules"];
  const ACT_TOOLS = [...WAKE_TOOLS, "kalshi_buy", "kalshi_sell", "kalshi_cancel"];
  const wakeActs = async () => { try { return JSON.parse(await readFile(kalshiRules, "utf8")).wakeActs === true; } catch { return false; } };
  async function ownerWake({ digest = "", events = [] } = {}) {
    if (!localTools) return null;
    if ([...activeSessions.keys()].some((k) => k.startsWith("_owner-local"))) return "busy";
    const o = (await load())["_owner"] ?? {}; if (!o.ollama) return null;
    const m = { slug: "_owner-local", login: "owner", ollama: String(o.ollama).replace(/\/$/, ""), model: String(o.model ?? "qwen3.5:4b") };
    const idFile = join(dataDir, "kalshi-live-session.json"); let sid = (await readJson(idFile, {})).id;
    if (!UUID.test(sid ?? "")) { sid = randomUUID(); await writeJson(idFile, { id: sid }); }
    const chatFile = dir(m, "chats", sid + ".json"), convo = await readJson(chatFile, { messages: [] });
    const history = convo.messages.filter((x) => x.role === "user" || x.role === "assistant").slice(-4).map(({ role, text }) => ({ role, content: String(text).slice(0, 600) }));
    const what = events.map((e) => "- " + e.text).join("\n").slice(0, 700);
    const acts = await wakeActs(), tools = acts ? ACT_TOOLS : WAKE_TOOLS;
    const system = acts ? "You are the owner's Kalshi co-pilot with authority to act in their live account (owner rules: wakeActs). In 1-3 short sentences say what changed and what you did. Act only when the update clearly calls for it (protect a position moving against them, cancel a stale resting order, take a clear profit before close); otherwise do nothing. To trade, call kalshi_buy/kalshi_sell with confirm=true at a real bid/ask from the digest or kalshi_market. Do not open new bets here: kalshi_buy only to add to a position when you can state prob and why from facts you have. Never invent prices." : "You are the owner's Kalshi co-pilot watching their live account. Reply in 1-3 short sentences: what changed, what it means for them, and any risk (closing soon, moving against them, cash). Do not place, sell or cancel orders here; if action looks needed, say so plainly and the owner decides in chat. Use a tool only if the digest lacks something. Never invent prices.";
    const defs = localTools.defs.filter((d) => tools.includes(d.function.name)), msgs = [{ role: "system", content: system }, ...history, { role: "user", content: `Kalshi update:\n${what}\n\nNow:\n${digest}` }];
    const ctrl = new AbortController(), key = runKey(m, sid); runs.set(key, ctrl); busy(+1);
    const timeout = setTimeout(() => ctrl.abort(), 90_000); let answer = "";
    try {
      for (let round = 0, max = acts ? 5 : 3; round < max && !answer; round++) {
        const r = await fetchImpl(`${m.ollama}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, signal: ctrl.signal, body: JSON.stringify({ model: m.model, stream: false, think: false, tools: defs, messages: msgs, options: { num_predict: 160, num_ctx: pickModel({ cfg: o, messages: msgs, toolDefs: defs, purpose: "wake", replyTokens: 200 }).numCtx } }) });
        if (!r.ok) return null; const d = await r.json(); if (d.error) return null;
        const calls = round < max - 1 ? (d.message?.tool_calls ?? []).filter((c) => tools.includes(c.function?.name)) : [];
        if (!calls.length) { answer = thinkFilter()(d.message?.content ?? "", true).trim(); break; }
        msgs.push({ role: "assistant", content: d.message?.content ?? "", tool_calls: calls });
        for (const c of calls) msgs.push({ role: "tool", content: (await localTools.call(c.function.name, c.function.arguments ?? {})).slice(0, 1200), tool_name: c.function.name });
      }
    } catch { return null; }
    finally { clearTimeout(timeout); runs.delete(key); busy(-1); }
    const now = new Date().toISOString();
    convo.messages.push({ role: "user", text: "Kalshi update:\n" + what, at: now }, ...(answer ? [{ role: "assistant", text: answer, at: now }] : []));
    convo.messages = convo.messages.slice(-200); await writeJson(chatFile, convo);
    await updateSessions(m, (saved) => [{ id: sid, title: "Kalshi live", custom: true, updatedAt: now }, ...saved.filter((s) => s.id !== sid)].slice(0, 100));
    return answer || null;
  }

  /** Post a note into a member's own "Kalshi" chat (hunter results, fills, exits), found by their book. */
  const noteIds = new Map();
  async function notifyBook(book, text) {
    const all = await load(), login = Object.keys(all).find((l) => all[l]?.book === book);
    if (!login) return false;
    const m = { login, slug: slugOf(login), name: String(all[login].name ?? login.split("@")[0]), book };
    const idFile = dir(m, "kalshi-notes-session.json"); let sid = noteIds.get(book) ?? (await readJson(idFile, {})).id;
    if (!sid) { sid = randomUUID(); await writeJson(idFile, { id: sid }); } noteIds.set(book, sid);
    const chatFile = dir(m, "chats", sid + ".json"), convo = await readJson(chatFile, { messages: [] }), now = new Date().toISOString();
    convo.messages.push({ role: "assistant", text: String(text).slice(0, 2000), at: now }); convo.messages = convo.messages.slice(-300);
    await writeJson(chatFile, convo);
    await updateSessions(m, (saved) => [{ id: sid, title: "Kalshi", custom: true, updatedAt: now }, ...saved.filter((x) => x.id !== sid)].slice(0, 100));
    return true;
  }

  return { memberOf, handle, ownerHandle, load, stats, probe, startTracking, ownerWake, notifyBook };
}
