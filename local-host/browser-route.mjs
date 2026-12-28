// /local/browser: the owner's window into the agent browser (agent-browser.mjs), so they can sign in to sites for Claude from
// the phone. Live screenshot, tap to click, type into the focused field. Owner-only (same guard as Codex). What is typed is sent
// straight to the page and never logged or kept.
import { readFileSync } from "node:fs";
import { command as defaultCommand } from "./agent-browser.mjs";

const OPS = new Set(["open", "click", "down", "up", "type", "key", "scroll", "back", "reload"]);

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
        const allowed = { open: ["url"], click: ["x", "y", "n", "text"], down: ["x", "y"], up: [], type: ["text"], key: ["key"], scroll: ["dy"], back: [], reload: [] }[m[1]];
        const clean = Object.fromEntries(allowed.filter((k) => args[k] != null).map((k) => [k, args[k]]));
        const out = await command(m[1], clean);
        return json(res, out.ok ? 200 : 502, out.ok ? { ok: true, url: out.url, title: out.title } : { error: out.error }), true;
      }
    } catch (e) { return json(res, 502, { error: `Agent browser not reachable: ${e.message}` }), true; }
    return json(res, 404, { error: "Not found." }), true;
  };
}

// Same tokens and theme boot as the chat, so this window looks like the rest of Desktop.
const TOKENS = (() => { try { return readFileSync(new URL("../public/tokens.css", import.meta.url), "utf8").replace(/<\/style/gi, ""); } catch { return ""; } })();
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">
<title>Claude's browser</title><script>try{const s=JSON.parse(localStorage.getItem('desktop.uiPreferences.v1')||'{}')||{};const p=['light','dark'].includes(s.theme)?s.theme:'system';const t=p==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):p;Object.assign(document.documentElement.dataset,{theme:t,accent:['forest','ocean','plum'].includes(s.accent)?s.accent:'forest'});document.documentElement.style.colorScheme=t}catch{}</script>
<style>${TOKENS}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{height:100%}body{margin:0;background:var(--canvas);color:var(--text);font:var(--fs-base)/1.35 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;display:flex;flex-direction:column}
button,input{font:inherit;color:inherit}button{cursor:pointer;border:0;background:none}button:active{transform:scale(.96)}
.bar{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:var(--sp-2);padding:calc(env(safe-area-inset-top) + var(--sp-2)) var(--sp-3) var(--sp-2);background:var(--chrome);backdrop-filter:saturate(1.6) blur(18px);-webkit-backdrop-filter:saturate(1.6) blur(18px);border-bottom:1px solid var(--border)}
.pill{height:36px;padding:0 var(--sp-3);border-radius:var(--r-pill);background:var(--surface);border:1px solid var(--border);display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-md);flex:none}
#chat{font-weight:600}#chat svg{width:16px;height:16px}
.addr{flex:1;min-width:0;height:36px;display:flex;align-items:center;gap:6px;padding:0 var(--sp-3);border-radius:var(--r-pill);background:var(--surface);border:1px solid var(--border)}
.addr input{flex:1;min-width:0;border:0;background:none;outline:none;font-size:var(--fs-md);color:var(--text)}.addr .lock{color:var(--muted);font-size:var(--fs-xs)}
.icon{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;color:var(--muted);flex:none}.icon svg{width:18px;height:18px}
main{flex:1;display:flex;justify-content:center;padding:var(--sp-3)}
#view{position:relative;width:100%;max-width:430px;align-self:flex-start;border-radius:var(--r-lg);overflow:hidden;background:var(--surface);border:1px solid var(--border);box-shadow:var(--card-shadow)}
#shot{display:block;color:transparent;width:100%;height:auto;min-height:240px;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-user-drag:none}
#dot{position:absolute;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;background:color-mix(in srgb,var(--text) 22%,transparent);border:2px solid color-mix(in srgb,var(--text) 70%,transparent);pointer-events:none;opacity:0;transform:scale(.6);transition:opacity .25s,transform .25s}
#dot.on{opacity:1;transform:scale(1)}#dot.hold{animation:hold 1s ease-in-out infinite}@keyframes hold{50%{transform:scale(1.35)}}
#status{position:absolute;left:50%;top:var(--sp-3);transform:translateX(-50%);padding:6px 12px;border-radius:var(--r-pill);background:var(--chrome);border:1px solid var(--border);font-size:var(--fs-xs);color:var(--muted);opacity:0;transition:opacity .2s;pointer-events:none;white-space:nowrap}
#status.on{opacity:1}
.dock{position:sticky;bottom:0;z-index:3;padding:var(--sp-2) var(--sp-3) calc(env(safe-area-inset-bottom) + var(--sp-3));background:linear-gradient(transparent,var(--canvas) 30%)}
.keys{display:flex;gap:6px;justify-content:center;margin-bottom:var(--sp-2);overflow-x:auto;scrollbar-width:none}
.keys button{height:32px;min-width:44px;padding:0 var(--sp-3);border-radius:var(--r-pill);background:var(--surface);border:1px solid var(--border);color:var(--muted);font-size:var(--fs-sm);flex:none}
.compose{max-width:430px;margin:0 auto;display:flex;align-items:center;gap:6px;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--surface);box-shadow:0 2px 12px #0000000f;padding:.35rem .35rem .35rem var(--sp-4)}
.compose input{flex:1;min-width:0;border:0;background:none;outline:none;font-size:var(--fs-base);color:var(--text);height:40px}
.compose input::placeholder,.addr input::placeholder{color:var(--muted)}
#send{width:40px;height:40px;border-radius:50%;background:var(--action);color:var(--on-action);display:grid;place-items:center;flex:none}#send svg{width:18px;height:18px}
</style></head><body>
<div class="bar"><button id="chat" class="pill" aria-label="Back to chat"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>Chat</button>
<label class="addr"><span class="lock">●</span><input id="url" inputmode="url" enterkeyhint="go" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Search or enter address"></label>
<button id="back" class="icon" aria-label="Page back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M11 6l-6 6 6 6"/></svg></button></div>
<main><div id="view"><img id="shot" alt="" draggable="false"><div id="dot"></div><div id="status" class="on">Loading…</div></div></main>
<div class="dock"><div class="keys"><button data-k="Enter">Enter</button><button data-k="Tab">Tab</button><button data-k="Backspace">⌫</button><button id="up">▲</button><button id="down">▼</button><button id="reload">↻</button></div>
<div class="compose"><input id="txt" type="password" enterkeyhint="send" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Tap a field, then type here"><button id="eye" class="icon" aria-label="Show what I type"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg></button><button id="send" aria-label="Type it"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></div></div>
<script>
const $=(i)=>document.getElementById(i),img=$('shot'),st=$('status'),dot=$('dot');let busy=0,timer=null,urlFocus=false,holding=false,stTimer;
const say=(t,ms=1800)=>{clearTimeout(stTimer);st.textContent=t;st.classList.toggle('on',!!t);if(t&&ms)stTimer=setTimeout(()=>st.classList.remove('on'),ms)};
let q0=Promise.resolve();const post=(op,b={})=>(q0=q0.then(()=>send1(op,b)));const send1=async(op,b)=>{busy++;try{const r=await fetch('/local/browser/api/'+op,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});const j=await r.json();if(j.error)say(j.error,4000);}catch(e){say('Browser not reachable',4000)}busy--;refresh();};
async function refresh(){clearTimeout(timer);if(document.hidden)return;try{const r=await fetch('/local/browser/api/shot',{cache:'no-store'});if(r.ok){const u=URL.createObjectURL(await r.blob());img.onload=()=>URL.revokeObjectURL(u);img.src=u;if(!urlFocus)$('url').value=decodeURI(r.headers.get('x-page-url')||'').replace('https://','').replace('http://','');}else{const j=await r.json().catch(()=>({}));say(j.error||'Browser off',4000)}}catch{say('Browser not reachable',4000)}timer=setTimeout(refresh,holding?350:busy?450:1200);}
const pt=(e)=>{const r=img.getBoundingClientRect();return{x:(e.clientX-r.left)*(img.naturalWidth/r.width),y:(e.clientY-r.top)*(img.naturalHeight/r.height),lx:e.clientX-r.left,ly:e.clientY-r.top}};
let downAt=0,held=null;
img.addEventListener('contextmenu',e=>e.preventDefault());
img.addEventListener('pointerdown',(e)=>{e.preventDefault();if(!img.naturalWidth)return;img.setPointerCapture?.(e.pointerId);const p=pt(e);dot.style.left=p.lx+'px';dot.style.top=p.ly+'px';dot.className='on';downAt=Date.now();holding=true;
 held=setTimeout(()=>{dot.className='on hold';say('Holding… let go to release',0)},350);post('down',{x:p.x,y:p.y});});
