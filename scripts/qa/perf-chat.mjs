// Chat page cost on real history: mounts the real chat surface with a saved conversation and reports DOM size, iframes,
// mount time and main-thread stalls, in headless Firefox. Usage: node scripts/qa/perf-chat.mjs history.json [cpuSlowdown note only]
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { spawn } from "node:child_process";
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../.."), hist = process.argv[2];
const history = fs.readFileSync(hist, "utf8");
const page = `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>#chat-fixture{height:760px;position:relative}</style></head><body style="margin:0"><section class="ct-chat-surface" id="chat-fixture"></section><script type="module">
import { mountChatSurface } from '/claude-terminal.mjs';
const out = { errors: [], stalls: [] };
addEventListener('error', (e) => out.errors.push(e.message));
let last = performance.now(); const sampler = setInterval(() => { const n = performance.now(); if (n - last > 120) out.stalls.push(Math.round(n - last)); last = n; }, 20);
const realFetch = globalThis.fetch, json = (d) => new Response(typeof d === 'string' ? d : JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, o) => { url = String(url);
  if (url.startsWith('/local/claude/history')) return json(await (await realFetch('/__history')).text());
  if (!url.startsWith('/local/') && !url.startsWith('/coop/')) return realFetch(url, o);
  if (url === '/local/status') return json({ available: true, version: 'perf', terminals: [] });
  if (url === '/local/update-status') return json({ bootBuildId: 'perf' });
  if (url.endsWith('/sessions')) return json({ sessions: [] });
  return json({}); };
const t0 = performance.now();
const ui = mountChatSurface({ root: document.getElementById('chat-fixture'), provider: 'claude', sessionId: '22222222-2222-4222-8222-222222222222', onIdentity() {}, onProvider() {}, onSession() {}, onNew() {}, isAnyWorking: () => false });
ui.show();
let k = 0; while (k++ < 200 && !document.querySelector('.ct-assistant .ct-text')) await new Promise((r) => setTimeout(r, 50));
out.firstReplyMs = Math.round(performance.now() - t0);
await new Promise((r) => setTimeout(r, 3000)); clearInterval(sampler);
const log = document.querySelector('.ct-log');
out.nodes = document.getElementsByTagName('*').length; out.iframes = document.querySelectorAll('iframe').length; out.frameDocsLoaded = [...document.querySelectorAll('iframe')].filter((f) => { try { return !!f.contentDocument?.body?.children.length; } catch { return false; } }).length;
out.turns = document.querySelectorAll('.ct-turn, .ct-msg').length; out.logScrollH = log?.scrollHeight; out.imgs = document.images.length;
out.stallCount = out.stalls.length; out.stallMax = Math.max(0, ...out.stalls); out.stallTotal = out.stalls.reduce((a, b) => a + b, 0); delete out.stalls;
navigator.sendBeacon('/report', JSON.stringify(out));
</script></body></html>`;
let resolveReport; const reported = new Promise((r) => (resolveReport = r));
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/") { res.writeHead(200, { "content-type": "text/html" }); return void res.end(page); }
  if (u.pathname === "/__history") { res.writeHead(200, { "content-type": "application/json" }); return void res.end(history); }
  if (u.pathname === "/report") { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { res.end("ok"); resolveReport(JSON.parse(b)); }); return; }
  const f = path.join(root, "public", u.pathname); if (!f.startsWith(path.join(root, "public")) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return void res.end(); }
  res.writeHead(200, { "content-type": f.endsWith(".mjs") || f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "application/octet-stream" }); res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const dir = fs.mkdtempSync("/tmp/perf-ff-");
const ff = spawn("firefox", ["--headless", "--no-remote", "--profile", dir, "--window-size=390,800", `http://127.0.0.1:${server.address().port}/`], { stdio: "ignore" });
const timer = setTimeout(() => { console.log("timed out"); ff.kill(); server.close(); process.exit(1); }, 60000);
console.log(JSON.stringify(await reported)); clearTimeout(timer); ff.kill(); server.close(); fs.rmSync(dir, { recursive: true, force: true });
