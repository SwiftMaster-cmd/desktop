// Co-op: pair a second person's device with a 4-digit code, then share live "rooms" (games, lists)
// between both screens. Guests only ever reach /coop/*; everything else on the Desktop stays owner-only.
//
// Owner = a request with no Tailscale identity (local) or the owner's Tailscale login.
// Guest = any other Tailscale login, and only with a paired device key.
import { readFile, writeFile, rename } from "node:fs/promises";
import { randomBytes, randomInt, createHash, timingSafeEqual } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CODE_TTL = 5 * 60_000, CODE_TRIES = 5, ROOM_MAX = 200_000;

export function createCoop({ dataDir, ownerLogin }) {
  const file = join(dataDir, "coop.json");
  let db = { devices: [], rooms: {} }, code = null, failures = [];
  const ready = readFile(file, "utf8").then((t) => { db = { devices: [], rooms: {}, ...JSON.parse(t) }; }).catch(() => {});
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(async () => { const tmp = file + ".tmp"; await writeFile(tmp, JSON.stringify(db)); await rename(tmp, file); }).catch((e) => console.error("coop save", e)));
  const hash = (k) => createHash("sha256").update(k).digest();
  const listeners = new Map(); // room -> Set(res)
  const presence = new Map(); // device id -> {kind, visible, seen}
  const members = new Map(); // room -> Map(device id -> {id, kind, role, visible, seen})
  const memberList = (room) => [...(members.get(room)?.values() ?? [])].map((m) => ({ ...m, ageMs: Date.now() - m.seen }));
  const pushMembers = (room) => { const msg = `data: ${JSON.stringify({ room, type: "members", members: memberList(room) })}\n\n`; for (const res of listeners.get(room) ?? []) res.write(msg); };
  setInterval(() => { const now = Date.now(); for (const [room, map] of members) { let changed = false; for (const [id, m] of map) if (now - m.seen > 10_000) { map.delete(id); changed = true; } if (changed) pushMembers(room); } }, 3000).unref?.();

  const login = (req) => String(req.headers["tailscale-user-login"] ?? "").trim().toLowerCase();
  // Without a known owner login, every Tailscale user counts as owner (the old behaviour) and pairing stays local-only.
  // A proxied (Tailscale Serve) request always carries the visitor's login; one without it is never the owner.
  const isOwner = (req) => { const l = login(req); if (!l) return !req.headers["x-forwarded-for"] || !ownerLogin; return !ownerLogin || l === ownerLogin; };
  const deviceFor = (req) => {
    const key = String(req.headers["x-coop-key"] ?? new URL(req.url, "http://x").searchParams.get("key") ?? "");
    if (key.length < 20) return null; const h = hash(key);
    return db.devices.find((d) => { const b = Buffer.from(d.keyHash, "hex"); return b.length === h.length && timingSafeEqual(b, h); }) ?? null;
  };
  // Each of the owner's devices is its own player (so you can play yourself across phone and laptop).
  const ownerDevice = (req) => {
    const id = String(req.headers["x-coop-device"] ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 12);
    const ua = String(req.headers["user-agent"] ?? ""), kind = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Laptop" : "Device";
    return { role: "owner", name: `You · ${kind}`, id: id ? "owner-" + id : "owner" };
  };
  const who = (req) => { if (isOwner(req)) return ownerDevice(req); const d = deviceFor(req); return d ? { role: "guest", name: d.name, id: d.id } : null; };

  const send = (res, status, body) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  const body = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > ROOM_MAX) throw new Error("too large"); } return s ? JSON.parse(s) : {}; };
  const push = (room) => { const r = db.rooms[room]; const msg = `data: ${JSON.stringify({ room, v: r.v, state: r.state, by: r.by })}\n\n`; for (const res of listeners.get(room) ?? []) res.write(msg); };

  /** Mint a single-use pairing code (owner). Also used by Claude when the owner asks for a share code. */
  function invite() { code = { code: String(randomInt(0, 10000)).padStart(4, "0"), expires: Date.now() + CODE_TTL, tries: 0 }; return { code: code.code, expiresInSec: CODE_TTL / 1000 }; }

  async function handle(req, res) {
    const url = new URL(req.url, "http://x"), path = url.pathname;
    if (!path.startsWith("/coop")) return false;
    await ready;
    if (path === "/coop" || path === "/coop/") {
      const html = await readFile(join(here, "coop", "index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(html); return true;
    }
    try {
      if (path === "/coop/api/me" && req.method === "GET") { const w = who(req); return send(res, 200, w ? { ...w, paired: db.devices.length } : { role: "none" }), true; }
      if (path === "/coop/api/invite" && req.method === "POST") { if (!isOwner(req)) return send(res, 403, { error: "owner only" }), true; return send(res, 200, invite()), true; }
      if (path === "/coop/api/pair" && req.method === "POST") {
        const now = Date.now(); failures = failures.filter((t) => now - t < 60_000);
        if (failures.length >= 20) return send(res, 429, { error: "Too many tries. Wait a minute." }), true;
        const b = await body(req), ok = code && now < code.expires && code.tries < CODE_TRIES && String(b.code ?? "").trim() === code.code;
        if (!ok) { if (code) code.tries++; failures.push(now); return send(res, 401, { error: code && now < code.expires && code.tries < CODE_TRIES ? "Wrong code" : "Code expired. Ask for a new one." }), true; }
        code = null;
        const key = randomBytes(24).toString("base64url"), id = randomBytes(6).toString("hex");
        db.devices.push({ id, name: String(b.name || "Guest").slice(0, 30), keyHash: hash(key).toString("hex"), login: login(req) || null, pairedAt: new Date().toISOString() });
        await save(); return send(res, 200, { key, id }), true;
      }
      if (path === "/coop/api/devices") {
        if (!isOwner(req)) return send(res, 403, { error: "owner only" }), true;
        if (req.method === "GET") return send(res, 200, db.devices.map(({ keyHash, ...d }) => d)), true;
        if (req.method === "DELETE") { const id = url.searchParams.get("id"); db.devices = db.devices.filter((d) => d.id !== id); await save(); return send(res, 200, { ok: true }), true; }
      }
      if (path === "/coop/api/presence") {
        const w = who(req); if (!w) return send(res, 401, { error: "Pair this device first" }), true;
        if (req.method === "POST") { const b = await body(req); presence.set(w.id, { id: w.id, role: w.role, name: w.name, kind: String(b.kind || "device").slice(0, 12), visible: !!b.visible, page: String(b.page || "").slice(0, 20), seen: Date.now() }); return send(res, 200, { ok: true }), true; }
        const now = Date.now(); for (const [k, d] of presence) if (now - d.seen > 45_000) presence.delete(k);
        return send(res, 200, { you: w.id, devices: [...presence.values()].map((d) => ({ ...d, ageSec: Math.round((now - d.seen) / 1000) })) }), true;
      }
      const pm = /^\/coop\/api\/room\/([a-z0-9-]{1,40})\/presence$/.exec(path);
      if (pm && req.method === "POST") {
        const w = who(req); if (!w) return send(res, 401, { error: "Pair this device first" }), true;
        const room = pm[1], b = await body(req), map = members.get(room) ?? new Map(); members.set(room, map);
        const before = JSON.stringify(map.get(w.id) && { ...map.get(w.id), seen: 0 });
        if (b.leave) map.delete(w.id); else map.set(w.id, { id: w.id, name: w.name, kind: String(b.kind || "device").slice(0, 12), role: b.role ? String(b.role).slice(0, 20) : null, visible: !!b.visible, seen: Date.now() });
        if (b.leave || before !== JSON.stringify(map.get(w.id) && { ...map.get(w.id), seen: 0 })) pushMembers(room);
        return send(res, 200, { members: memberList(room) }), true;
      }
      const m = /^\/coop\/api\/room\/([a-z0-9-]{1,40})(\/events)?$/.exec(path);
      if (m) {
        const w = who(req); if (!w) return send(res, 401, { error: "Pair this device first" }), true;
        const room = m[1]; db.rooms[room] ??= { v: 0, state: {}, by: null };
        if (m[2]) {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
          res.write(`data: ${JSON.stringify({ room, ...db.rooms[room] })}\n\n`);
          res.write(`data: ${JSON.stringify({ room, type: "members", members: memberList(room) })}\n\n`);
          const set = listeners.get(room) ?? new Set(); set.add(res); listeners.set(room, set);
          const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
          req.on("close", () => { clearInterval(ping); set.delete(res); });
          return true;
        }
        if (req.method === "GET") return send(res, 200, { room, ...db.rooms[room], you: w }), true;
        if (req.method === "POST") {
          const b = await body(req), r = db.rooms[room];
          if (b.v != null && b.v !== r.v) return send(res, 409, { error: "stale", v: r.v, state: r.state }), true;
          r.state = b.reset ? (b.state ?? {}) : { ...r.state, ...(b.state ?? {}) }; r.v++; r.by = w.id;
          await save(); push(room); return send(res, 200, { v: r.v, state: r.state }), true;
        }
      }
      return send(res, 404, { error: "not found" }), true;
    } catch (e) { return send(res, 400, { error: String(e.message || e) }), true; }
  }
  /** Runs before everything else: a non-owner Tailscale user can only ever reach /coop/*. */
  function wall(req, res) {
    if (isOwner(req) || new URL(req.url, "http://x").pathname.startsWith("/coop")) return false;
    res.writeHead(302, { location: "/coop/", "cache-control": "no-store" }); res.end(); return true;
  }
  return { handle, wall, invite };
}
