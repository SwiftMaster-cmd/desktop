// Photos: view Immich photos and videos in the Desktop. Owner-only (same boundary as /local/health).
// The Immich API key stays on this laptop (data-hub-runtime/immich-key.json) and is never sent to the browser.
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { codexAccessError } from "./codex-tools.mjs";

const ID = /^[0-9a-f-]{36}$/i;
const MEM_POS = ["a selfie or portrait of a person", "friends or family together", "a plate of food or a meal", "a pet animal", "outdoor scenery or a trip", "a party, holiday or celebration", "a cozy room or a gaming setup"];
const MEM_NEG = ["a credit card or bank card", "a document, letter or form", "a receipt", "a brochure or pamphlet", "a screenshot or photo of a screen with text"];

export function createPhotos(env = {}) {
  const base = (env.IMMICH_URL ?? "http://127.0.0.1:2283").replace(/\/$/, "");
  const keyFile = env.IMMICH_KEY_FILE ?? join(env.DATA_DIR ?? ".", "..", "data-hub-runtime", "immich-view-key.json");
  let key = null;
  async function apiKey() { if (!key) key = JSON.parse(await readFile(keyFile, "utf8")).apiKey; return key; }
  async function setKey(k) {
    key = String(k ?? "").trim(); if (!/^[A-Za-z0-9_-]{20,200}$/.test(key)) { key = null; throw Object.assign(new Error("That doesn't look like an Immich key."), { status: 400 }); }
    const r = await immich("/search/metadata", { method: "POST", body: JSON.stringify({ page: 1, size: 1 }) }, { "content-type": "application/json" });
    const first = r.ok ? ((await r.json()).assets?.items ?? [])[0] : null;
    const t = first && (await immich(`/assets/${first.id}/thumbnail?size=thumbnail`));
    if (!r.ok || (t && !t.ok)) { key = null; throw Object.assign(new Error("Key needs asset.read, asset.view, asset.download and album.read."), { status: 400 }); }
    await mkdir(join(keyFile, ".."), { recursive: true, mode: 0o700 });
    await writeFile(keyFile + ".new", JSON.stringify({ apiKey: key }), { mode: 0o600 }); await rename(keyFile + ".new", keyFile);
  }
  async function immich(path, init = {}, headers = {}) {
    return fetch(base + "/api" + path, { ...init, headers: { "x-api-key": await apiKey(), ...headers }, signal: AbortSignal.timeout(30000) });
  }
  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(body)); return true; };
  const slim = (a) => ({ id: a.id, type: a.type, name: a.originalFileName, at: a.localDateTime ?? a.fileCreatedAt, duration: typeof a.duration === "string" && a.duration !== "0:00:00.00000" ? a.duration.split(".")[0] : null, fav: !!a.isFavorite });

  async function pipe(res, r, extra = {}) {
    const h = { "cache-control": "private, max-age=3600" };
    for (const k of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified"]) { const v = r.headers.get(k); if (v) h[k] = v; }
    res.writeHead(r.status, { ...h, ...extra });
    if (!r.body) return res.end();
    Readable.fromWeb(r.body).on("error", () => res.destroy()).pipe(res);
  }

  let memo = { date: null, at: 0, body: null };
  // "Not a memory" taps from the entertainment overlay: kept on this laptop, never sent to Immich (the photo itself is untouched).
  const hiddenFile = env.PHOTOS_HIDDEN_FILE ?? join(env.DATA_DIR ?? ".", "photo-memory-hidden.json");
  const readHidden = () => readFile(hiddenFile, "utf8").then((t) => new Set(JSON.parse(t))).catch(() => new Set());
  return async function handle(req, res) {
    const u = new URL(req.url, "http://x"), p = u.pathname;
    if (p !== "/local/photos" && !p.startsWith("/local/photos/")) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? ""); if (denied) return json(res, 403, { error: denied });
    if (req.method === "POST" && p === "/local/photos/api/key") {
      try { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > 2000) throw new Error("big"); c.push(x); } await setKey(JSON.parse(Buffer.concat(c).toString()).apiKey); return json(res, 200, { ok: true }); }
      catch (e) { return json(res, e.status ?? 400, { error: e.status ? e.message : "Send {apiKey}." }); }
    }
    if (req.method === "POST" && p === "/local/photos/api/manage") {
      try {
        const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > 20000) throw new Error("big"); c.push(x); }
        const b = JSON.parse(Buffer.concat(c).toString()), ids = Array.isArray(b.ids) ? b.ids.filter((i) => ID.test(i)).slice(0, 200) : [];
        const send = async (method, path, body) => { const r = await immich(path, { method, body: JSON.stringify(body) }, { "content-type": "application/json" }); if (!r.ok) throw Object.assign(new Error(`Immich answered ${r.status}.`), { status: 502 }); return r.status === 204 ? {} : r.json().catch(() => ({})); };
        const need = () => { if (!ids.length) throw Object.assign(new Error("Send ids."), { status: 400 }); };
        let out = {};
        if (b.action === "memoryHide") { need(); const h = await readHidden(); for (const i of ids) h.add(i); await mkdir(join(hiddenFile, ".."), { recursive: true });
          await writeFile(hiddenFile + ".new", JSON.stringify([...h].slice(-5000))); await rename(hiddenFile + ".new", hiddenFile); memo = { date: null, at: 0, body: null }; }
        else if (b.action === "favorite") { need(); await send("PUT", "/assets", { ids, isFavorite: b.value !== false }); }
        else if (b.action === "archive") { need(); await send("PUT", "/assets", { ids, visibility: b.value === false ? "timeline" : "archive" }); }
        else if (b.action === "describe") { need(); await send("PUT", "/assets", { ids, description: String(b.text ?? "").slice(0, 500) }); }
        else if (b.action === "trash") { need(); await send("DELETE", "/assets", { ids, force: false }); } // recoverable in Immich's trash
        else if (b.action === "createAlbum") { const name = String(b.name ?? "").trim().slice(0, 80); if (!name) throw Object.assign(new Error("Send name."), { status: 400 }); out = await send("POST", "/albums", { albumName: name, assetIds: ids }); out = { id: out.id }; }
        else if (b.action === "addToAlbum" || b.action === "removeFromAlbum") { need(); if (!ID.test(b.album ?? "")) throw Object.assign(new Error("Bad album."), { status: 400 }); await send(b.action === "addToAlbum" ? "PUT" : "DELETE", `/albums/${b.album}/assets`, { ids }); }
        else throw Object.assign(new Error("Unknown action."), { status: 400 });
        return json(res, 200, { ok: true, count: ids.length, ...out });
      } catch (e) { return json(res, e.status ?? 400, { error: e.status ? e.message : "Send valid JSON." }); }
    }
    if (req.method !== "GET") return json(res, 405, { error: "Read only." });
    if (p === "/local/photos") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(PAGE); return true; }
    try {
      if (p === "/local/photos/api/assets") {
        const page = Math.max(1, Number(u.searchParams.get("page")) || 1), type = u.searchParams.get("type"), album = u.searchParams.get("album");
        if (album) {
          if (!ID.test(album)) return json(res, 400, { error: "Bad album." });
          const r = await immich(`/albums/${album}`); if (!r.ok) return json(res, 502, { error: `Immich answered ${r.status}.` });
          const items = (await r.json()).assets ?? []; const from = (page - 1) * 60;
          return json(res, 200, { items: items.slice(from, from + 60).map(slim), next: items.length > from + 60 ? page + 1 : null });
        }
        const body = { page, size: 60, order: "desc", withDeleted: false }; if (type === "IMAGE" || type === "VIDEO") body.type = type; if (u.searchParams.get("fav") === "1") body.isFavorite = true;
        const q = (u.searchParams.get("q") ?? "").slice(0, 80).trim(); if (q) body.originalFileName = q;
        const r = await immich("/search/metadata", { method: "POST", body: JSON.stringify(body) }, { "content-type": "application/json" });
        if (!r.ok) return json(res, 502, { error: `Immich answered ${r.status}.` });
        const a = (await r.json()).assets ?? {};
        return json(res, 200, { items: (a.items ?? []).map(slim), next: a.nextPage ? Number(a.nextPage) : null, total: a.total ?? null });
      }
      // Memories (owner Dec 30, entertainment island): photos taken around today's date in earlier years, newest year first.
      if (p === "/local/photos/api/memories") {
        const d = /^\d{4}-\d{2}-\d{2}$/.test(u.searchParams.get("date") ?? "") ? u.searchParams.get("date") : new Date().toISOString().slice(0, 10);
        if (memo.date === d && Date.now() - memo.at < 3600e3) return json(res, 200, memo.body);
        const [y, mo, da] = d.split("-").map(Number), groups = [], hidden = await readHidden();
        for (let back = 1; back <= 10; back++) {
          const mid = Date.UTC(y - back, mo - 1, da, 12), body = { page: 1, size: 12, order: "desc", withDeleted: false, type: "IMAGE", takenAfter: new Date(mid - 36 * 3600e3).toISOString(), takenBefore: new Date(mid + 36 * 3600e3).toISOString() };
          const r = await immich("/search/metadata", { method: "POST", body: JSON.stringify(body) }, { "content-type": "application/json" });
          if (!r.ok) return json(res, 502, { error: `Immich answered ${r.status}.` });
          const all = ((await r.json()).assets?.items ?? []).map(slim); if (!all.length) continue;
          // Look-back worthy only: photos that rank for a memory-like label and not for a paperwork/card/screen label (Dec 30: cards and forms surfaced).
          const smart = (query, size) => immich("/search/smart", { method: "POST", body: JSON.stringify({ query, size, type: "IMAGE", takenAfter: body.takenAfter, takenBefore: body.takenBefore }) }, { "content-type": "application/json" })
            .then(async (x) => (x.ok ? ((await x.json()).assets?.items ?? []).map((a) => a.id) : null)).catch(() => null);
          const [pos, neg] = await Promise.all([Promise.all(MEM_POS.map((q) => smart(q, 2))), Promise.all(MEM_NEG.map((q) => smart(q, 3)))]);
          if (pos.some((x) => x == null) || neg.some((x) => x == null)) continue; // no smart search: show nothing rather than unvetted photos
          const bad = new Set(neg.flat()), good = [...new Set(pos.flat())].filter((id) => !bad.has(id)), byId = new Map(all.map((a) => [a.id, a]));
          const items = good.filter((id) => !hidden.has(id)).map((id) => byId.get(id)).filter(Boolean);
          if (items.length) groups.push({ yearsAgo: back, year: y - back, count: items.length, items: items.slice(0, 6) });
        }
        memo = { date: d, at: Date.now(), body: { date: d, groups } };
        return json(res, 200, memo.body);
      }
      if (p === "/local/photos/api/albums") {
        const r = await immich("/albums"); if (!r.ok) return json(res, 502, { error: `Immich answered ${r.status}.` });
        return json(res, 200, { albums: (await r.json()).map((a) => ({ id: a.id, name: a.albumName, count: a.assetCount })) });
      }
      const m = /^\/local\/photos\/(thumb|preview|video|original)\/([0-9a-f-]{36})$/i.exec(p);
      if (m) {
        const [, kind, id] = m;
        const path = kind === "thumb" ? `/assets/${id}/thumbnail?size=thumbnail` : kind === "preview" ? `/assets/${id}/thumbnail?size=preview` : kind === "video" ? `/assets/${id}/video/playback` : `/assets/${id}/original`;
        const r = await immich(path, {}, req.headers.range ? { range: req.headers.range } : {});
        if (!r.ok && r.status !== 206) return json(res, r.status === 404 ? 404 : 502, { error: `Immich answered ${r.status}.` });
        pipe(res, r); return true;
      }
      return json(res, 404, { error: "Not found." });
    } catch (e) { if (env.PHOTOS_DEBUG) console.error(e); return json(res, 502, { error: e.code === "ENOENT" ? "nokey" : "Couldn't reach Immich." }); }
  };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Photos</title>