const release=()=>{if(!holding)return;holding=false;clearTimeout(held);const long=Date.now()-downAt>350;dot.className=long?'':'on';setTimeout(()=>dot.className='',300);if(long)say('Released');post('up');};
img.addEventListener('pointerup',release);img.addEventListener('pointercancel',release);img.addEventListener('lostpointercapture',release);
const sendText=async(enter)=>{const t=$('txt').value;$('txt').value='';if(t)await post('type',{text:t});if(enter)await post('key',{key:'Enter'});};
$('send').onclick=()=>sendText(false);
$('txt').addEventListener('keydown',(e)=>{if(e.key==='Enter'){e.preventDefault();sendText(true)}});
$('eye').onclick=()=>{const t=$('txt');t.type=t.type==='password'?'text':'password';$('eye').style.color=t.type==='password'?'':'var(--text)'};
document.querySelectorAll('[data-k]').forEach(b=>b.onclick=()=>post('key',{key:b.dataset.k}));
$('up').onclick=()=>post('scroll',{dy:-500});$('down').onclick=()=>post('scroll',{dy:500});$('reload').onclick=()=>post('reload');$('back').onclick=()=>post('back');
$('chat').onclick=()=>{if(history.length>1)history.back();else{window.close();setTimeout(()=>location.href='/',150)}};
$('url').addEventListener('focus',()=>{urlFocus=true;$('url').select()});$('url').addEventListener('blur',()=>urlFocus=false);
$('url').addEventListener('keydown',e=>{if(e.key==='Enter'){const u=$('url').value.trim();if(u){$('url').blur();post('open',{url:(!u.includes('.')||u.includes(' '))?'https://duckduckgo.com/?q='+encodeURIComponent(u):u})}}});
const q=new URLSearchParams(location.search).get('open');if(q){history.replaceState(null,'',location.pathname);say('Opening…');post('open',{url:q})}else refresh();
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
</script></body></html>`;
