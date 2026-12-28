// Nintendo play activity (owner, Dec 27): read-only connector for the unofficial Nintendo Store / Switch app play-history API (znej).
// Auth follows the app: PKCE sign-in in a browser -> session_token_code (in the npf...://auth# redirect) -> long-lived session token ->
// 15-minute access token per sync. Reference: github.com/robtme/nintendo-go. Not the NSO friends API.
// Secrets (session token, pending PKCE verifier) are AES-256-GCM encrypted on disk with a key kept in ~/Vault; they never leave this module:
// not in responses, logs, Discord, git or the page. Only one Nintendo endpoint is ever read: GET /api/v2.0/users/me/play_histories.
import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename, unlink, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const NINTENDO = {
  clientId: "5c38e31cd085304b",
  redirectUri: "npf5c38e31cd085304b://auth",
  accounts: "https://accounts.nintendo.com",
  app: "https://app-api.znej.nintendo.com",
  userAgent: "com.nintendo.znej/3.0.3 (iOS/26.0.1)",
  locale: "en-US",
  scope: "openid user user.mii user.email user.links[].id",
};
const HOUR = 3600e3, PENDING_MS = 15 * 60e3;
const b64url = (buf) => Buffer.from(buf).toString("base64url");

export class NintendoAuthError extends Error { constructor(m = "Nintendo sign-in expired or was revoked.") { super(m); this.kind = "auth"; } }
export class NintendoRateLimit extends Error { constructor(retryMs) { super("Nintendo is rate limiting."); this.kind = "rate"; this.retryMs = retryMs; } }
export class NintendoApiError extends Error { constructor(status) { super(`Nintendo answered ${status}.`); this.kind = "api"; this.status = status; } }

