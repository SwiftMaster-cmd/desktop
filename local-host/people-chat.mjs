// People chat: a live room for the owner and members with a book (e.g. Gabe) — real people, not AI.
// Shows who's online / typing. Messages are kept on the laptop (DATA_DIR/people-chat/room.jsonl).
// When someone writes an approval with a code ("approve T-3f9a21", "I approve t-3f9a21") it is applied as THAT
// person (identity = their login) and the room gets a system message with the outcome. "@ai …" asks the Local model,
// which sees the recent conversation and answers in the room. The AI never approves anything.
import { readFile, appendFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";

const json = (res, status, v) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(v)); };
const readBody = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 20_000) throw Object.assign(new Error("Too long."), { status: 413 }); } return s ? JSON.parse(s) : {}; };
export const approvalCode = (text) => { const m = String(text).match(/\bapprov\w*\b[^\n]*?\b(t-?[0-9a-f]{6})\b/i); return m ? m[1] : null; };

export function createPeopleChat({ dataDir, file: roomFile = null, names = { owner: "Owner", gabe: "Gabe" }, bookCommand, askAI = null, now = () => Date.now() }) {
  const file = roomFile ?? join(dataDir, "people-chat", "room.jsonl"), dir = dirname(file); // guest threads pass their own file
  const presence = new Map(); // who -> { at, typing }
  const listeners = new Set();
  let cache = null;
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
    if (/^@ai\b/i.test(msg.text) && askAI) {
      const recent = (await messages()).slice(-20).map((m) => `${m.name}: ${m.text}`).join("\n");
      const reply = await askAI({ question: msg.text.replace(/^@ai\b[:,]?\s*/i, ""), transcript: recent, asker: names[who] ?? who }).catch((e) => `(AI unavailable: ${e.message})`);
      await post("ai", reply, { kind: "ai" });
    }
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
