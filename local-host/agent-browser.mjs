// Agent browser (owner, Dec 28): one persistent headless Firefox that Claude/Codex drive for the owner (shopping, sign-ins,
// navigation), with its own profile so logins stick. Firefox's built-in WebDriver BiDi does the driving; nothing to install.
//   node local-host/agent-browser.mjs serve            the service (127.0.0.1:3011, token in ~/.local/share/agent-browser/token)
//   node local-host/agent-browser.mjs <op> [args]      CLI used by agents: open URL | shot [file] | text | links | click N | clickxy X Y
//                                                       | clicktext "label" | type "text" | key Enter | scroll DY | back | reload | url | html | resources
// The owner signs in from the phone through /local/browser (browser-route.mjs): live screenshots, tap to click, type into the field.
// Credentials typed there go straight into the page; they are never logged, stored or shown to an agent.
import { spawn } from "node:child_process";
import http from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const HOME = process.env.AGENT_BROWSER_HOME || join(homedir(), ".local", "share", "agent-browser");
export const PORT = Number(process.env.AGENT_BROWSER_PORT || 3011);
const BIDI_PORT = Number(process.env.AGENT_BROWSER_BIDI_PORT || 9334);
export const VIEW = { width: 430, height: 900 };
const KEYS = { Enter: "", Tab: "", Backspace: "", Escape: "", Delete: "", ArrowUp: "", ArrowDown: "", ArrowLeft: "", ArrowRight: "", Space: " ", PageDown: "", PageUp: "", Home: "", End: "" };

export async function readToken(home = HOME) {
  try { return (await readFile(join(home, "token"), "utf8")).trim(); } catch { return ""; }
}

