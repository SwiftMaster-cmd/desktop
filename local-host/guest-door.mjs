// Guest door: the public site (Cloudflare tunnel → its own port, so the tunnel can never reach the Desktop app).
//   1. A visitor opens the site and gets a 4-digit number.
//   2. The owner lets that number in (tells Claude, or taps "Let in" in People).
//   3. The visitor types their name and is in: a private chat thread with the owner, shown in the owner's People tab.
//   4. The number stays theirs: typing it on another device signs that device in too (rate-limited, and the owner
//      gets a note in the thread each time a new device signs in).
// Guests reach only their own thread. Owner endpoints live on the main server behind the usual owner checks.
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomInt, createHash, timingSafeEqual } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const KNOCK_TTL = 30 * 60e3, HOUR = 3600e3;
const json = (res, status, v, headers = {}) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }); res.end(JSON.stringify(v)); };
const readBody = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 4000) throw Object.assign(new Error("Too long."), { status: 413 }); } return s ? JSON.parse(s) : {}; };
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const same = (a, b) => { const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex"); return x.length === y.length && timingSafeEqual(x, y); };
const cookieKey = (req) => /(?:^|;\s*)door=([A-Za-z0-9_-]{20,})/.exec(String(req.headers.cookie ?? ""))?.[1] ?? null;
const cleanName = (s) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 30);

