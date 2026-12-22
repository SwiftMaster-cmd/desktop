// Guest door: the public site (Cloudflare tunnel → its own port, so the tunnel can never reach the Desktop app).
//   1. A visitor opens the site and gets a 4-digit number.
//   2. The owner lets that number in (tells Claude, or taps "Let in" in People).
//   3. The visitor types their name and is in: a private chat thread with the owner, shown in the owner's People tab.
//   4. The number stays theirs: typing it on another device signs that device in too (rate-limited, and the owner
//      gets a note in the thread each time a new device signs in).
// A guest the owner marks as role "owner" (POST /local/door/role) is the owner: their signed-in devices get the full
// Desktop, proxied to the main app as the owner's verified Tailscale session (identity headers from the internet are
// always dropped first). Sign-in by number has a global cap of 10 misses a day on top of the per-visitor limits.
// Level up: a guest asks (types "level up", or tells any agent) → the owner approves ("approve L-xxxxxx" in their thread,
// or the chip in People) → the guest MUST create an account (username + password) before it applies. They keep the
// same thread and number. A member gets their own workspace folder (agents can make files there) and every NEW device
// needs the number AND the password.
// Guests reach only their own thread. Owner endpoints live on the main server behind the usual owner checks.
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomInt, createHash, timingSafeEqual, scrypt as scryptCb } from "node:crypto";
import { promisify } from "node:util";
const scrypt = promisify(scryptCb);
import { firebaseConfig } from "../firebase.config.mjs";
import { loadVapid, sendPush } from "./web-push.mjs";
import { validSubscription } from "./notify.mjs";
/** Verifies a Firebase ID token from the door's Google button (Identity Toolkit lookup) → { uid, email } of a Google user. */
export async function verifyGoogleToken(idToken, { fetchImpl = fetch } = {}) {
  const bad = () => Object.assign(new Error("Sign in with Google again."), { status: 401 });
  let claims; try { claims = JSON.parse(Buffer.from(String(idToken).split(".")[1], "base64url")); } catch { throw bad(); }
  if (claims.aud !== firebaseConfig.projectId || claims.iss !== `https://securetoken.google.com/${firebaseConfig.projectId}` || !(claims.exp * 1000 > Date.now())) throw bad();
  const r = await fetchImpl(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseConfig.apiKey}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken }), signal: AbortSignal.timeout(10_000) });
  const u = (await r.json().catch(() => ({}))).users?.[0];
  if (!r.ok || !u?.localId || u.localId !== claims.user_id || !(u.providerUserInfo ?? []).some((x) => x.providerId === "google.com")) throw bad();
  return { uid: u.localId, email: String(u.email ?? "").toLowerCase() };
}
import { request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { agreementText } from "./member-agreement.mjs";
// Every module the guest chat page loads (people-chat.mjs and everything it imports). A missing one breaks the guest chat.
export const DOOR_MODULES = ["agreement-gate.mjs", "people-chat.mjs", "people-giphy.mjs", "chat-gestures.mjs", "chat-rich.mjs", "people-rich.mjs", "ct-kit.mjs", "ct-viz.mjs"];

const here = dirname(fileURLToPath(import.meta.url));
const KNOCK_TTL = 30 * 60e3, HOUR = 3600e3;
const json = (res, status, v, headers = {}) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }); res.end(JSON.stringify(v)); };
const VAULT_FORM = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Kalshi key</title>
<style>body{font:16px -apple-system,system-ui,sans-serif;background:#000;color:#eee;margin:0;padding:20px;max-width:520px}h1{font-size:20px;margin:8px 0 16px}label{display:block;margin:14px 0 6px;color:#aaa;font-size:14px}input,textarea{width:100%;box-sizing:border-box;background:#161616;color:#eee;border:1px solid #333;border-radius:12px;padding:12px;font:15px ui-monospace,monospace}textarea{height:150px}button{margin-top:18px;width:100%;padding:14px;border:0;border-radius:14px;background:#eee;color:#000;font-size:16px;font-weight:600}#out{margin-top:14px;min-height:1.4em}</style>
<h1>Kalshi key for __BOOK__</h1>
<label for=k>API key ID</label><input id=k autocomplete=off autocapitalize=off spellcheck=false>
<label for=p>Private key</label><textarea id=p autocomplete=off autocapitalize=off spellcheck=false></textarea>
<button id=go>Check with Kalshi and save</button><div id=out></div>
<script>go.onclick=async()=>{go.disabled=true;out.textContent="Checking with Kalshi…";try{const r=await fetch("/local/door/vault",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({book:"__BOOK__",keyId:k.value,privateKeyPem:p.value})}),j=await r.json();if(r.ok){out.textContent="Saved. Kalshi accepted the key"+(j.kalshi.balanceUSD!=null?" · cash $"+Number(j.kalshi.balanceUSD).toFixed(2):"")+".";p.value="";}else out.textContent=j.error||"Couldn't save.";}catch(e){out.textContent="Couldn't reach Desktop.";}go.disabled=false;};</script>`;
const readBody = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 4000) throw Object.assign(new Error("Too long."), { status: 413 }); } return s ? JSON.parse(s) : {}; };
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const same = (a, b) => { const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex"); return x.length === y.length && timingSafeEqual(x, y); };
const cookieKey = (req) => /(?:^|;\s*)door=([A-Za-z0-9_-]{20,})/.exec(String(req.headers.cookie ?? ""))?.[1] ?? null;
const cleanName = (s) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 30);

const VAULT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>My vault</title>
<style>body{font:16px system-ui;background:#000;color:#eee;margin:0;padding:24px;max-width:560px}h1{font-size:20px;margin:0 0 4px}p{color:#aaa;margin:4px 0 16px}
label{display:block;margin:14px 0 6px;color:#ccc}input,textarea{width:100%;box-sizing:border-box;background:#111;color:#eee;border:1px solid #333;border-radius:10px;padding:10px;font:14px ui-monospace,monospace}
textarea{height:140px}button{margin-top:16px;background:#eee;color:#000;border:0;border-radius:10px;padding:12px 18px;font:600 15px system-ui}#st{margin:10px 0;padding:10px;border-radius:10px;background:#111}</style></head>
<body><h1 id="ttl">My vault</h1><p id="intro">Only you can see this page. Your key and your card stay on your own accounts.</p>
<h2 style="font-size:16px;margin:18px 0 8px">This week</h2><div id="pay">Checking…</div><button id="payBtn" type="button" hidden>Pay</button><a id="back" href="/" hidden style="display:inline-block;margin-top:12px;color:#8ab4ff">Back to chat</a>
<div id="keySec"><h2 style="font-size:16px;margin:22px 0 8px">Kalshi key</h2><div id="st">Checking…</div>
<button id="rm" type="button" hidden style="background:#2c2c2e;color:#ff6961;margin:0 0 6px">Remove my key</button><form id="f"><label>Kalshi key ID</label><input id="k" autocomplete="off" spellcheck="false"><label>Kalshi private key</label><textarea id="pem" autocomplete="off" spellcheck="false" placeholder="-----BEGIN RSA PRIVATE KEY-----"></textarea><button>Save Kalshi key</button></form></div>
<script>
if(new URLSearchParams(location.search).get('pay')==='1'){document.title='Keep your automations running';document.getElementById('ttl').textContent='Keep your automations running';document.getElementById('intro').textContent='Here\\'s what\\'s due to keep your automations going this week. Your card stays safely with Stripe.';document.getElementById('keySec').hidden=true;}
const st=document.getElementById('st'), pay=document.getElementById('pay'), payBtn=document.getElementById('payBtn');
const money=(c)=>'$'+(Number(c)/100).toFixed(2);
const show=(j)=>{const k=j.kalshi||{};st.textContent=j.error&&!j.pay?j.error:k.connected?('Kalshi connected · cash $'+(k.balanceUSD??0).toFixed(2)):k.configured?('Kalshi saved, not connected ('+(k.state||'?')+')'):'Kalshi not connected yet';};
const paintPay=(j)=>{const p=j.pay;if(!p){pay.hidden=true;payBtn.hidden=true;return;}pay.hidden=false;if(!p.agreed){pay.textContent='Accept the agreement first, then you can pay here.';payBtn.hidden=true;return;}if(!(p.cents>0)){pay.textContent='You\\'re all set. Nothing\\'s due this week.';payBtn.hidden=true;return;}if(p.paid){pay.textContent='All set, thanks! Paid '+money(p.cents)+' for the week of '+p.week+'.';payBtn.hidden=true;if(parent!==window)setTimeout(()=>parent.postMessage('vault-paid',location.origin),600);return;}if(!j.stripe){pay.textContent=money(p.cents)+' is due for the week of '+p.week+'. Card payments aren\\'t ready yet, so check back soon.';payBtn.hidden=true;return;}pay.textContent=money(p.cents)+' keeps your automations going for the week of '+p.week+'.';payBtn.hidden=false;payBtn.textContent='Pay '+money(p.cents);payBtn.disabled=false;};
if(parent===window)document.getElementById('back').hidden=false;
const load=()=>fetch('/door/api/vault').then(r=>r.json()).then(j=>{show(j);paintPay(j);paintRm(j);}).catch(()=>{st.textContent='Sign in on the door first.';pay.textContent='';});
const rm=document.getElementById('rm');
const paintRm=(j)=>{rm.hidden=!(j&&j.kalshi&&j.kalshi.configured);};
load();
const sid=new URLSearchParams(location.search).get('session_id');
if(sid){pay.textContent='Checking the payment…';fetch('/door/api/vault/pay/confirm',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:sid})}).then(r=>r.json().then(j=>({ok:r.ok,j}))).then(({ok,j})=>{if(!ok){pay.textContent=j.error||'Payment was not confirmed.';return;}paintPay(j);}).catch(()=>{pay.textContent='Could not confirm the payment.';});}
payBtn.onclick=async()=>{payBtn.disabled=true;pay.textContent='Opening the card page…';try{const r=await fetch('/door/api/vault/pay',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});const j=await r.json();if(!r.ok||!j.url){pay.textContent=j.error||'Could not start the payment.';payBtn.disabled=false;return;}(parent!==window?parent:window).location.href=j.url;}catch(e){pay.textContent='Could not reach the site.';payBtn.disabled=false;}};
rm.onclick=async()=>{if(!confirm('Remove your Kalshi key from this laptop? Your bots stop trading until you add a key again.'))return;st.textContent='Removing…';const r=await fetch('/door/api/vault/kalshi',{method:'DELETE'});const j=await r.json();show(j);paintRm(j);};
document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();st.textContent='Checking with Kalshi…';
const r=await fetch('/door/api/vault/kalshi',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({keyId:k.value,privateKeyPem:pem.value})});
const j=await r.json();paintRm(j);if(r.ok){pem.value='';k.value='';if(parent!==window&&j.kalshi&&j.kalshi.connected)setTimeout(()=>parent.postMessage('vault-saved',location.origin),1200);}show(j);};
</script></body></html>`;