// ---- PKCE + callback parsing (pure) ----
export function newLogin({ rand = randomBytes } = {}) {
  const state = b64url(rand(36)), verifier = b64url(rand(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const q = new URLSearchParams({ client_id: NINTENDO.clientId, redirect_uri: NINTENDO.redirectUri, response_type: "session_token_code", scope: NINTENDO.scope,
    session_token_code_challenge: challenge, session_token_code_challenge_method: "S256", state, theme: "login_form" });
  return { url: `${NINTENDO.accounts}/connect/1.0.0/authorize?${q}`, verifier, state };
}
export function parseCallback(raw) {
  const s = String(raw ?? "").trim(); const i = s.indexOf("#"); if (i < 0) return null;
  const f = new URLSearchParams(s.slice(i + 1)); const code = f.get("session_token_code");
  return code ? { code, state: f.get("state") || "" } : null;
}

// ---- normalisation (pure) ----
const iso = (v) => { const t = Date.parse(v ?? ""); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
export function normalize(body) {
  const titles = (Array.isArray(body?.playHistories) ? body.playHistories : []).map((t) => ({
    titleId: String(t.titleId ?? ""), name: String(t.titleName ?? "").slice(0, 200), platform: String(t.platform || t.deviceType || "unknown").slice(0, 40),
    minutes: Math.max(0, Math.round(+t.totalPlayedMinutes || 0)), days: Math.max(0, Math.round(+t.totalPlayedDays || 0)),
    firstPlayed: iso(t.firstPlayedAt), lastPlayed: iso(t.lastPlayedAt), imageUrl: /^https:\/\//.test(t.imageUrl ?? "") ? String(t.imageUrl).slice(0, 500) : null,
  })).filter((t) => t.titleId);
  const daily = [];
  for (const d of Array.isArray(body?.recentPlayHistories) ? body.recentPlayHistories : []) {
    const date = /^\d{4}-\d\d-\d\d/.test(d?.playedDate ?? "") ? d.playedDate.slice(0, 10) : null; if (!date) continue;
    for (const t of Array.isArray(d.dailyPlayHistories) ? d.dailyPlayHistories : []) if (t?.titleId) daily.push({ date, titleId: String(t.titleId), name: String(t.titleName ?? "").slice(0, 200), platform: String(t.platform || "unknown").slice(0, 40), minutes: Math.max(0, Math.round(+t.totalPlayedMinutes || 0)) });
  }
  titles.sort((a, b) => (b.lastPlayed ?? "").localeCompare(a.lastPlayed ?? "") || b.minutes - a.minutes);
  return { titles, daily, updatedAt: iso(body?.lastUpdatedAt) };
}

// ---- encrypted secret box ----
export function secretBox(file, keyFile) {
  const key = async () => {
    try { const k = Buffer.from((await readFile(keyFile, "utf8")).trim(), "base64"); if (k.length === 32) return k; } catch {}
    const k = randomBytes(32); await mkdir(dirname(keyFile), { recursive: true, mode: 0o700 }); await writeFile(keyFile, k.toString("base64") + "\n", { mode: 0o600 }); return k;
  };
  return {
    async read() {
      try { const raw = await readFile(file); const k = await key(); const iv = raw.subarray(0, 12), tag = raw.subarray(12, 28), d = createDecipheriv("aes-256-gcm", k, iv); d.setAuthTag(tag);
        return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8")); } catch { return {}; }
    },
    async write(obj) {
      const k = await key(), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", k, iv), enc = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 }); await writeFile(file + ".new", Buffer.concat([iv, c.getAuthTag(), enc]), { mode: 0o600 }); await rename(file + ".new", file); await chmod(file, 0o600).catch(() => {});
    },
    async clear() { await unlink(file).catch(() => {}); },
  };
}

// ---- Nintendo HTTP (read-only) ----
export function nintendoApi({ fetchImpl = fetch, base = NINTENDO, timeoutMs = 15e3 } = {}) {
  const call = async (url, init = {}) => {
    let r; try { r = await fetchImpl(url, { ...init, headers: { Accept: "application/json", "User-Agent": base.userAgent, ...(init.headers || {}) }, signal: AbortSignal.timeout(timeoutMs) }); }
    catch { throw new NintendoApiError("network"); }
    const text = await r.text().catch(() => ""); let body = null; try { body = text ? JSON.parse(text) : null; } catch {}
    if (r.status === 429) { const ra = +r.headers.get("retry-after"); throw new NintendoRateLimit(Number.isFinite(ra) && ra > 0 ? ra * 1000 : HOUR); }
    if (r.status === 401 || r.status === 403 || ["invalid_grant", "invalid_request", "unauthorized_client"].includes(body?.error)) throw new NintendoAuthError();
    if (!r.ok) throw new NintendoApiError(r.status);
    return body ?? {};
  };
  return {
    async sessionToken(code, verifier) {
      const b = await call(`${base.accounts}/connect/1.0.0/api/session_token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: base.clientId, session_token_code: code, session_token_code_verifier: verifier }).toString() });
      if (!b.session_token) throw new NintendoAuthError("Nintendo returned no session token."); return b.session_token;
    },
    async accessToken(sessionToken) {
      const b = await call(`${base.accounts}/connect/1.0.0/api/token`, { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ client_id: base.clientId, session_token: sessionToken, grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer-session-token" }) });
      if (!b.access_token) throw new NintendoAuthError("Nintendo returned no access token."); return { access: b.access_token, id: b.id_token || null, expiresAt: Date.now() + (+b.expires_in || 900) * 1000 };
    },
    async playHistory(bearer) { return call(`${base.app}/api/v2.0/users/me/play_histories`, { headers: { Authorization: `Bearer ${bearer}`, "Gentry-Locale": base.locale } }); },
  };
}

// ---- store ----
export function playStore(dbFile) {
  let db = null;
  const open = () => { if (db) return db; db = new DatabaseSync(dbFile);
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS nintendo_titles (title_id TEXT NOT NULL, platform TEXT NOT NULL, name TEXT NOT NULL, total_minutes INTEGER NOT NULL, total_days INTEGER NOT NULL,
        first_played_at TEXT, last_played_at TEXT, image_url TEXT, synced_at TEXT NOT NULL, PRIMARY KEY (title_id, platform));
      CREATE TABLE IF NOT EXISTS nintendo_daily (played_date TEXT NOT NULL, title_id TEXT NOT NULL, platform TEXT NOT NULL, name TEXT NOT NULL, minutes INTEGER NOT NULL, PRIMARY KEY (played_date, title_id, platform));
      CREATE TABLE IF NOT EXISTS nintendo_syncs (at TEXT NOT NULL, ok INTEGER NOT NULL, titles INTEGER, error_kind TEXT);`); return db; };
  return {
    save(n, at = new Date().toISOString()) {
      const d = open(); d.exec("BEGIN");
      try {
        const t = d.prepare(`INSERT INTO nintendo_titles VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(title_id, platform) DO UPDATE SET name=excluded.name, total_minutes=excluded.total_minutes,
          total_days=excluded.total_days, first_played_at=excluded.first_played_at, last_played_at=excluded.last_played_at, image_url=excluded.image_url, synced_at=excluded.synced_at`);
        for (const x of n.titles) t.run(x.titleId, x.platform, x.name, x.minutes, x.days, x.firstPlayed, x.lastPlayed, x.imageUrl, at);
        const dd = d.prepare("INSERT INTO nintendo_daily VALUES (?,?,?,?,?) ON CONFLICT(played_date, title_id, platform) DO UPDATE SET minutes=excluded.minutes, name=excluded.name");
        for (const x of n.daily) dd.run(x.date, x.titleId, x.platform, x.name, x.minutes);
        d.prepare("INSERT INTO nintendo_syncs VALUES (?,?,?,?)").run(at, 1, n.titles.length, null); d.exec("COMMIT");
      } catch (e) { d.exec("ROLLBACK"); throw e; }
    },
    fail(kind, at = new Date().toISOString()) { open().prepare("INSERT INTO nintendo_syncs VALUES (?,?,?,?)").run(at, 0, null, kind); },
    titles() { return open().prepare("SELECT title_id AS titleId, platform, name, total_minutes AS minutes, total_days AS days, first_played_at AS firstPlayed, last_played_at AS lastPlayed, image_url AS imageUrl, synced_at AS syncedAt FROM nintendo_titles ORDER BY last_played_at DESC, total_minutes DESC").all(); },
    daily(days = 14) { return open().prepare("SELECT played_date AS date, title_id AS titleId, platform, name, minutes FROM nintendo_daily WHERE played_date >= date('now', ?) ORDER BY played_date DESC, minutes DESC").all(`-${days} days`); },
    lastSync() { return open().prepare("SELECT at, ok, titles, error_kind AS errorKind FROM nintendo_syncs ORDER BY at DESC LIMIT 1").get() ?? null; },
    close() { db?.close(); db = null; },
  };
}

// ---- connector ----
export function createNintendo({ dataDir, vaultDir = join(homedir(), "Vault"), fetchImpl = fetch, now = () => Date.now(), api = null, accessCheck = () => null, log = () => {} } = {}) {
  const dir = join(dataDir, "nintendo");
  const box = secretBox(join(dir, "credentials.enc"), join(vaultDir, "nintendo-connector.key"));
  const store = playStore(join(dir, "play.sqlite"));
  const nin = api ?? nintendoApi({ fetchImpl });
  let access = null, syncing = null;
  const stateFile = join(dir, "state.json");
  const readState = async () => { try { return JSON.parse(await readFile(stateFile, "utf8")); } catch { return {}; } };
  const writeState = async (s) => { await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(stateFile + ".new", JSON.stringify(s)); await rename(stateFile + ".new", stateFile); };

  // Recent sign-ins are kept (by state) so opening the page twice, or in Safari and the app, never orphans the copied link.
  const livePendings = (sec) => [...(sec.pendings || []), ...(sec.pending ? [sec.pending] : [])].filter((x) => x && now() - x.at <= PENDING_MS);
  async function startLogin() {
    const sec = await box.read(), live = livePendings(sec), last = live.at(-1);
    if (last?.url && now() - last.at < PENDING_MS / 2) return { url: last.url };
    const l = newLogin(); const { pending, ...rest } = sec;
    await box.write({ ...rest, pendings: [...live, { verifier: l.verifier, state: l.state, url: l.url, at: now() }].slice(-5) }); return { url: l.url };
  }
  async function finishLogin(callbackUrl) {
    const cb = parseCallback(callbackUrl); if (!cb) return { ok: false, error: "That link has no sign-in code. Copy the address of the \"Select this account\" button." };
    const sec = await box.read(), live = livePendings(sec);
    if (!live.length) return { ok: false, error: "That sign-in expired. Start again." };
    const p = cb.state ? live.find((x) => x.state === cb.state) : live.at(-1);
    if (!p) return { ok: false, error: "That link belongs to a different sign-in. Start again." };
    let token; try { token = await nin.sessionToken(cb.code, p.verifier); } catch (e) { return { ok: false, error: e.kind === "auth" ? "Nintendo didn't accept that code (it works once and expires fast). Start again." : "Nintendo didn't answer. Try again in a minute." }; }
    await box.write({ sessionToken: token, linkedAt: new Date(now()).toISOString() }); access = null;
    await writeState({ ...(await readState()), needsSignIn: false, backoffUntil: 0, failures: 0 });
    const first = await sync({ force: true }); return { ok: true, sync: first };
  }
  async function disconnect() { await box.clear(); access = null; await writeState({ needsSignIn: true, backoffUntil: 0, failures: 0 }); return { ok: true }; }

  // One sync: session token -> (cached) access token -> play history -> normalise -> save. Errors are recorded by kind only.
  async function sync({ force = false } = {}) {
    if (syncing) return syncing;
    syncing = (async () => {
      const st = await readState(), sec = await box.read();
      if (!sec.sessionToken) return { ok: false, reason: "not-connected" };
      if (!force && st.needsSignIn) return { ok: false, reason: "needs-sign-in" };
      if (!force && (st.backoffUntil ?? 0) > now()) return { ok: false, reason: "backoff", until: st.backoffUntil };
      try {
        if (!access || access.expiresAt - 60e3 < now()) access = await nin.accessToken(sec.sessionToken);
        let body; try { body = await nin.playHistory(access.access); }
        catch (e) { if (e.kind === "auth" && access.id) body = await nin.playHistory(access.id); else throw e; } // the gateway sometimes wants the id token
        const n = normalize(body); store.save(n, new Date(now()).toISOString());
        await writeState({ needsSignIn: false, backoffUntil: 0, failures: 0, lastOkAt: now(), lastRunAt: now() });
        return { ok: true, titles: n.titles.length, days: new Set(n.daily.map((d) => d.date)).size };
      } catch (e) {
        const kind = e.kind || "api", failures = (st.failures ?? 0) + 1; access = null;
        const wait = kind === "rate" ? Math.max(e.retryMs, HOUR) : kind === "auth" ? 0 : Math.min(6 * HOUR, 5 * 60e3 * 2 ** Math.min(6, failures - 1));
        store.fail(kind, new Date(now()).toISOString());
        await writeState({ ...st, needsSignIn: kind === "auth", backoffUntil: kind === "auth" ? 0 : now() + wait, failures, lastRunAt: now(), lastErrorKind: kind });
        log(`nintendo sync failed: ${kind}`); // kind only, never tokens or bodies
        return { ok: false, reason: kind };
      }
    })();
    try { return await syncing; } finally { syncing = null; }
  }
  // Scheduler hook: call often; it syncs at most every 60 minutes (and respects backoff / sign-in state).
  async function tick() { const st = await readState(); if (now() - (st.lastRunAt ?? 0) < HOUR) return null; return sync(); }

  async function status() {
    const sec = await box.read(), st = await readState(), last = store.lastSync();
    return { connected: !!sec.sessionToken, needsSignIn: !!st.needsSignIn || !sec.sessionToken, linkedAt: sec.linkedAt ?? null, lastOkAt: st.lastOkAt ? new Date(st.lastOkAt).toISOString() : null,
      lastErrorKind: st.lastErrorKind && last && !last.ok ? st.lastErrorKind : null, backoffUntil: (st.backoffUntil ?? 0) > now() ? new Date(st.backoffUntil).toISOString() : null, titles: store.titles().length };
  }

  const json = (res, code, v) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(v)); };
  const body = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 16e3) throw new Error("too large"); } try { return JSON.parse(s || "{}"); } catch { return {}; } };
  async function handler(req, res) {
    const u = new URL(req.url, "http://local"); if (!u.pathname.startsWith("/local/nintendo")) return false;
    const denied = accessCheck(req); if (denied) return json(res, 403, { error: denied }), true;
    const p = u.pathname, m = req.method;
    try {
      if (p === "/local/nintendo/setup" && m === "GET") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }); res.end(SETUP_PAGE); return true; }
      if (p === "/local/nintendo/login" && m === "POST") return json(res, 200, await startLogin()), true;
      if (p === "/local/nintendo/callback" && m === "POST") { const r = await finishLogin((await body(req)).url); return json(res, r.ok ? 200 : 400, r), true; }
      if (p === "/local/nintendo/status" && m === "GET") return json(res, 200, await status()), true;
      if (p === "/local/nintendo/play" && m === "GET") return json(res, 200, { ...(await status()), titles: store.titles(), daily: store.daily(Math.min(60, +u.searchParams.get("days") || 14)) }), true;
      if (p === "/local/nintendo/sync" && m === "POST") return json(res, 200, await sync({ force: true })), true;
      if (p === "/local/nintendo/disconnect" && m === "POST") return json(res, 200, await disconnect()), true;
      return json(res, 404, { error: "Not found." }), true;
    } catch { return json(res, 500, { error: "Nintendo connector error." }), true; }
  }
  return Object.assign(handler, { sync, tick, status, startLogin, finishLogin, disconnect, store, close: () => store.close() });
}

