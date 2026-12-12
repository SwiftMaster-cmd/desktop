// People chat: a live room for the owner and members with a book (e.g. Gabe) — real people, not AI.
// Shows who's online / typing. Messages are kept on the laptop (DATA_DIR/people-chat/room.jsonl).
// When someone writes an approval with a code ("approve T-3f9a21", "I approve t-3f9a21") it is applied as THAT
// person (identity = their login) and the room gets a system message with the outcome. "@ai …" asks the Local model,
// which sees the recent conversation and answers in the room. The AI never approves anything.
import { readFile, appendFile, mkdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";

const json = (res, status, v) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(v)); };
const readBody = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 20_000) throw Object.assign(new Error("Too long."), { status: 413 }); } return s ? JSON.parse(s) : {}; };
export const BOTS = new Set(["system", "ai", "claude", "codex"]);
const LABEL = { ai: "Local AI", claude: "Claude", codex: "Codex" };
/** "@claude hi" → once · "@claude! hi" → stays in the conversation · "@claude!!" → leaves. */
export const agentTag = (text) => { const m = /^@(ai|claude|codex)(!{1,2})?(?=$|[\s:,.?])[:,]?\s*/i.exec(String(text)); return m ? { id: m[1].toLowerCase(), mode: m[2] === "!!" ? "stop" : m[2] === "!" ? "stay" : "once", rest: String(text).slice(m[0].length).trim() } : null; };
export const levelCode = (text) => { const m = String(text).match(/\bapprov\w*\b[^\n]*?\b(l-[0-9a-f]{6})\b/i); return m ? m[1].toUpperCase() : null; };
export const LEVEL_MARK = "[[LEVEL_UP]]";
export const approvalCode = (text) => { const m = String(text).match(/\bapprov\w*\b[^\n]*?\b(t-?[0-9a-f]{6})\b/i); return m ? m[1] : null; };