export function createGuestDoor({ dataDir, createRoom, ownerName = () => "Owner", now = () => Date.now(), secure = true, app = null, verifyGoogle = verifyGoogleToken, bookCommand = null, pushImpl = sendPush, vapidFile = null, memberVault = null, agreements = null, dues = null, stripe = null }) {
  // memberVault: { status(book), saveKalshi(book, body) } — a member's own key vault, reachable only from their own door login.
  // bookCommand(text, book): typed "approve T-xxxxxx" for paper-book money moves. Identity comes from the door login:
  // the owner signs as "owner"; a guest only as the book of the member they verified as (members.json, by Google email).
  // app: { port, login: () => owner Tailscale login, host: () => owner Tailscale hostname } for owner-role devices.
  const file = join(dataDir, "guests", "guests.json");
  let db = { guests: [] };
  const ready = readFile(file, "utf8").then((t) => { db = { guests: [], ...JSON.parse(t) }; }).catch(() => {});
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(async () => { await mkdir(dirname(file), { recursive: true, mode: 0o700 }); const tmp = file + ".tmp"; await writeFile(tmp, JSON.stringify(db, null, 1), { mode: 0o600 }); await rename(tmp, file); }));
  const knocks = new Map(); // code -> { ticket, at, ip, approved }
  const hits = { knock: new Map(), fail: new Map(), failAll: [], failDay: [] };
  const rooms = new Map();
  const workspaceOf = (g) => join(dataDir, "guests", g.id, "workspace");
  const books = new Map(); // guest id -> their verified paper book (members.json), refreshed in the background
  const refreshBook = (g) => bookOf(g).then((b) => { if (b) books.set(g.id, b); else books.delete(g.id); }, () => {});
  const asker = (g) => (g.level === "member" && g.account ? { role: "member", name: g.name, workspace: workspaceOf(g), ...(books.get(g.id) ? { book: books.get(g.id) } : {}) } : { role: "guest", name: g.name });
  const hooksFor = (g) => (refreshBook(g), {
    askerFor: async (who) => {
      if (who === "owner") return { role: "owner", name: ownerName() };
      const book = await bookOf(g);
      if (book) books.set(g.id, book); else books.delete(g.id);
      return asker(g);
    },
    levelUp: async (who) => {
      if (who !== "guest") return null;
      if (g.level === "member") return `${g.name} is already a member.`;
      if (g.upgrade?.status === "approved") return `Approved already. ${g.name}, create your account to finish.`;
      if (g.upgrade?.status !== "pending") { g.upgrade = { id: "L-" + randomBytes(3).toString("hex").toUpperCase(), status: "pending", at: new Date(now()).toISOString() }; await save(); }
      return `${g.name} asked for more access. ${ownerName()}: type "approve ${g.upgrade.id}" or tap Level up in People.`;
    },
    vaultPrompt: async (who) => { if (who !== "guest" || g.level !== "member") return; g.vaultPrompt = now(); await save(); },
    approveLevel: async (code, who) => (who === "owner" ? approveLevel(g, code) : `Only ${ownerName()} can approve ${code}.`),
    ...(bookCommand ? { bookCommand: async (text, who) => {
      const book = who === "owner" ? "owner" : await bookOf(g);
      if (!book) return /^(?:\/)?kalshi\b/i.test(String(text).trim()) ? "This login has no Kalshi account yet." : `Only members with a paper book can approve money moves.`;
      return bookCommand(text, book);
    } } : {}),
    mailParty: async (who) => {
      if (who === "owner") return "owner";
      const book = await bookOf(g);
      return book === "gabe" ? "gabe" : null;
    },
  });
  async function bookOf(g) {
    if (g.level !== "member" || g.account?.provider !== "google" || !g.account?.email) return null;
    const raw = JSON.parse(await readFile(join(dataDir, "members.json"), "utf8").catch(() => "{}")), email = String(g.account.email).toLowerCase();
    const hit = Object.entries(raw).find(([k]) => k !== "_owner" && k.toLowerCase() === email);
    return hit?.[1]?.book ?? null;
  }
  // The owner can link a level-up to someone who already signs in with their own Tailscale/Google login (members.json),
  // so they don't make a second account. Only the owner can do this; the guest never names the login.
  async function memberFor(who) {
    const raw = JSON.parse(await readFile(join(dataDir, "members.json"), "utf8").catch(() => "{}")), w = String(who).trim().toLowerCase();
    const hit = Object.entries(raw).find(([k, v]) => k !== "_owner" && (k.toLowerCase() === w || String(v?.name ?? "").toLowerCase() === w));
    return hit ? { login: hit[0].toLowerCase(), name: hit[1].name ?? hit[0] } : null;
  }
  async function approveLevel(g, code, link = null) {
    if (g.upgrade?.status !== "pending" || (code && g.upgrade.id !== code)) return `No pending request ${code ?? ""}.`.replace(" .", ".");
    if (link) {
      const m = await memberFor(link); if (!m) return `No member "${link}" in the member list.`;
      if (db.guests.some((x) => x !== g && x.account?.linked === m.login)) return `${m.name} is already linked to another guest.`;
      g.account = { linked: m.login, at: new Date(now()).toISOString() }; g.level = "member"; g.upgrade.status = "done";
      await mkdir(workspaceOf(g), { recursive: true, mode: 0o700 }); await save();
      return `${ownerName()} approved. ${g.name} is now a member using ${m.name}'s existing login. No new account needed.`;
    }
    g.upgrade.status = "approved"; g.upgrade.approvedAt = new Date(now()).toISOString(); await save();
    return `${ownerName()} approved. ${g.name}, create your account to finish. You keep this chat and your number.`;
  }
  const room = (g) => { if (!rooms.has(g.id)) rooms.set(g.id, createRoom(g, hooksFor(g))); const r = rooms.get(g.id); r.names.owner = ownerName(); r.names.guest = g.name; return r; };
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

  const isOwnerGuest = (g) => g?.role === "owner" && app?.login?.();
  // Agreement (member-agreement.mjs): everyone but the owner accepts it before chatting or saving keys.
  // Members share one acceptance with their Tailscale login (by book); other guests by their door id.
  const agreementKey = async (g) => { const book = await bookOf(g).catch(() => null); return book ? `book:${book}` : `door:${g.id}`; };
  const agreementNeeded = async (g) => !!agreements && !!g && g.role !== "owner" && (await agreements.ready, agreements.needs(await agreementKey(g)));
  const blockUnagreed = async (g, res) => (await agreementNeeded(g) ? (json(res, 428, { error: "Read and accept the agreement first.", agreement: true }), true) : false);
  const meOf = (g) => ({ in: true, name: g.name, code: g.code, owner: ownerName(), role: isOwnerGuest(g) ? "owner" : "guest", level: g.level ?? "guest", needsAccount: g.upgrade?.status === "approved" && !g.account, upgrade: g.upgrade?.status ?? null, vaultPrompt: g.vaultPrompt ?? null });
  const siteOrigin = (req) => {
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0].trim();
    const proto = String(req.headers["x-forwarded-proto"] ?? (/^(127\.|localhost\b)/.test(host) ? "http" : "https")).split(",")[0].trim();
    if (!/^https?$/.test(proto) || !host || /[\s/]/.test(host)) return null;
    return `${proto}://${host}`;
  };
  // Rebuild headers for the main app: nothing identity-like from the internet survives; the owner's login is set by us.
  function ownerHeaders(req) {
    const h = {}, appHost = app.host?.() || `127.0.0.1:${app.port}`;
    for (const [k, v] of Object.entries(req.headers)) if (!/^(tailscale-|cf-|x-forwarded-|x-real-ip|forwarded|host$|origin$|oai-)/i.test(k)) h[k] = v;
    Object.assign(h, { host: appHost, "x-forwarded-host": appHost, "x-forwarded-proto": "https", "x-forwarded-for": String(req.headers["cf-connecting-ip"] ?? "127.0.0.1"),
      "tailscale-user-login": app.login(), "tailscale-user-name": ownerName() });
    if (req.headers.origin) h.origin = `https://${appHost}`;
    return h;
  }
  const sameSite = (req) => { try { return new URL(req.headers.origin).host === (req.headers["x-forwarded-host"] ?? req.headers.host); } catch { return false; } };
  function proxyToApp(req, res) {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !sameSite(req)) return json(res, 403, { error: "Cross-site request rejected." });
    const up = httpRequest({ host: "127.0.0.1", port: app.port, method: req.method, path: req.url, headers: ownerHeaders(req) }, (r) => {
      const out = { ...r.headers }, appHost = app.host?.();
      if (appHost && out.location) out.location = String(out.location).replace(`https://${appHost}`, "").replace(`http://${appHost}`, "") || "/";
      res.writeHead(r.statusCode, out); r.pipe(res);
    });
    up.on("error", (e) => { if (!res.headersSent) json(res, 502, { error: "Desktop is restarting. Try again in a moment." }); else res.destroy(e); });
    req.pipe(up); res.on("close", () => up.destroy());
  }
  /** WebSocket upgrades (terminal etc.): owner devices only. */
  async function publicUpgrade(req, socket, head) {
    await ready; const g = guestFor(req);
    if (!isOwnerGuest(g) || !sameSite(req)) return socket.destroy();
    const up = netConnect(app.port, "127.0.0.1", () => {
      const h = ownerHeaders(req);
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(h).map(([k, v]) => `${k}: ${[].concat(v).join(", ")}`).join("\r\n") + "\r\n\r\n");
      if (head?.length) up.write(head); up.pipe(socket); socket.pipe(up);
    });
    up.on("error", () => socket.destroy()); socket.on("error", () => up.destroy());
  }

  /** Everything the public tunnel can reach. Nothing else exists on this port. */
  // Guest push notifications: each guest's own phones, stored with the guest. Same laptop VAPID key as the owner's alerts.
  let vapidP = null; const vapid = () => (vapidP ??= loadVapid(vapidFile ?? join(dataDir, "notify", "vapid.json")));
  const lastSeen = new Map(); // guest id -> last time their chat was open and visible
  async function pushGuest(g, msg) {
    if (!g.push?.length || msg.from === "guest" || msg.kind === "agent-progress" || msg.visibility === "owner") return 0;
    if (now() - (lastSeen.get(g.id) ?? 0) < 30e3) return 0; // they're looking at it
    const who = msg.from === "owner" ? ownerName() : msg.from === "system" ? (msg.kind === "trading" ? "Paper trading" : "Chat") : (msg.name ?? msg.from);
    const body = String(msg.text ?? "").replace(/```[\s\S]*?```/g, "[view]").replace(/\s+/g, " ").trim().slice(0, 180) || "New message";
    let sent = 0, gone = [];
    for (const sub of g.push) {
      try { const r = await pushImpl(sub, { title: who, body, tag: "door-chat" }, { vapid: await vapid(), subject: "https://example.com" }); if (r.ok) sent++; if (r.gone) gone.push(sub.endpoint); } catch {}
    }
    if (gone.length) { g.push = g.push.filter((x) => !gone.includes(x.endpoint)); await save(); }
    return sent;
  }
  async function pushRoute(req, res, p, g) {
    if (!g) return json(res, 401, { error: "Sign in first." });
    if (p === "/door/api/push/key" && req.method === "GET") return json(res, 200, { key: (await vapid()).publicKey });
    if (req.method !== "POST") return json(res, 405, { error: "POST only." });
    const origin = req.headers.origin, host = req.headers["x-forwarded-host"] ?? req.headers.host;
    try { if (!origin || new URL(origin).host !== host) return json(res, 403, { error: "Cross-site request rejected." }); } catch { return json(res, 403, { error: "Cross-site request rejected." }); }
    const b = await readBody(req);
    if (p === "/door/api/push/seen") { lastSeen.set(g.id, now()); return json(res, 200, { ok: true }); }
    if (p === "/door/api/push/check") return json(res, 200, { on: !!g.push?.some((x) => x.endpoint === b.endpoint) });
    if (p === "/door/api/push/unsubscribe") { g.push = (g.push ?? []).filter((x) => x.endpoint !== b.endpoint); await save(); return json(res, 200, { ok: true }); }
    if (p === "/door/api/push/subscribe") {
      const sub = b.subscription;
      if (!validSubscription(sub)) return json(res, 400, { error: "That isn't a supported push subscription." });
      g.push = [...(g.push ?? []).filter((x) => x.endpoint !== sub.endpoint), { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, at: new Date(now()).toISOString() }].slice(-5);
      await save(); return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: "Not found." });
  }
  // A member's own vault: they enter their keys here themselves. Nobody else (the owner, agents, other members) reads it;
  // the page only ever shows whether it's connected. Identity = the member's door login; the book comes from members.json.
  async function vaultRoute(req, res, p) {
    const g = guestFor(req), book = g ? await bookOf(g) : null;
    if (req.method === "GET" && p === "/door/vault") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'self'" });
      return res.end(VAULT_PAGE);
    }
    if (!g) return json(res, 401, { error: "Not signed in." });
    if (!book || !memberVault) return json(res, 403, { error: "Only members with their own space have a vault." });
    if (await blockUnagreed(g, res)) return;
    if (req.method === "DELETE" && p === "/door/api/vault/kalshi") {
      if (!memberVault.removeKalshi) return json(res, 404, { error: "Not found." });
      try { return json(res, 200, { kalshi: await memberVault.removeKalshi(book) }); } catch (e) { return json(res, 400, { error: String(e.message ?? "Couldn't remove.").slice(0, 200) }); }
    }
    if (req.method === "GET" && p === "/door/api/vault") {
      const pay = dues ? await dues.bill(`book:${book}`).catch(() => null) : null;
      return json(res, 200, { name: g.name, kalshi: await memberVault.status(book).catch((e) => ({ configured: false, error: e.message })), pay, stripe: !!stripe?.configured() });
    }
    if (req.method === "POST" && p === "/door/api/vault/pay") {
      if (!dues || !stripe?.configured()) return json(res, 503, { error: "Card payments aren't set up yet." });
      const bill = await dues.bill(`book:${book}`);
      if (!bill.agreed) return json(res, 428, { error: "Accept the agreement first." });
      if (!(bill.cents > 0)) return json(res, 400, { error: "Nothing is due this week." });
      if (bill.paid) return json(res, 200, { already: true, pay: bill, stripe: true });
      const origin = siteOrigin(req);
      if (!origin) return json(res, 400, { error: "Couldn't tell which site to return to." });
      try {
        const session = await stripe.checkout({ cents: bill.cents, week: bill.week, key: `book:${book}`, name: g.name, successUrl: `${origin}/door/vault?session_id={CHECKOUT_SESSION_ID}`, cancelUrl: `${origin}/` });
        return json(res, 200, { url: session.url });
      } catch (e) { return json(res, e.status || 502, { error: String(e.message ?? "Couldn't start the payment.").slice(0, 200) }); }
    }
    if (req.method === "POST" && p === "/door/api/vault/pay/confirm") {
      if (!dues || !stripe?.configured()) return json(res, 503, { error: "Card payments aren't set up yet." });
      let b; try { b = await readBody(req); } catch (e) { return json(res, e.status || 400, { error: "Bad request." }); }
      try {
        const paid = await stripe.paidSession(String(b.sessionId ?? ""));
        if (paid.key !== `book:${book}`) return json(res, 403, { error: "That payment belongs to someone else." });
        const result = await dues.recordPayment({ key: paid.key, week: paid.week, cents: paid.cents, session: paid.id });
        if (!result.ok) return json(res, 400, { error: result.error });
        return json(res, 200, { pay: await dues.bill(`book:${book}`), stripe: true });
      } catch (e) { return json(res, e.status || 400, { error: String(e.message ?? "Payment wasn't confirmed.").slice(0, 200) }); }
    }
    if (req.method === "POST" && p === "/door/api/vault/kalshi") {
      let s = ""; for await (const c of req) { s += c; if (s.length > 16000) return json(res, 413, { error: "Too long." }); }
      let b; try { b = JSON.parse(s || "{}"); } catch { return json(res, 400, { error: "Bad request." }); }
      try { return json(res, 200, { kalshi: await memberVault.saveKalshi(book, { keyId: b.keyId, privateKeyPem: b.privateKeyPem }) }); }
      catch (e) { return json(res, e.status && e.status < 500 ? e.status : 400, { error: String(e.message ?? "Couldn't save.").replace(/-----BEGIN[\s\S]*/g, "").slice(0, 200) }); }
    }
    return json(res, 404, { error: "Not found." });
  }
  async function publicHandle(req, res) {
    await ready; sweep();
    const url = new URL(req.url, "http://x"), p = url.pathname;
    try {
      if (!p.startsWith("/door/")) { const g = guestFor(req); if (isOwnerGuest(g)) return proxyToApp(req, res); } // the owner gets the whole Desktop
      if (req.method === "GET" && (p === "/" || p === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
        return res.end(await readFile(join(here, "door", "index.html"), "utf8"));
      }
      // These public renderers contain no account data. Keep an exact allowlist so the guest port
      // cannot become a general filesystem or owner-module proxy through an import path.
      if (req.method === "GET" && p === "/door/google.mjs") { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store", "x-content-type-options": "nosniff" }); return res.end(await readFile(join(here, "door", "google.mjs"), "utf8")); }
      if (req.method === "GET" && p === "/door/sw.js") { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store", "x-content-type-options": "nosniff" }); return res.end(await readFile(join(here, "door", "sw.js"), "utf8")); }
      if (req.method === "GET" && p === "/door/bell.mjs") { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store", "x-content-type-options": "nosniff" }); return res.end(await readFile(join(here, "door", "bell.mjs"), "utf8")); }
      if (req.method === "GET" && p === "/door/icon-192.png") { res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=86400" }); return res.end(await readFile(join(here, "../public/app-icon-v2-192.png"))); }
      if (req.method === "GET" && p === "/door/icon-180.png") { res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=86400" }); return res.end(await readFile(join(here, "../public/app-icon-v2-180.png"))); }
      if (req.method === "GET" && p === "/door/giphy-powered.png") { res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=86400", "x-content-type-options": "nosniff" }); return res.end(await readFile(join(here, "../public/giphy-powered.png"))); }
      if (req.method === "GET" && p === "/door/manifest.webmanifest") return json(res, 200, { id: "/", name: `Chat with ${ownerName()}`, short_name: "Chat", start_url: "/", scope: "/", display: "standalone", background_color: "#000000", theme_color: "#000000", icons: [{ src: "/door/icon-192.png", sizes: "192x192", type: "image/png" }] });
      if (p.startsWith("/door/api/push/")) return pushRoute(req, res, p, guestFor(req));
      if (req.method === "GET" && p === "/door/firebase-config.json") return json(res, 200, firebaseConfig); // public app id, not a credential
      if (req.method === "GET" && DOOR_MODULES.some((name) => p === `/door/${name}`)) {
        res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        return res.end(await readFile(join(here, "../public", p.slice("/door/".length)), "utf8"));
      }
      if (req.method === "GET" && p === "/door/pc.css") {
        res.writeHead(200, { "content-type": "text/css", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        return res.end(await readFile(join(here, "../public/style.css"), "utf8"));
      }
      if (req.method === "GET" && p === "/door/api/me") {
        const g = guestFor(req); if (!g) return json(res, 200, { in: false });
        const me = meOf(g);
        if (dues && g.level === "member") {
          const book = await bookOf(g);
          if (book) { const bill = await dues.bill(`book:${book}`).catch(() => null); if (bill?.cents > 0 && !bill.paid) me.due = { cents: bill.cents, paid: false, week: bill.week, at: bill.at }; }
        }
        return json(res, 200, me);
      }
      if (p === "/door/api/account" && req.method === "POST") {
        const g = guestFor(req); if (!g) return json(res, 401, { error: "Not signed in." });
        if (g.upgrade?.status !== "approved" || g.account) return json(res, 403, { error: "No approved upgrade waiting." });
        const b = await readBody(req);
        if (b.idToken) { // level-up with Google
          const gu = await verifyGoogle(b.idToken);
          if (db.guests.some((x) => x !== g && x.account?.uid === gu.uid)) return json(res, 409, { error: "That Google account is already used here." });
          g.account = { provider: "google", uid: gu.uid, email: gu.email, at: new Date(now()).toISOString() };
          g.level = "member"; g.upgrade.status = "done"; await mkdir(workspaceOf(g), { recursive: true, mode: 0o700 }); await save();
          await room(g).post("system", `${g.name} is now a member (Google: ${gu.email}), with their own workspace. New devices need their number and Google sign-in.`).catch(() => {});
          return json(res, 200, meOf(g));
        }
        const user = String(b.user ?? "").trim().toLowerCase(), pw = String(b.password ?? "");
        if (!/^[a-z0-9._-]{3,30}$/.test(user)) return json(res, 400, { error: "Username: 3–30 letters, numbers, dots or dashes." });
        if (pw.length < 10 || pw.length > 200) return json(res, 400, { error: "Password: at least 10 characters." });
        if (db.guests.some((x) => x.account?.user === user)) return json(res, 409, { error: "That username is taken." });
        const salt = randomBytes(16).toString("hex");
        g.account = { user, pass: `${salt}:${(await scrypt(pw, salt, 64)).toString("hex")}`, at: new Date(now()).toISOString() };
        g.level = "member"; g.upgrade.status = "done"; await mkdir(workspaceOf(g), { recursive: true, mode: 0o700 }); await save();
        await room(g).post("system", `${g.name} is now a member, with their own workspace. New devices need their number and password.`).catch(() => {});
        return json(res, 200, meOf(g));
      }
      if (req.method === "POST") { // same-site only (no cross-site form posts)
        const origin = req.headers.origin, host = req.headers["x-forwarded-host"] ?? req.headers.host;
        try { if (!origin || new URL(origin).host !== host) return json(res, 403, { error: "Cross-site request rejected." }); } catch { return json(res, 403, { error: "Cross-site request rejected." }); }
      }
      if (p === "/door/api/agreement") {
        const g = guestFor(req); if (!g) return json(res, 401, { error: "Not signed in." });
        if (req.method === "GET") return json(res, 200, { needed: await agreementNeeded(g), ...agreementText(ownerName()) });
        if (req.method === "POST") {
          if (!agreements) return json(res, 200, { ok: true });
          const b = await readBody(req).catch(() => ({}));
          try { await agreements.accept(await agreementKey(g), { name: g.name, version: b.version, confirms: b.confirms }); return json(res, 200, { ok: true }); }
          catch (e) { return json(res, e.status ?? 400, { ok: false, error: e.message }); }
        }
      }
      if (p === "/door/vault" || p.startsWith("/door/api/vault")) return vaultRoute(req, res, p);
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
        hits.failDay = hits.failDay.filter((t) => now() - t < 24 * HOUR);
        if (fails.length >= 5 || hits.failAll.length >= 30 || hits.failDay.length >= 10) return json(res, 429, { error: "Too many tries. Try again later." });
        const b = await readBody(req), code = String(b.code ?? "").replace(/\D/g, "");
        const g = code.length === 4 ? db.guests.find((x) => x.code === code) : null;
        if (!g) { fails.push(now()); hits.failAll.push(now()); hits.failDay.push(now()); return json(res, 401, { error: "That number isn't let in." }); }
        if (g.account?.provider === "google") { // Google members: number + the same Google account
          if (!b.idToken) return json(res, 200, { needGoogle: true });
          const gu = await verifyGoogle(b.idToken).catch(() => null);
          if (!gu || gu.uid !== g.account.uid) { fails.push(now()); hits.failAll.push(now()); hits.failDay.push(now()); return json(res, 401, { error: "That isn't the Google account on this number." }); }
        } else if (g.account && !g.account.linked) { // members: number + password (linked members use their own existing login instead)
          if (!b.password) return json(res, 200, { needPassword: true });
          const [salt, stored] = g.account.pass.split(":"), got = await scrypt(String(b.password).slice(0, 200), salt, 64);
          if (!same(stored, got.toString("hex"))) { fails.push(now()); hits.failAll.push(now()); hits.failDay.push(now()); return json(res, 401, { error: "Wrong password." }); }
        }
        const ua = String(req.headers["user-agent"] ?? ""), kind = /iPhone/.test(ua) ? "an iPhone" : /iPad/.test(ua) ? "an iPad" : /Android/.test(ua) ? "an Android phone" : /Mac/.test(ua) ? "a Mac" : /Windows/.test(ua) ? "a Windows PC" : "a new device";
        await room(g).post("system", `${g.name} signed in on ${kind} with their number.`).catch(() => {});
        const out = issueKey(g, res, meOf(g)); await save(); return out;
      }
      if (p === "/door/api/logout" && req.method === "POST") {
        const g = guestFor(req), k = cookieKey(req);
        if (g && k) { const h = sha(k); g.keys = g.keys.filter((x) => !same(x, h)); await save(); }
        return json(res, 200, { ok: true }, { "set-cookie": `door=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}` });
      }
      if (p.startsWith("/door/api/chat/")) {
        const g = guestFor(req); if (!g) return json(res, 401, { error: "Not signed in." });
        if (await blockUnagreed(g, res)) return;
        req.url = "/local/people/" + p.slice("/door/api/chat/".length);
        // Bind temporary room grants to this verified browser sign-in, never to a body field or
        // to every future device that knows the guest's number. The raw cookie stays in the door.
        if (await room(g).handle(req, res, "guest", { sessionId: sha(cookieKey(req)) })) return;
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
      if (p === "/local/door/pending" && req.method === "GET") return json(res, 200, { pending: [...knocks.entries()].map(([code, k]) => ({ code, approved: k.approved, waitingSec: Math.round((now() - k.at) / 1000) })),
        levelUps: db.guests.filter((g) => g.upgrade?.status === "pending").map((g) => ({ id: g.id, name: g.name, code: g.upgrade.id })) }), true;
      if (p === "/local/door/level" && req.method === "POST") {
        const b = await readBody(req), g = db.guests.find((x) => x.id === b.id); if (!g) return json(res, 404, { error: "No such guest." }), true;
        const out = await approveLevel(g, null, b.link ? String(b.link).slice(0, 200) : null); await room(g).post("system", out, { kind: "level" }).catch(() => {}); return json(res, 200, { ok: true, message: out }), true;
      }
      if (p === "/local/door/guests" && req.method === "GET") return json(res, 200, { guests: db.guests.map(({ id, name, code, joinedAt, keys, role, level, account }) => ({ id, name, code, joinedAt, devices: keys.length, role: role ?? "guest", level: level ?? "guest", account: account?.user ?? (account?.linked ? `linked:${account.linked}` : null) })) }), true;
      if (p === "/local/door/role" && req.method === "POST") {
        const b = await readBody(req), g = db.guests.find((x) => x.id === b.id || x.code === String(b.code ?? ""));
        if (!g) return json(res, 404, { error: "No such guest." }), true;
        g.role = b.role === "owner" ? "owner" : "guest"; await save(); return json(res, 200, { ok: true, name: g.name, role: g.role }), true;
      }
      // Owner pastes a member's Kalshi key for them: a small form page, then a save that Kalshi verifies first.
      if (p === "/local/door/vault" && req.method === "GET") {
        const book = String(url.searchParams.get("book") ?? "").replace(/[^a-z0-9_-]/gi, "").slice(0, 40);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'" });
        return res.end(VAULT_FORM.replace(/__BOOK__/g, book)), true;
      }
      if (p === "/local/door/vault" && req.method === "POST") {
        if (!memberVault) return json(res, 404, { error: "No member vaults here." }), true;
        const b = await readBody(req), book = String(b.book ?? "");
        const raw = JSON.parse(await readFile(join(dataDir, "members.json"), "utf8").catch(() => "{}"));
        if (!Object.entries(raw).some(([k, v]) => k !== "_owner" && v?.book === book)) return json(res, 404, { error: "No member with that book." }), true;
        try { const k = await memberVault.saveKalshi(book, { keyId: b.keyId, privateKeyPem: b.privateKeyPem }); return json(res, 200, { ok: true, kalshi: { configured: !!k?.configured, state: k?.state ?? null, balanceUSD: k?.balanceUSD ?? k?.account?.balanceUSD ?? null } }), true; }
        catch (e) { return json(res, e.status && e.status < 500 ? e.status : 400, { error: String(e.message ?? "Couldn't save.").slice(0, 200) }), true; }
      }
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
  // Trading news for a paper book goes to the chat thread of the member who verified as that book (Google login).
  async function postForBook(book, text, extra = {}) {
    await ready;
    let n = 0;
    for (const g of db.guests) if ((await bookOf(g)) === book) { await room(g).post("system", text, { ...extra, kind: "trading" }); n++; }
    return n;
  }
  const pushFor = (id) => (msg) => { const g = db.guests.find((x) => x.id === id); if (g) pushGuest(g, msg).catch(() => {}); };
  async function notifyBook(book, msg) {
    await ready;
    let n = 0;
    for (const g of db.guests) if ((await bookOf(g)) === book) n += await pushGuest(g, { from: "note", name: msg.name, text: msg.text });
    return n;
  }
  return { publicHandle, publicUpgrade, ownerHandle, postForBook, pushFor, notifyBook, approve: (code) => { const k = knocks.get(code); if (k) k.approved = true; return !!k; } };
}