/** Minimal BiDi driver around one Firefox. All commands are serialized. */
export function createDriver({ home = HOME, bidiPort = BIDI_PORT, firefox = process.env.FIREFOX_BIN || "firefox", log = () => {} } = {}) {
  let proc = null, ws = null, ctx = null, seq = 0, chain = Promise.resolve(), view = { ...VIEW }, dpr = 1;
  const pend = new Map();
  const send = (method, params = {}) => new Promise((ok, no) => {
    if (!ws || ws.readyState !== 1) return no(new Error("Browser is not connected."));
    const id = ++seq; pend.set(id, { ok, no, t: setTimeout(() => { pend.delete(id); no(new Error(`${method} timed out`)); }, 45e3) });
    ws.send(JSON.stringify({ id, method, params }));
  });
  async function launch() {
    if (proc && proc.exitCode === null && ws?.readyState === 1 && ctx) return;
    await mkdir(join(home, "profile"), { recursive: true, mode: 0o700 });
    if (!proc || proc.exitCode !== null) {
      proc = spawn(firefox, ["--headless", "--no-remote", "--profile", join(home, "profile"), "--remote-debugging-port", String(bidiPort), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
      proc.stderr.on("data", () => {}); proc.on("exit", (c) => { log(`firefox exited ${c}`); ws = null; ctx = null; });
    }
    for (let i = 0; i < 40 && !(ws?.readyState === 1); i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        ws = await new Promise((ok, no) => { const s = new WebSocket(`ws://127.0.0.1:${bidiPort}/session`); s.onopen = () => ok(s); s.onerror = () => no(new Error("ws")); });
        ws.onmessage = (e) => { const m = JSON.parse(e.data); const p = m.id && pend.get(m.id); if (!p) return; pend.delete(m.id); clearTimeout(p.t); m.type === "error" ? p.no(new Error(`${m.error}: ${m.message}`)) : p.ok(m.result); };
        ws.onclose = () => { ws = null; ctx = null; };
      } catch { ws = null; }
    }
    if (!ws) throw new Error("Firefox did not start.");
    await send("session.new", { capabilities: {} }).catch((e) => { if (!/session not created|already/i.test(e.message)) throw e; });
    const { contexts } = await send("browsingContext.getTree", {});
    ctx = contexts[0]?.context ?? (await send("browsingContext.create", { type: "tab" })).context;
    await send("browsingContext.setViewport", { context: ctx, viewport: view, devicePixelRatio: dpr }).catch(() => {});
    // Come back where we were after a restart instead of a blank page (owner, Dec 28: "it didn't load a site").
    const last = (await readFile(join(home, "last-url"), "utf8").catch(() => "")).trim();
    if (/^https:\/\//.test(last) && (await evalJs("location.href").catch(() => "")) === "about:blank")
      await send("browsingContext.navigate", { context: ctx, url: last, wait: "complete" }).catch(() => {});
  }
  const evalJs = async (expression, context = ctx) => (await send("script.evaluate", { expression, target: { context }, awaitPromise: true, resultOwnership: "none" })).result?.value;
  const allContexts = async () => { const out = []; const { contexts } = await send("browsingContext.getTree", {}); (function walk(cs) { for (const c of cs ?? []) { out.push(c.context); walk(c.children); } })(contexts); return out; };
  // Which context's focused element actually takes text (the CVV box lives inside a payment iframe, owner Dec 28).
  const typingContext = async () => { for (const c of await allContexts()) { const ok = await evalJs("(() => { const a = document.activeElement; return !!a && (a.isContentEditable || /^(input|textarea)$/i.test(a.tagName)); })()", c).catch(() => false); if (ok) return c; } return ctx; };
  let saved = "";
  const where = async () => { const url = await evalJs("location.href"), title = await evalJs("document.title");
    if (/^https:\/\//.test(url ?? "") && url !== saved) { saved = url; writeFile(join(home, "last-url"), url + "\n", { mode: 0o600 }).catch(() => {}); }
    return { url, title }; };
  const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));
  const pointer = (x, y) => send("input.performActions", { context: ctx, actions: [{ type: "pointer", id: "p", parameters: { pointerType: "mouse" }, actions: [
    { type: "pointerMove", x: Math.round(x), y: Math.round(y), origin: "viewport" }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] }] });
  const keys = (chars, context = ctx) => send("input.performActions", { context, actions: [{ type: "key", id: "k", actions: [...chars].flatMap((c) => [{ type: "keyDown", value: c }, { type: "keyUp", value: c }]) }] });
  // Visible interactive elements, numbered top to bottom, so an agent can say "click 7".
  const LINKS_JS = `(() => { const out = []; const seen = new Set();
    for (const el of document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[onclick],summary,label[for]')) {
      const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      const st = getComputedStyle(el); if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') continue;
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2), k = x + ',' + y; if (seen.has(k)) continue; seen.add(k);
      const label = (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || el.name || el.alt || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
      out.push({ tag: el.tagName.toLowerCase() + (el.type ? ':' + el.type : ''), label, x, y }); }
    return JSON.stringify(out.sort((a, b) => a.y - b.y || a.x - b.x).slice(0, 150)); })()`;
  // Text fields on screen (CSS px), so the phone window opens its keyboard when the owner taps one.
  const FIELDS_JS = `JSON.stringify([...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=image]):not([type=range]):not([type=color]):not([type=file]),textarea,[contenteditable=""],[contenteditable=true]')]
    .map(el => { const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(el).visibility !== 'hidden'
      ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), kind: el.type === 'password' ? 'password' : el.type === 'email' ? 'email' : (el.type === 'tel' || el.inputMode === 'numeric' || el.autocomplete === 'one-time-code') ? 'tel' : 'text', on: el === document.activeElement } : null }).filter(Boolean).concat([...document.querySelectorAll('iframe')].filter(el => !/captcha|turnstile|challenges\\.cloudflare|checkbox/i.test((el.src || '') + ' ' + (el.title || ''))).map(el => { const r = el.getBoundingClientRect();
      return r.width >= 30 && r.height >= 20 && r.height <= 160 && r.bottom > 0 && r.top < innerHeight ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), kind: 'text', frame: true } : null }).filter(Boolean)).slice(0, 60))`;
  const ops = {
    async open({ url }) { const u = /^https?:\/\//i.test(url) ? url : `https://${url}`; await send("browsingContext.navigate", { context: ctx, url: u, wait: "complete" }).catch((e) => { if (!/timed out/.test(e.message)) throw e; }); await settle(); return where(); },
    async shot({ jpeg } = {}) {
      const { data } = await send("browsingContext.captureScreenshot", { context: ctx, origin: "viewport", ...(jpeg ? { format: { type: "image/jpeg", quality: 0.62 } } : {}) });
      return { png: data, ...view, dpr, fields: JSON.parse((await evalJs(FIELDS_JS).catch(() => "")) || "[]"), ...(await where()) };
    },
    // The owner's phone window sizes the page to the phone (owner, Dec 28: "the screen is small"), so the page renders 1:1.
    async fit({ width, height, scale }) {
      const c = (v, lo, hi, d) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || d));
      view = { width: c(width, 320, 1280, VIEW.width), height: c(height, 400, 1400, VIEW.height) }; dpr = Math.min(3, Math.max(1, Number(scale) || 1));
      await send("browsingContext.setViewport", { context: ctx, viewport: view, devicePixelRatio: dpr }); await settle(300); return { ...view, dpr };
    },
    async text() { const t = await evalJs("document.body ? document.body.innerText : ''"); return { ...(await where()), text: String(t ?? "").replace(/\n{3,}/g, "\n\n").slice(0, 20000) }; },
    // Read-only page source and loaded resource URLs (Dec 30, Fortnite logger): for pages that draw their numbers instead of printing them.
    async html() { const h = await evalJs("document.documentElement ? document.documentElement.outerHTML : ''"); return { ...(await where()), html: String(h ?? "").slice(0, 600000) }; },
    async resources() { const r = await evalJs("JSON.stringify(performance.getEntriesByType('resource').map((e) => e.name).slice(-400))"); return { ...(await where()), resources: JSON.parse(r || "[]") }; },
    async links() { return { ...(await where()), links: JSON.parse((await evalJs(LINKS_JS)) || "[]").map((l, i) => ({ n: i + 1, ...l })) }; },
    async click({ n, x, y, text }) {
      if (n != null || text) {
        const list = JSON.parse((await evalJs(LINKS_JS)) || "[]");
        const hit = n != null ? list[Number(n) - 1] : list.find((l) => l.label.toLowerCase() === String(text).toLowerCase()) ?? list.find((l) => l.label.toLowerCase().includes(String(text).toLowerCase()));
        // Not a button or link (e.g. a card you tap to choose): click the smallest visible element whose text matches.
        const any = !hit && text ? JSON.parse((await evalJs(`(() => { const t = ${JSON.stringify(String(text ?? "").toLowerCase())}; let best = null;
          for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue;
            if ((el.innerText || '').trim().toLowerCase() !== t) continue; if (!best || r.width * r.height < best.a) best = { x: r.left + r.width / 2, y: r.top + r.height / 2, a: r.width * r.height }; }
          return JSON.stringify(best); })()`)) || "null") : null;
        if (!hit && any) { await pointer(any.x, any.y); await settle(250); return where(); }
        if (!hit) throw new Error(n != null ? `No element ${n} on screen (run links).` : `Nothing labelled "${text}" on screen.`);
        x = hit.x; y = hit.y;
      }
      await pointer(Number(x), Number(y)); await settle(250); return where();
    },
    // Press and hold (owner, Dec 28: Walmart's "PRESS & HOLD" check). down presses at x,y and keeps the button held until up.
    async down({ x, y }) { await send("input.performActions", { context: ctx, actions: [{ type: "pointer", id: "p", parameters: { pointerType: "mouse" }, actions: [
      { type: "pointerMove", x: Math.round(Number(x)), y: Math.round(Number(y)), origin: "viewport" }, { type: "pointerDown", button: 0 }] }] }); return { held: true }; },
    async up() { await send("input.performActions", { context: ctx, actions: [{ type: "pointer", id: "p", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerUp", button: 0 }] }] }); await settle(200); return where(); },
    async type({ text }) { await keys(String(text ?? ""), await typingContext()); await settle(20); return { typed: String(text ?? "").length }; },
    // Fill a field by hint even when it's inside a payment iframe and a click won't focus it (owner Dec 28: Amazon CVV).
    // Uses the native value setter + input/change events so React-controlled inputs register it. Never logs the value.
    async fill({ value, hint = "" }) {
      const v = JSON.stringify(String(value ?? "")), h = JSON.stringify(String(hint).toLowerCase());
      // Only count a field that is on screen; the CVV lives in a cross-origin payment frame, so score every frame and act in the best one.
      const common = `const h = ${h}; const score = (el) => { const r = el.getBoundingClientRect(); if (r.width<4||r.height<4) return 0;
        const s = ((el.name||'')+(el.id||'')+(el.getAttribute('aria-label')||'')+(el.placeholder||'')+(el.autocomplete||'')).toLowerCase();
        if (h && s.includes(h)) return 4; if (/cvv|cvc|security|securitycode|csc|pwcpf/.test(s)) return 3; if (el.maxLength>=3 && el.maxLength<=4) return 2; if (/^(text|tel|number|password)$/.test(el.type||'text')) return 1; return 0; };
        let best=null, bs=0; for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])')) { const sc=score(el); if (sc>bs) { bs=sc; best=el; } }`;
      const scoreJs = `(() => { ${common} return bs; })()`;
      const setJs = `(() => { ${common} if (!best||!bs) return 'none'; best.focus(); const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; set.call(best, ${v});
        best.dispatchEvent(new Event('input',{bubbles:true})); best.dispatchEvent(new Event('change',{bubbles:true})); return 'ok'; })()`;
      let win = null, ws = 0;
      for (const c of await allContexts()) { const sc = Number(await evalJs(scoreJs, c).catch(() => 0)) || 0; if (sc > ws) { ws = sc; win = c; } }
      if (!win) throw new Error("No matching field found to fill.");
      const r = await evalJs(setJs, win).catch(() => null); if (r !== "ok") throw new Error("Could not set the field.");
      await settle(150); return { filled: true };
    },
    async key({ key }) { const k = KEYS[key] ?? (String(key).length === 1 ? key : null); if (!k) throw new Error(`Unknown key ${key}. Try: ${Object.keys(KEYS).join(", ")}`); await keys(k, await typingContext()); await settle(key === "Enter" ? 500 : 80); return where(); },
    async scroll({ dy = 600, dx = 0, x, y }) { await send("input.performActions", { context: ctx, actions: [{ type: "wheel", id: "w", actions: [{ type: "scroll", x: Math.round(x ?? view.width / 2), y: Math.round(y ?? view.height / 2), deltaX: Math.round(Number(dx) || 0), deltaY: Math.round(Number(dy)) }] }] }); await settle(60); return where(); },
    async back() { await send("browsingContext.traverseHistory", { context: ctx, delta: -1 }).catch(() => {}); await settle(1000); return where(); },
    async reload() { await send("browsingContext.reload", { context: ctx, wait: "complete" }).catch(() => {}); await settle(); return where(); },
    async url() { return where(); },
  };
  return {
    run(op, args = {}) {
      const job = chain.then(async () => { if (!ops[op]) throw new Error(`Unknown op ${op}.`); await launch(); return ops[op](args); });
      chain = job.catch(() => {}); return job;
    },
    stop() { try { proc?.kill(); } catch {} },
  };
}

export async function serve({ home = HOME, port = PORT } = {}) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  let token = await readToken(home);
  if (!token) { token = randomBytes(24).toString("hex"); await writeFile(join(home, "token"), token + "\n", { mode: 0o600 }); }
  const driver = createDriver({ home, log: (m) => console.log(new Date().toISOString(), m) });
  const srv = http.createServer(async (req, res) => {
    const reply = (s, v) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(v)); };
    if (req.headers["x-agent-browser-token"] !== token) return reply(403, { error: "Bad token." });
    if (req.method !== "POST" || req.url !== "/cmd") return reply(404, { error: "POST /cmd" });
    let body = ""; for await (const c of req) { body += c; if (body.length > 50000) return reply(413, { error: "Too large." }); }
    let cmd; try { cmd = JSON.parse(body); } catch { return reply(400, { error: "Send JSON." }); }
    const quiet = cmd.op === "type"; // never log what was typed (it may be a password)
    try { const out = await driver.run(cmd.op, cmd); if (!quiet && cmd.op !== "shot") /* no query strings: sign-in links carry state */ console.log(new Date().toISOString(), cmd.op, cmd.url ? String(cmd.url).split(/[?#]/)[0] : cmd.n ?? cmd.key ?? ""); reply(200, { ok: true, ...out }); }
    catch (e) { reply(500, { ok: false, error: e.message }); }
  });
  await new Promise((ok) => srv.listen(port, "127.0.0.1", ok));
  console.log(`agent-browser on 127.0.0.1:${port}`);
  const bye = () => { driver.stop(); process.exit(0); }; process.on("SIGTERM", bye); process.on("SIGINT", bye);
}

export async function command(op, args = {}, { home = HOME, port = PORT } = {}) {
  const r = await fetch(`http://127.0.0.1:${port}/cmd`, { method: "POST", headers: { "content-type": "application/json", "x-agent-browser-token": await readToken(home) }, body: JSON.stringify({ op, ...args }), signal: AbortSignal.timeout(90e3) });
  return r.json();
}

async function cli(argv) {
  const [op, ...rest] = argv;
  if (!op || op === "help") { console.log("browse open URL | shot [file.png] | text | links | click N | clickxy X Y | clicktext LABEL | type TEXT | key KEY | scroll [DY] | back | reload | url"); return; }
  if (op === "serve") return serve();
  const map = {
    open: () => ["open", { url: rest[0] }], text: () => ["text"], links: () => ["links"], url: () => ["url"], back: () => ["back"], reload: () => ["reload"],
    click: () => ["click", { n: Number(rest[0]) }], clickxy: () => ["click", { x: Number(rest[0]), y: Number(rest[1]) }], clicktext: () => ["click", { text: rest.join(" ") }],
    type: () => ["type", { text: rest.join(" ") }], key: () => ["key", { key: rest[0] }], scroll: () => ["scroll", { dy: Number(rest[0] ?? 600) }], shot: () => ["shot"],
    fill: () => { const f = Object.fromEntries(rest.join(" ").split("--").filter(Boolean).map((s) => { const [k, ...v] = s.trim().split(/\s+/); return [k, v.join(" ")]; })); return ["fill", { value: f.value, hint: f.hint || "" }]; },
    fit: () => ["fit", {}], html: () => ["html"], resources: () => ["resources"],
  };
  if (!map[op]) { console.error(`Unknown: ${op}`); process.exit(2); }
  const [o, a] = map[op]();
  let out; try { out = await command(o, a); } catch (e) { console.error(`agent-browser not reachable: ${e.message}`); process.exit(1); }
  if (!out.ok) { console.error(out.error); process.exit(1); }
  if (o === "shot") { const file = rest[0] || `/tmp/agent-browser-${Date.now()}.png`; await writeFile(file, Buffer.from(out.png, "base64")); console.log(JSON.stringify({ file, url: out.url, title: out.title })); return; }
  if (o === "links") { console.log(`${out.title} | ${out.url}`); for (const l of out.links) console.log(`${l.n}. [${l.tag}] ${l.label || "(no label)"} @${l.x},${l.y}`); return; }
  if (o === "html") { process.stdout.write(out.html + "\n"); return; }
  if (o === "resources") { for (const r of out.resources) console.log(r.split("#")[0]); return; }
  if (o === "text") { console.log(`${out.title} | ${out.url}\n\n${out.text}`); return; }
  console.log(JSON.stringify(out));
}

if (import.meta.url === `file://${process.argv[1]}`) cli(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