<style>
:root{color-scheme:dark;--bg:#0d0e10;--fg:#e8e9ec;--mut:#8b8f98;--line:#23252a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px system-ui,sans-serif}
header{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:calc(8px + env(safe-area-inset-top)) 10px 8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}
button,select,input{background:#17181c;color:var(--fg);border:1px solid var(--line);border-radius:999px;padding:8px 13px;font:inherit}
button.on{background:var(--fg);color:var(--bg)}input{flex:1;min-width:120px;border-radius:10px}
#grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:2px;padding:2px}
.t{touch-action:manipulation;-webkit-tap-highlight-color:transparent;position:relative;aspect-ratio:1;background:#17181c;overflow:hidden;border:0;padding:0;border-radius:0}.t img{width:100%;height:100%;object-fit:cover;display:block}
.t b{position:absolute;right:5px;bottom:4px;font-size:11px;font-weight:600;background:#000a;padding:1px 6px;border-radius:9px}
#msg{text-align:center;color:var(--mut);padding:18px}
#lb{position:fixed;inset:0;background:#000;z-index:9;display:none;flex-direction:column}#lb.open{display:flex}
#lb .bar{display:flex;justify-content:space-between;gap:8px;padding:calc(8px + env(safe-area-inset-top)) 10px 8px;color:var(--mut);font-size:13px;align-items:center}
#lb .st{flex:1;position:relative;overflow:hidden;touch-action:none;min-height:0}#lb .st img,#lb .st video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;transform-origin:0 0;will-change:transform;user-select:none;-webkit-user-drag:none}#lb .st video{touch-action:auto}
#lb .nav{display:flex;justify-content:space-between;padding:8px 10px calc(10px + env(safe-area-inset-bottom))}
</style></head><body>
<header><button data-f="" class="on">All</button><button data-f="IMAGE">Photos</button><button data-f="VIDEO">Videos</button><button data-f="fav">&#9733;</button><select id="al"><option value="">Albums</option></select><input id="q" type="search" placeholder="File name"></header>
<form id="kf" hidden style="padding:16px;max-width:460px"><p><b>One-time setup.</b> In Immich: Account Settings &rarr; API Keys &rarr; New key. Tick <b>asset.read, asset.view, asset.download, album.read</b>. Paste it here. It stays on this laptop.</p><input id="kv" type="password" placeholder="Immich API key" style="width:100%;margin-bottom:8px"><button class="on">Save key</button> <span id="ke"></span></form>
<div id="grid"></div><div id="msg">Loading…</div>
<div id="lb"><div class="bar"><span id="cap"></span><span><a id="dl" style="color:var(--fg)" target="_blank">Original</a> <button id="x">Close</button></span></div><div class="st" id="st"></div><div class="nav"><button id="pv">&#8592;</button><button id="nx">&#8594;</button></div></div>
<script>
const $=s=>document.querySelector(s);let items=[],page=1,next=true,busy=false,f="",album="",q="",gen=0,cur=-1;
async function load(reset){if(busy)return;if(reset){gen++;items=[];page=1;next=true;$("#grid").replaceChildren()}if(!next)return;busy=true;const g=gen;$("#msg").textContent="Loading…";
 const p=new URLSearchParams({page});if(album)p.set("album",album);else{if(f==="fav")p.set("fav","1");else if(f)p.set("type",f);if(q)p.set("q",q)}
 try{const r=await fetch("/local/photos/api/assets?"+p),j=await r.json();if(g!==gen)return;if(!r.ok)throw new Error(j.error);
  for(const a of j.items){const i=items.push(a)-1,b=document.createElement("button");b.className="t";b.innerHTML='<img loading="lazy" src="/local/photos/thumb/'+a.id+'" alt="">'+(a.type==="VIDEO"?"<b>&#9654; "+(a.duration||"")+"</b>":"");b.onclick=()=>open(i);$("#grid").append(b)}
  next=!!j.next;page=j.next||page;$("#msg").textContent=items.length?(next?"":"End"):"Nothing here"}catch(e){if(e.message==="nokey"||e.message.includes("403")){$("#kf").hidden=false;$("#msg").textContent=""}else $("#msg").textContent=e.message}busy=false;
 if(next&&document.body.scrollHeight<=innerHeight+200)load()}
let sc=1,tx=0,ty=0,node=null;const pts=new Map();let p0=null,pinch=null,lastTap=0,swipe=null;
function apply(){if(node)node.style.transform="translate("+tx+"px,"+ty+"px) scale("+sc+")"}
function clamp(){const st=$("#st"),w=st.clientWidth,h=st.clientHeight;if(sc<=1){sc=1;tx=0;ty=0}else{tx=Math.min(0,Math.max(w-w*sc,tx));ty=Math.min(0,Math.max(h-h*sc,ty))}}
function zoomAt(cx,cy,ns){ns=Math.max(1,Math.min(6,ns));tx=cx-(cx-tx)*ns/sc;ty=cy-(cy-ty)*ns/sc;sc=ns;clamp();apply()}
function open(i){if(i<0||i>=items.length)return;cur=i;const a=items[i];$("#lb").classList.add("open");const st=$("#st");st.replaceChildren();sc=1;tx=0;ty=0;
 let n;if(a.type==="VIDEO"){n=document.createElement("video");n.controls=true;n.autoplay=true;n.playsInline=true;n.src="/local/photos/video/"+a.id}else{n=document.createElement("img");n.draggable=false;n.src="/local/photos/preview/"+a.id}
 node=n;st.append(n);$("#cap").textContent=(i+1)+"/"+items.length+" · "+(a.at?new Date(a.at).toLocaleString():"")+" · "+(a.name||"");$("#dl").href="/local/photos/original/"+a.id;if(i>items.length-8)load();
 for(const j of [i-1,i+1]){const b=items[j];if(b&&b.type!=="VIDEO")new Image().src="/local/photos/preview/"+b.id}}
function close(){$("#lb").classList.remove("open");$("#st").replaceChildren();node=null}
$("#x").onclick=close;$("#pv").onclick=()=>open(cur-1);$("#nx").onclick=()=>open(cur+1);
addEventListener("keydown",e=>{if(!$("#lb").classList.contains("open"))return;if(e.key==="Escape")close();if(e.key==="ArrowLeft")open(cur-1);if(e.key==="ArrowRight")open(cur+1)});
const st=$("#st");
st.addEventListener("wheel",e=>{if(!node||node.tagName==="VIDEO")return;e.preventDefault();const r=st.getBoundingClientRect();zoomAt(e.clientX-r.left,e.clientY-r.top,sc*(e.deltaY<0?1.2:1/1.2))},{passive:false});
st.addEventListener("pointerdown",e=>{if(!node||node.tagName==="VIDEO")return;st.setPointerCapture(e.pointerId);pts.set(e.pointerId,{x:e.clientX,y:e.clientY});
 if(pts.size===2){const [a,b]=[...pts.values()];pinch={d:Math.hypot(a.x-b.x,a.y-b.y),sc};swipe=null}
 else{p0={x:e.clientX,y:e.clientY,tx,ty,t:Date.now()};swipe={x:e.clientX,y:e.clientY}}});
st.addEventListener("pointermove",e=>{if(!pts.has(e.pointerId))return;pts.set(e.pointerId,{x:e.clientX,y:e.clientY});
 if(pts.size===2&&pinch){const [a,b]=[...pts.values()],r=st.getBoundingClientRect();zoomAt((a.x+b.x)/2-r.left,(a.y+b.y)/2-r.top,pinch.sc*Math.hypot(a.x-b.x,a.y-b.y)/pinch.d)}
 else if(pts.size===1&&sc>1&&p0){tx=p0.tx+e.clientX-p0.x;ty=p0.ty+e.clientY-p0.y;clamp();apply()}});
function up(e){if(!pts.has(e.pointerId))return;pts.delete(e.pointerId);if(pts.size<2)pinch=null;
 if(pts.size===0&&swipe&&p0){const dx=e.clientX-swipe.x,dy=e.clientY-swipe.y,moved=Math.hypot(dx,dy);
  if(sc===1&&Math.abs(dx)>60&&Math.abs(dx)>Math.abs(dy)*1.5){open(cur+(dx<0?1:-1))}
  else if(sc===1&&dy>110&&Math.abs(dy)>Math.abs(dx)*1.5){close()}
  else if(moved<10&&Date.now()-p0.t<300){const now=Date.now();if(now-lastTap<320){const r=st.getBoundingClientRect();sc>1?(sc=1,tx=0,ty=0,apply()):zoomAt(e.clientX-r.left,e.clientY-r.top,3);lastTap=0}else lastTap=now}}
 swipe=null;if(!pts.size)p0=null}
st.addEventListener("pointerup",up);st.addEventListener("pointercancel",up);
document.querySelectorAll("[data-f]").forEach(b=>b.onclick=()=>{document.querySelectorAll("[data-f]").forEach(x=>x.classList.toggle("on",x===b));f=b.dataset.f;album="";$("#al").value="";load(true)});
$("#al").onchange=e=>{album=e.target.value;load(true)};let t;$("#q").oninput=e=>{clearTimeout(t);t=setTimeout(()=>{q=e.target.value.trim();load(true)},350)};
addEventListener("scroll",()=>{if(innerHeight+scrollY>document.body.scrollHeight-600)load()});
fetch("/local/photos/api/albums").then(r=>r.json()).then(j=>{for(const a of j.albums||[]){const o=document.createElement("option");o.value=a.id;o.textContent=a.name+" ("+a.count+")";$("#al").append(o)}}).catch(()=>{});
$("#kf").onsubmit=async e=>{e.preventDefault();const r=await fetch("/local/photos/api/key",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({apiKey:$("#kv").value})}),j=await r.json();if(r.ok){$("#kf").hidden=true;next=true;load(true)}else $("#ke").textContent=j.error};
load(true).then(()=>{const id=new URLSearchParams(location.search).get("open");if(id){const i=items.findIndex(a=>a.id===id);if(i>=0)open(i);else{items.unshift({id,type:"IMAGE",name:"",at:null});open(0)}}});
</script></body></html>`;