export function createPeopleChat({ dataDir, file: roomFile = null, names = { owner: "Owner", gabe: "Gabe" }, bookCommand, askAI = null, agents = null, askerFor = (who) => ({ role: who === "owner" ? "owner" : "member", book: who, name: names[who] ?? who }), maxAgentPerHour = 30, levelUp = null, approveLevel = null, now = () => Date.now() }) {
  // levelUp(who) → system text: a guest asked for more access (typed "level up", or an agent heard it). approveLevel(code, who) → text.
  // agents: { ai, claude, codex } → async ({ question, transcript, asker, people }) => reply text. askAI = older single-AI form.
  agents ??= askAI ? { ai: (c) => askAI({ question: c.question, transcript: c.transcript, asker: c.asker.name }) } : {};
  const file = roomFile ?? join(dataDir, "people-chat", "room.jsonl"), dir = dirname(file); // guest threads pass their own file
  const presence = new Map(); // who -> { at, typing }
  const listeners = new Set();
  let cache = null, state = null, agentRuns = [];
  const stateFile = file.replace(/\.jsonl$/, "") + ".state.json";
  const loadState = async () => (state ??= await readFile(stateFile, "utf8").then(JSON.parse).catch(() => ({ sticky: null })));
  const saveState = () => writeFile(stateFile, JSON.stringify(state), { mode: 0o600 }).catch(() => {});
  async function messages() {
    if (cache) return cache;
    try { cache = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { cache = []; }
    return cache;
  }
  const broadcast = (ev) => { const line = `data: ${JSON.stringify(ev)}\n\n`; for (const res of listeners) res.write(line); };
  async function post(from, text, extra = {}) {
    const msg = { id: randomUUID(), from, name: names[from] ?? from, text: String(text).slice(0, 4000), at: new Date(now()).toISOString(), ...extra };
    const list = await messages(); // load first, so the new line isn't read back and counted twice
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await appendFile(file, JSON.stringify(msg) + "\n", { mode: 0o600 });
    list.push(msg); broadcast({ type: "message", message: msg });
    return msg;
  }
  const presenceView = () => Object.fromEntries([...presence].map(([who, p]) => [who, { name: names[who] ?? who, online: now() - p.at < 45_000, typing: p.typing && now() - p.typingAt < 6000, lastSeen: new Date(p.at).toISOString() }]));
  const touch = (who, typing) => { const p = presence.get(who) ?? {}; presence.set(who, { at: now(), typing: !!typing, typingAt: typing ? now() : p.typingAt ?? 0 }); broadcast({ type: "presence", presence: presenceView() }); };

  async function afterMessage(who, msg) {
    const code = approvalCode(msg.text);
    if (code && bookCommand) {
      const outcome = await bookCommand(`approve ${code}`, who).catch((e) => `Couldn't process ${code}: ${e.message}`);
      await post("system", `${names[who] ?? who} approved ${code.toUpperCase()}. ${outcome}`, { kind: "approval", code: code.toUpperCase() });
    }
    if (code || BOTS.has(who)) return;
    const lv = levelCode(msg.text);
    if (lv && approveLevel) { const out = await approveLevel(lv, who).catch((e) => e.message); if (out) await post("system", out, { kind: "level" }); return; }
    if (levelUp && /^\s*(level ?up|upgrade me|more access)\b/i.test(msg.text)) { const out = await levelUp(who, msg.text).catch((e) => e.message); if (out) await post("system", out, { kind: "level" }); return; }
    await loadState();
    const tag = agentTag(msg.text); let id = null, question = msg.text;
    if (tag) {
      if (tag.mode === "stop") { if (state.sticky) { const was = state.sticky; state.sticky = null; await saveState(); await post("system", `${LABEL[was]} left the conversation.`, { kind: "agent" }); } return; }
      if (!agents[tag.id]) return void (await post("system", `${LABEL[tag.id]} isn't available in this chat.`, { kind: "agent" }));
      if (tag.mode === "stay") { state.sticky = tag.id; await saveState(); await post("system", `${LABEL[tag.id]} is in the conversation. No need to tag it. @${tag.id}!! to stop.`, { kind: "agent" }); }
      id = tag.id; question = tag.rest; if (!question) return;
    } else if (state.sticky && agents[state.sticky]) id = state.sticky;
    else return;
    agentRuns = agentRuns.filter((t) => now() - t < 3600e3);
    if (agentRuns.length >= maxAgentPerHour) return void (await post("system", `AI replies are paused in this chat for a bit (${maxAgentPerHour} an hour).`, { kind: "agent" }));
    agentRuns.push(now());
    const all = await messages(), people = [...new Set(Object.entries(names).filter(([k]) => !BOTS.has(k)).map(([, v]) => v))];
    const transcript = all.slice(-25, -1).map((m) => `${m.name}: ${m.text}`).join("\n");
    touch(id, true);
    const reply = await agents[id]({ question, transcript, asker: askerFor(who), people, room: file.split("/").pop().replace(/\.jsonl$/, "") }).catch((e) => `(${LABEL[id]} couldn't answer: ${String(e.message).slice(0, 200)})`);
    presence.delete(id);
    const asked = reply.includes(LEVEL_MARK);
    await post(id, reply.split(LEVEL_MARK).join("").trim() || "I've asked.", { kind: "ai", name: LABEL[id] });
    if (asked && levelUp) { const out = await levelUp(who, question).catch((e) => e.message); if (out) await post("system", out, { kind: "level" }); }
  }

  /** Handles /local/people/* for an already-identified person ("owner" or a member's book name). */
  async function handle(req, res, who) {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    if (!p.startsWith("/local/people")) return false;
    try {
      if (p === "/local/people/history" && req.method === "GET") { touch(who, false); return json(res, 200, { me: who, names, messages: (await messages()).slice(-200), presence: presenceView() }), true; }
      if (p === "/local/people/stream" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write(`data: ${JSON.stringify({ type: "presence", presence: presenceView() })}\n\n`);
        listeners.add(res); touch(who, false);
        const beat = setInterval(() => { res.write(": ping\n\n"); touch(who, presence.get(who)?.typing && now() - presence.get(who).typingAt < 6000); }, 20_000); beat.unref?.();
        req.on("close", () => { clearInterval(beat); listeners.delete(res); });
        return true;
      }
      if (req.method !== "POST") return json(res, 405, { error: "Not allowed." }), true;
      const origin = req.headers.origin, host = req.headers["x-forwarded-host"] ?? req.headers.host;
      try { if (!origin || new URL(origin).host !== host) return json(res, 403, { error: "Cross-site request rejected." }), true; } catch { return json(res, 403, { error: "Cross-site request rejected." }), true; }
      if (p === "/local/people/presence") { const b = await readBody(req); touch(who, b.typing); return json(res, 200, { ok: true }), true; }
      if (p === "/local/people/send") {
        const { text } = await readBody(req), t = String(text ?? "").trim();
        if (!t) return json(res, 400, { error: "Type a message first." }), true;
        touch(who, false);
        const msg = await post(who, t);
        json(res, 200, { ok: true, message: msg });
        afterMessage(who, msg).catch(() => {});
        return true;
      }
      return json(res, 404, { error: "Not found." }), true;
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); return true; }
  }
  return { handle, post, messages, names };
}