export function createGuestDoor({ dataDir, createRoom, ownerName = () => "Owner", now = () => Date.now(), secure = true }) {
  const file = join(dataDir, "guests", "guests.json");
  let db = { guests: [] };
  const ready = readFile(file, "utf8").then((t) => { db = { guests: [], ...JSON.parse(t) }; }).catch(() => {});
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(async () => { await mkdir(dirname(file), { recursive: true, mode: 0o700 }); const tmp = file + ".tmp"; await writeFile(tmp, JSON.stringify(db, null, 1), { mode: 0o600 }); await rename(tmp, file); }));
  const knocks = new Map(); // code -> { ticket, at, ip, approved }
  const hits = { knock: new Map(), fail: new Map(), failAll: [] };
  const rooms = new Map();
  const room = (g) => { if (!rooms.has(g.id)) rooms.set(g.id, createRoom(g)); const r = rooms.get(g.id); r.names.owner = ownerName(); r.names.guest = g.name; return r; };
  const ipOf = (req) => String(req.headers["cf-connecting-ip"] ?? req.socket?.remoteAddress ?? "?");
  const recent = (map, key, win) => { const t = (map.get(key) ?? []).filter((x) => now() - x < win); map.set(key, t); return t; };
  const sweep = () => { for (const [c, k] of knocks) if (now() - k.at > KNOCK_TTL) knocks.delete(c); };
  const taken = (c) => knocks.has(c) || db.guests.some((g) => g.code === c);
  const newCode = () => { for (let i = 0; i < 200; i++) { const c = String(randomInt(0, 10000)).padStart(4, "0"); if (!taken(c)) return c; } throw new Error("No free numbers right now."); };
  const guestFor = (req) => { const k = cookieKey(req); if (!k) return null; const h = sha(k); return db.guests.find((g) => g.keys.some((x) => same(x, h))) ?? null; };
  function issueKey(g, res, body) {
    const key = randomBytes(24).toString("base64url");
    g.keys = [...(g.keys ?? []), sha(key)].slice(-10);
    const cookie = `door=${key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure ? "; Secure" : ""}`;
    return json(res, 200, body, { "set-cookie": cookie });
  }

  /** Everything the public tunnel can reach. Nothing else exists on this port. */
  async function publicHandle(req, res) {
    await ready; sweep();
    const url = new URL(req.url, "http://x"), p = url.pathname;
    try {
      if (req.method === "GET" && (p === "/" || p === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
        return res.end(await readFile(join(here, "door", "index.html"), "utf8"));
      }
      if (req.method === "GET" && p === "/door/people-chat.mjs") { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }); return res.end(await readFile(join(here, "../public/people-chat.mjs"), "utf8")); }
      if (req.method === "GET" && p === "/door/pc.css") { const css = (await readFile(join(here, "../public/style.css"), "utf8")).split("\n").filter((l) => /^\.pc[-{ ,.:\[]/.test(l)).join("\n"); res.writeHead(200, { "content-type": "text/css", "cache-control": "no-store" }); return res.end(css); }
      if (req.method === "GET" && p === "/door/api/me") { const g = guestFor(req); return json(res, 200, g ? { in: true, name: g.name, owner: ownerName() } : { in: false }), true; }
      if (req.method === "POST") { // same-site only (no cross-site form posts)
        const origin = req.headers.origin, host = req.headers["x-forwarded-host"] ?? req.headers.host;
        try { if (!origin || new URL(origin).host !== host) return json(res, 403, { error: "Cross-site request rejected." }); } catch { return json(res, 403, { error: "Cross-site request rejected." }); }
      }
      if (p === "/door/api/knock" && req.method === "POST") {
        const ip = ipOf(req), mine = recent(hits.knock, ip, 10 * 60e3);
        const b = await readBody(req).catch(() => ({}));
        const existing = [...knocks.entries()].find(([, k]) => b.ticket && k.ticket === b.ticket);
        if (existing) return json(res, 200, { code: existing[0], ticket: b.ticket, approved: existing[1].approved });
        if (mine.length >= 5 || knocks.size >= 30) return json(res, 429, { error: "Too many visitors right now. Try again in a few minutes." });
        mine.push(now());
        const code = newCode(), ticket = randomBytes(18).toString("base64url");
        knocks.set(code, { ticket, at: now(), ip, approved: false });
        return json(res, 200, { code, ticket, approved: false });
      }
      if (p === "/door/api/knock" && req.method === "GET") {
        const t = url.searchParams.get("ticket"), hit = [...knocks.entries()].find(([, k]) => k.ticket === t);
        return json(res, 200, hit ? { code: hit[0], approved: hit[1].approved } : { expired: true });
      }
      if (p === "/door/api/join" && req.method === "POST") {
        const b = await readBody(req), hit = [...knocks.entries()].find(([, k]) => k.ticket === b.ticket);
        if (!hit) return json(res, 410, { error: "That number expired. Reload for a new one." });
        if (!hit[1].approved) return json(res, 403, { error: "Not let in yet." });
        const name = cleanName(b.name); if (!name) return json(res, 400, { error: "Type your name." });
        const g = { id: randomBytes(6).toString("hex"), name, code: hit[0], keys: [], joinedAt: new Date(now()).toISOString() };
        knocks.delete(hit[0]); db.guests.push(g);
        await room(g).post("system", `${name} joined.`).catch(() => {});
        const out = issueKey(g, res, { in: true, name, code: g.code, owner: ownerName() }); await save(); return out;
      }
      if (p === "/door/api/login" && req.method === "POST") {
        const ip = ipOf(req), fails = recent(hits.fail, ip, HOUR); hits.failAll = hits.failAll.filter((t) => now() - t < HOUR);
        if (fails.length >= 5 || hits.failAll.length >= 30) return json(res, 429, { error: "Too many tries. Try again later." });
        const b = await readBody(req), code = String(b.code ?? "").replace(/\D/g, "");
        const g = code.length === 4 ? db.guests.find((x) => x.code === code) : null;
        if (!g) { fails.push(now()); hits.failAll.push(now()); return json(res, 401, { error: "That number isn't let in." }); }
        const ua = String(req.headers["user-agent"] ?? ""), kind = /iPhone/.test(ua) ? "an iPhone" : /iPad/.test(ua) ? "an iPad" : /Android/.test(ua) ? "an Android phone" : /Mac/.test(ua) ? "a Mac" : /Windows/.test(ua) ? "a Windows PC" : "a new device";
        await room(g).post("system", `${g.name} signed in on ${kind} with their number.`).catch(() => {});
        const out = issueKey(g, res, { in: true, name: g.name, code: g.code, owner: ownerName() }); await save(); return out;
      }
      if (p === "/door/api/logout" && req.method === "POST") {
        const g = guestFor(req), k = cookieKey(req);
        if (g && k) { const h = sha(k); g.keys = g.keys.filter((x) => !same(x, h)); await save(); }
        return json(res, 200, { ok: true }, { "set-cookie": `door=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}` });
      }
      if (p.startsWith("/door/api/chat/")) {
        const g = guestFor(req); if (!g) return json(res, 401, { error: "Not signed in." });
        req.url = "/local/people/" + p.slice("/door/api/chat/".length);
        if (await room(g).handle(req, res, "guest")) return;
      }
      return json(res, 404, { error: "Not found." });
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); }
  }

  /** Owner-only routes on the main server: /local/door/* and /local/people/*?room=<guest id>. Returns true if handled. */
  async function ownerHandle(req, res) {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    if (p.startsWith("/local/people") && url.searchParams.get("room")) {
      await ready; const g = db.guests.find((x) => x.id === url.searchParams.get("room"));
      if (!g) return json(res, 404, { error: "No such guest." }), true;
      return room(g).handle(req, res, "owner");
    }
    if (!p.startsWith("/local/door")) return false;
    await ready; sweep();
    try {
      if (p === "/local/door/pending" && req.method === "GET") return json(res, 200, { pending: [...knocks.entries()].map(([code, k]) => ({ code, approved: k.approved, waitingSec: Math.round((now() - k.at) / 1000) })) }), true;
      if (p === "/local/door/guests" && req.method === "GET") return json(res, 200, { guests: db.guests.map(({ id, name, code, joinedAt, keys }) => ({ id, name, code, joinedAt, devices: keys.length })) }), true;
      if (p === "/local/door/approve" && req.method === "POST") {
        const code = String((await readBody(req)).code ?? "").replace(/\D/g, ""), k = knocks.get(code);
        if (!k) return json(res, 404, { error: `No visitor is waiting with ${code || "that number"}.` }), true;
        k.approved = true; return json(res, 200, { ok: true, code }), true;
      }
      if (p === "/local/door/guests" && req.method === "DELETE") {
        const id = url.searchParams.get("id"), g = db.guests.find((x) => x.id === id);
        if (!g) return json(res, 404, { error: "No such guest." }), true;
        db.guests = db.guests.filter((x) => x !== g); rooms.delete(id); await save();
        return json(res, 200, { ok: true, removed: g.name }), true;
      }
      return json(res, 404, { error: "Not found." }), true;
    } catch (e) { return json(res, e.status ?? 500, { error: e.message }), true; }
  }
  return { publicHandle, ownerHandle, approve: (code) => { const k = knocks.get(code); if (k) k.approved = true; return !!k; } };
}