const SETUP_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nintendo · connect</title>
<style>:root{color-scheme:dark}body{margin:0;background:#000;color:#f2f2f2;font:15px/1.45 system-ui,-apple-system,sans-serif;display:grid;place-items:center;min-height:100vh}
main{width:min(440px,92vw);display:grid;gap:12px}h1{font-size:20px;margin:0}.card{background:#121212;border-radius:16px;padding:14px;display:grid;gap:10px}
.n{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:#e60012;font-weight:700;font-size:12px;margin-right:6px}
button{all:unset;cursor:pointer;text-align:center;padding:12px;border-radius:12px;background:#e60012;color:#fff;font-weight:650}button.sec{background:#1f1f1f}button:disabled{opacity:.4}
textarea{width:100%;box-sizing:border-box;min-height:70px;background:#0b0b0b;color:#f2f2f2;border:1px solid #2a2a2a;border-radius:12px;padding:10px;font:13px ui-monospace,monospace}
[hidden]{display:none!important}small{color:#9a9a9a}#msg{min-height:20px}.ok{color:#3fbf7f}.warn{border:1px solid #e6001255}details{display:grid;gap:8px}summary{cursor:pointer;list-style:none}details[open] textarea{margin:8px 0}.bad{color:#ff6b5f}</style></head><body><main>
<h1>Connect Nintendo play activity</h1><div id="st"><small>Checking…</small></div>
<div class="card"><div><span class="n">1</span>Sign in to Nintendo</div><button id="go">Open Nintendo sign-in</button></div>
<div class="card warn"><div><span class="n">2</span>On the <b>Select this account</b> screen, <b>press and hold</b> the red button (don't tap it) → <b>Copy Link</b></div><small>Tapped it and saw "address invalid"? That's normal. Go back one page and press and hold instead.</small></div>
<div class="card"><div><span class="n">3</span>Come back here</div><button id="paste">Paste &amp; connect</button>
<details><summary><small>Paste by hand</small></summary><textarea id="cb" placeholder="npf5c38e31cd085304b://auth#session_token_code=…" autocomplete="off" spellcheck="false"></textarea><button class="sec" id="link">Connect</button></details></div>
<div id="msg"></div><button class="sec" id="sync" hidden>Sync now</button><button class="sec" id="off" hidden>Disconnect</button></main>
<script>const $=(i)=>document.getElementById(i),post=(p,b)=>fetch(p,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(b||{})}).then(r=>r.json());
const say=(t,c)=>{$("msg").className=c||"";$("msg").textContent=t};
async function st(){const s=await fetch("/local/nintendo/status").then(r=>r.json());$("st").innerHTML=s.connected&&!s.needsSignIn?'<span class="ok">Connected</span> <small>· '+s.titles+' games'+(s.lastOkAt?' · synced '+new Date(s.lastOkAt).toLocaleString():'')+'</small>':s.connected?'<span class="bad">Sign in again</span>':'<small>Not connected</small>';$("sync").hidden=$("off").hidden=!s.connected}
$("go").onclick=async()=>{const w=window.open("about:blank","_blank");const r=await post("/local/nintendo/login");if(w)w.location=r.url;else location.href=r.url;say("Sign in, then press and hold Select this account → Copy Link.")};
const connect=async(url)=>{$("paste").disabled=$("link").disabled=true;say("Connecting…");const r=await post("/local/nintendo/callback",{url});$("cb").value="";$("paste").disabled=$("link").disabled=false;say(r.ok?(r.sync&&r.sync.ok?"Connected. "+r.sync.titles+" games synced.":"Connected. First sync will retry soon."):r.error,r.ok?"ok":"bad");st()};
$("paste").onclick=async()=>{let t="";try{t=await navigator.clipboard.readText()}catch{}if(!/session_token_code=/.test(t)){$("cb").closest("details").open=true;$("cb").focus();say(t?"That copied text isn't the sign-in link. Press and hold Select this account → Copy Link.":"Couldn't read the clipboard. Paste it in the box.","bad");return}connect(t.trim())};
$("link").onclick=()=>connect($("cb").value);
$("sync").onclick=async()=>{say("Syncing…");const r=await post("/local/nintendo/sync");say(r.ok?r.titles+" games synced.":"Sync didn't work ("+r.reason+").",r.ok?"ok":"bad");st()};
$("off").onclick=async()=>{await post("/local/nintendo/disconnect");say("Disconnected. Your saved play history stays.");st()};st();</script></body></html>`;
