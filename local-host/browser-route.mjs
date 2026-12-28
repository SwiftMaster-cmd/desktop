// /local/browser: the owner's window into the agent browser (agent-browser.mjs), so they can sign in to sites for Claude from
// the phone. Live screenshot, tap to click, type into the focused field. Owner-only (same guard as Codex). What is typed is sent
// straight to the page and never logged or kept.
import { command as defaultCommand } from "./agent-browser.mjs";

const OPS = new Set(["open", "click", "type", "key", "scroll", "back", "reload"]);

export function createBrowserRoute({ accessCheck, command = defaultCommand } = {}) {
  const json = (res, s, v) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(v)); };
  return async function browserRoute(req, res) {
    const url = new URL(req.url, "http://local");
    if (url.pathname !== "/local/browser" && !url.pathname.startsWith("/local/browser/")) return false;
    const denied = accessCheck?.(req); if (denied) return json(res, 403, { error: denied }), true;
    const p = url.pathname;
    if (p === "/local/browser" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "referrer-policy": "no-referrer" });
      res.end(PAGE); return true;
    }
    try {
      if (p === "/local/browser/api/shot" && req.method === "GET") {
        const out = await command("shot");
        if (!out.ok) return json(res, 502, { error: out.error }), true;
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store", "x-page-url": encodeURI(out.url ?? ""), "x-page-title": encodeURIComponent(out.title ?? "") });
        res.end(Buffer.from(out.png, "base64")); return true;
      }
      const m = /^\/local\/browser\/api\/([a-z]+)$/.exec(p);
      if (m && req.method === "POST" && OPS.has(m[1])) {
        let body = ""; for await (const c of req) { body += c; if (body.length > 20000) return json(res, 413, { error: "Too large." }), true; }
        let args = {}; try { args = body ? JSON.parse(body) : {}; } catch { return json(res, 400, { error: "Send JSON." }), true; }
        const allowed = { open: ["url"], click: ["x", "y", "n", "text"], type: ["text"], key: ["key"], scroll: ["dy"], back: [], reload: [] }[m[1]];
        const clean = Object.fromEntries(allowed.filter((k) => args[k] != null).map((k) => [k, args[k]]));
        const out = await command(m[1], clean);
        return json(res, out.ok ? 200 : 502, out.ok ? { ok: true, url: out.url, title: out.title } : { error: out.error }), true;
      }
    } catch (e) { return json(res, 502, { error: `Agent browser not reachable: ${e.message}` }), true; }
    return json(res, 404, { error: "Not found." }), true;
  };
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<title>Claude's browser</title><style>
:root{color-scheme:dark;--bg:#0d0f12;--fg:#e8eaed;--mut:#9aa0a6;--card:#171a1f;--line:#2a2f36}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px -apple-system,system-ui,sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--bg);padding:8px;display:flex;gap:6px;border-bottom:1px solid var(--line)}
input,button{font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:10px;padding:9px 11px}
button{flex:none}button:active{opacity:.6}#url{flex:1;min-width:0}
#wrap{position:relative;margin:0 auto;max-width:430px}#shot{display:block;width:100%;height:auto;touch-action:manipulation}
#dot{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:2px solid #fff;pointer-events:none;opacity:0;transition:opacity .5s}
footer{position:sticky;bottom:0;background:var(--bg);padding:8px;border-top:1px solid var(--line);display:grid;gap:6px}
.row{display:flex;gap:6px}.row input{flex:1;min-width:0}#msg{color:var(--mut);font-size:13px;min-height:1em}
</style></head><body>
<header><button id="back" aria-label="Back">‹</button><input id="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Go to…"><button id="go">Go</button></header>
<div id="wrap"><img id="shot" alt="Claude's browser"><div id="dot"></div></div>
<footer><div class="row"><input id="txt" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Tap a field above, then type here"><button id="eye" aria-label="Show">👁</button><button id="send">Type</button></div>
<div class="row"><button data-k="Enter">Enter</button><button data-k="Tab">Tab</button><button data-k="Backspace">⌫</button><button id="up">▲</button><button id="down">▼</button><button id="reload">↻</button></div><div id="msg"></div></footer>
<script>
const $=(i)=>document.getElementById(i),img=$('shot'),msg=$('msg');let busy=false,timer=null,urlFocus=false;
const post=async(op,b={})=>{busy=true;msg.textContent='…';try{const r=await fetch('/local/browser/api/'+op,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});const j=await r.json();msg.textContent=j.error||j.title||'';}catch(e){msg.textContent='Not reachable';}busy=false;refresh();};
async function refresh(){clearTimeout(timer);if(document.hidden){return}try{const r=await fetch('/local/browser/api/shot',{cache:'no-store'});if(r.ok){const b=await r.blob();const u=URL.createObjectURL(b);img.onload=()=>URL.revokeObjectURL(u);img.src=u;if(!urlFocus)$('url').value=decodeURI(r.headers.get('x-page-url')||'');}else{const j=await r.json().catch(()=>({}));msg.textContent=j.error||'Browser off';}}catch{msg.textContent='Not reachable'}timer=setTimeout(refresh,busy?400:1200);}
img.addEventListener('click',(e)=>{const r=img.getBoundingClientRect(),x=(e.clientX-r.left)*(img.naturalWidth/r.width),y=(e.clientY-r.top)*(img.naturalHeight/r.height);const d=$('dot');d.style.left=(e.clientX-r.left)+'px';d.style.top=(e.clientY-r.top)+'px';d.style.opacity=1;setTimeout(()=>d.style.opacity=0,600);post('click',{x,y});});
$('send').onclick=()=>{const t=$('txt').value;if(!t)return;$('txt').value='';post('type',{text:t});};
$('txt').addEventListener('keydown',(e)=>{if(e.key==='Enter'){e.preventDefault();const t=$('txt').value;$('txt').value='';t?post('type',{text:t}).then(()=>post('key',{key:'Enter'})):post('key',{key:'Enter'});}});
$('eye').onclick=()=>{$('txt').type=$('txt').type==='password'?'text':'password'};
document.querySelectorAll('[data-k]').forEach(b=>b.onclick=()=>post('key',{key:b.dataset.k}));
$('up').onclick=()=>post('scroll',{dy:-500});$('down').onclick=()=>post('scroll',{dy:500});$('reload').onclick=()=>post('reload');$('back').onclick=()=>post('back');
$('go').onclick=()=>{const u=$('url').value.trim();if(u){$('url').blur();post('open',{url:u});}};
$('url').addEventListener('focus',()=>urlFocus=true);$('url').addEventListener('blur',()=>urlFocus=false);$('url').addEventListener('keydown',e=>{if(e.key==='Enter')$('go').click()});
const q=new URLSearchParams(location.search).get('open');if(q)post('open',{url:q});else refresh();
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
</script></body></html>`;
