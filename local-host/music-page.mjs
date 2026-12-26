// The Music page served at /local/music. Plain HTML so it needs no build. No backticks or dollar-braces inside: it is a raw template string.
export const MUSIC_PAGE = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Music</title>
<style>
:root{color-scheme:dark;--bg:#0d0e10;--fg:#e8e9ec;--mut:#8b8f98;--line:#23252a;--card:#17181c}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--bg);color:var(--fg);font:15px system-ui,sans-serif;padding-bottom:calc(92px + env(safe-area-inset-bottom))}
header{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:calc(8px + env(safe-area-inset-top)) 10px 8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}
button,input,label.btn{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:999px;padding:8px 13px;font:inherit;touch-action:manipulation;-webkit-tap-highlight-color:transparent;cursor:pointer}
button.on{background:var(--fg);color:var(--bg)}input[type=search]{flex:1;min-width:120px;border-radius:10px;cursor:text}input[type=file]{display:none}
#grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px;padding:10px}
.al{border:0;background:none;padding:0;text-align:left;color:var(--fg);border-radius:10px}
.al img,.al .ph{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;background:var(--card);display:block}.al b{display:block;margin-top:5px;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.al small{display:block;color:var(--mut);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#msg{text-align:center;color:var(--mut);padding:18px}
.row{display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid var(--line);width:100%;background:none;border-radius:0;border-left:0;border-right:0;border-top:0;text-align:left;color:var(--fg)}
.row.now{color:#fff;background:#1d1f24}.row .t{flex:1;min-width:0}.row .t b{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.row .t small{color:var(--mut)}.row .n{color:var(--mut);width:24px;text-align:right;font-size:12px}
.star{border:0;background:none;padding:6px;font-size:18px;color:var(--mut)}.star.on{color:#e6c35c;background:none}
#detail{display:none}#detail.open{display:block}.dh{display:flex;gap:12px;padding:12px;align-items:flex-end}.dh img{width:110px;height:110px;border-radius:10px;object-fit:cover;background:var(--card)}
#login{padding:16px;max-width:460px;display:none}#login input{display:block;width:100%;margin:8px 0;border-radius:10px}
#bar{position:fixed;left:0;right:0;bottom:0;background:#121317;border-top:1px solid var(--line);padding:8px 10px calc(8px + env(safe-area-inset-bottom));display:none;z-index:8}
#bar.open{display:block}#bar .top{display:flex;align-items:center;gap:10px}#bar img{width:44px;height:44px;border-radius:8px;background:var(--card);object-fit:cover}#bar .meta{flex:1;min-width:0}#bar .meta b,#bar .meta small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#bar .meta small{color:var(--mut);font-size:12px}
#bar .ctl button{padding:8px 12px}#seek{width:100%;margin-top:6px;padding:0;accent-color:#c9ccd3}#tm{display:flex;justify-content:space-between;color:var(--mut);font-size:11px}
</style></head><body>
<header><button data-t="alphabeticalByName" class="on">Albums</button><button data-t="recent">Recent</button><button data-t="frequent">Top</button><button data-t="starred">&#9733;</button><button data-t="lists">Lists</button>
<input id="q" type="search" placeholder="Search songs and albums"><label class="btn" for="up">Upload</label><input id="up" type="file" multiple accept="audio/*,.mp3,.m4a,.flac,.ogg,.opus,.wav,.aac"></header>
<form id="login"><p><b>One-time setup.</b> Sign in with the Navidrome account you created. It stays on this laptop and never goes to your phone.</p><input id="lu" autocomplete="username" placeholder="Username"><input id="lp" type="password" autocomplete="current-password" placeholder="Password"><button class="on" type="submit">Connect</button><p id="le" style="color:#e58"></p></form>
<div id="detail"></div><div id="grid"></div><div id="msg">Loading…</div>
<div id="bar"><div class="top"><img id="ba" alt=""><div class="meta"><b id="bt"></b><small id="bs"></small></div><span class="ctl"><button id="pv">&#9198;</button> <button id="pp">&#9654;</button> <button id="nx">&#9197;</button></span></div><input id="seek" type="range" min="0" max="1000" value="0"><div id="tm"><span id="t1">0:00</span><span id="t2">0:00</span></div></div>
<audio id="a" preload="auto"></audio>
<script>
const $=s=>document.querySelector(s),a=$("#a");let tab="alphabeticalByName",page=1,next=false,busy=false,gen=0,queue=[],idx=-1,counted=false,openAlbum=null;
const T=s=>{s=Math.max(0,Math.floor(s||0));return Math.floor(s/60)+":"+String(s%60).padStart(2,"0")};
function h(tag,props,...kids){const e=document.createElement(tag);for(const k in props||{}){if(k==="class")e.className=props[k];else if(k.startsWith("on"))e.addEventListener(k.slice(2),props[k]);else e.setAttribute(k,props[k])}for(const c of kids)if(c!=null)e.append(c);return e}
async function api(path,opt){const r=await fetch(path,opt),j=await r.json().catch(()=>({}));if(!r.ok){const e=new Error(j.error||r.status);e.nologin=j.error==="nologin";throw e}return j}
const post=(action,body)=>api("/local/music/api/manage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action,...body})});
const art=id=>id?"/local/music/art/"+encodeURIComponent(id):"";
function needLogin(){$("#login").style.display="block";$("#grid").replaceChildren();$("#msg").textContent=""}
function tile(al){return h("button",{class:"al",onclick:()=>showAlbum(al.id)},al.art?h("img",{loading:"lazy",src:art(al.art),alt:""}):h("div",{class:"ph"}),h("b",{},al.name||"Untitled"),h("small",{},[al.artist,al.year].filter(Boolean).join(" · ")))}
function songRow(s,list,i){const now=queue[idx]&&queue[idx].id===s.id;const star=h("button",{class:"star"+(s.starred?" on":""),"aria-label":"Favorite",onclick:async e=>{e.stopPropagation();s.starred=!s.starred;star.classList.toggle("on",s.starred);try{await post(s.starred?"star":"unstar",{ids:[s.id]})}catch{s.starred=!s.starred;star.classList.toggle("on",s.starred)}}},"★");
 return h("div",{class:"row"+(now?" now":""),role:"button",tabindex:"0",onclick:()=>play(list,i)},h("span",{class:"n"},s.track||i+1),h("span",{class:"t"},h("b",{},s.title||"Untitled"),h("small",{},[s.artist,s.plays?s.plays+(s.plays===1?" play":" plays"):""].filter(Boolean).join(" · "))),h("small",{},T(s.duration)),star)}
async function load(reset){if(busy)return;if(reset){gen++;page=1;next=true;$("#grid").replaceChildren();closeDetail()}if(!next)return;busy=true;const g=gen;$("#msg").textContent="Loading…";
 try{if(tab==="lists"){const j=await api("/local/music/api/playlists");if(g!==gen)return;const grid=$("#grid");grid.style.display="block";for(const l of j.playlists)grid.append(h("button",{class:"row",onclick:()=>showList(l.id)},h("span",{class:"t"},h("b",{},l.name),h("small",{},l.songs+" songs"))));next=false;$("#msg").textContent=j.playlists.length?"":"No playlists yet. Ask in chat to make one.";return}
  const j=await api("/local/music/api/albums?"+new URLSearchParams({type:tab,page}));if(g!==gen)return;const grid=$("#grid");grid.style.display="";for(const al of j.albums)grid.append(tile(al));
  if(tab==="starred"&&j.songs&&j.songs.length){grid.style.display="block";const wrap=h("div");j.songs.forEach((s,i)=>wrap.append(songRow(s,j.songs,i)));grid.append(wrap)}
  next=!!j.next;page=j.next||page;$("#msg").textContent=grid.children.length?"":(tab==="alphabeticalByName"?"No music yet. Tap Upload, or ask me in chat to add some.":"Nothing here yet.")}
 catch(e){if(e.nologin)needLogin();else $("#msg").textContent=e.message}finally{busy=false}}
function closeDetail(){$("#detail").classList.remove("open");$("#detail").replaceChildren();$("#grid").hidden=false;openAlbum=null}
function detail(title,sub,artId,songs,onPlay){const d=$("#detail");d.replaceChildren();$("#grid").hidden=true;d.classList.add("open");
 d.append(h("div",{class:"dh"},artId?h("img",{src:art(artId),alt:""}):h("div"),h("div",{},h("b",{style:"font-size:18px"},title),h("br"),h("small",{style:"color:#8b8f98"},sub||""),h("br"),h("button",{class:"on",onclick:()=>play(songs,0)},"Play all"),h("button",{onclick:closeDetail},"Back"))));
 songs.forEach((s,i)=>d.append(songRow(s,songs,i)));$("#msg").textContent=songs.length?"":"Empty."}
async function showAlbum(id){try{const j=await api("/local/music/api/album/"+encodeURIComponent(id));openAlbum=j;detail(j.name,[j.artist,j.year].filter(Boolean).join(" · "),j.art,j.songList)}catch(e){$("#msg").textContent=e.message}}
async function showList(id){try{const j=await api("/local/music/api/playlist/"+encodeURIComponent(id));detail(j.name,j.songList.length+" songs",j.songList[0]&&j.songList[0].art,j.songList)}catch(e){$("#msg").textContent=e.message}}
function play(list,i){queue=list.slice();idx=i;start()}
function start(){const s=queue[idx];if(!s)return;counted=false;a.src="/local/music/stream/"+encodeURIComponent(s.id);a.play().catch(()=>{});
 $("#bar").classList.add("open");$("#bt").textContent=s.title||"";$("#bs").textContent=[s.artist,s.album].filter(Boolean).join(" · ");$("#ba").src=art(s.art);
 post("scrobble",{ids:[s.id],now:true}).catch(()=>{});
 if("mediaSession"in navigator){navigator.mediaSession.metadata=new MediaMetadata({title:s.title||"",artist:s.artist||"",album:s.album||"",artwork:s.art?[{src:art(s.art),sizes:"400x400"}]:[]})}
 document.querySelectorAll(".row.now").forEach(r=>r.classList.remove("now"))}
const step=d=>{if(!queue.length)return;const n=idx+d;if(n<0||n>=queue.length){if(d>0)a.pause();return}idx=n;start()};
$("#pp").onclick=()=>a.paused?a.play():a.pause();$("#pv").onclick=()=>a.currentTime>4?(a.currentTime=0):step(-1);$("#nx").onclick=()=>step(1);
a.addEventListener("play",()=>$("#pp").innerHTML="&#9208;");a.addEventListener("pause",()=>$("#pp").innerHTML="&#9654;");
a.addEventListener("ended",()=>{if(!counted){counted=true;post("scrobble",{ids:[queue[idx].id]}).catch(()=>{})}step(1)});
a.addEventListener("timeupdate",()=>{const d=a.duration||queue[idx]?.duration||0;$("#t1").textContent=T(a.currentTime);$("#t2").textContent=T(d);if(d)$("#seek").value=Math.round(a.currentTime/d*1000);
 if(!counted&&d&&a.currentTime>Math.min(d*.5,240)){counted=true;post("scrobble",{ids:[queue[idx].id]}).catch(()=>{})}});
$("#seek").oninput=e=>{const d=a.duration||0;if(d)a.currentTime=e.target.value/1000*d};
if("mediaSession"in navigator){for(const [k,f]of[["play",()=>a.play()],["pause",()=>a.pause()],["previoustrack",()=>step(-1)],["nexttrack",()=>step(1)]])try{navigator.mediaSession.setActionHandler(k,f)}catch{}}
document.querySelectorAll("header [data-t]").forEach(b=>b.onclick=()=>{document.querySelectorAll("header [data-t]").forEach(x=>x.classList.toggle("on",x===b));tab=b.dataset.t;$("#q").value="";load(true)});
let qt=null;$("#q").oninput=e=>{clearTimeout(qt);const v=e.target.value.trim();qt=setTimeout(async()=>{if(!v){load(true);return}gen++;closeDetail();try{const j=await api("/local/music/api/search?q="+encodeURIComponent(v)),grid=$("#grid");grid.style.display="block";grid.replaceChildren();
 if(j.albums.length){const g=h("div",{style:"display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px;padding:10px"});j.albums.forEach(al=>g.append(tile(al)));grid.append(g)}j.songs.forEach((s,i)=>grid.append(songRow(s,j.songs,i)));$("#msg").textContent=j.albums.length||j.songs.length?"":"No matches."}catch(err){$("#msg").textContent=err.message}},300)};
$("#login").onsubmit=async e=>{e.preventDefault();$("#le").textContent="";try{await api("/local/music/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({user:$("#lu").value,password:$("#lp").value})});$("#lp").value="";$("#login").style.display="none";load(true)}catch(err){$("#le").textContent=err.message}};
$("#up").onchange=async e=>{const files=[...e.target.files];let ok=0;for(let i=0;i<files.length;i++){$("#msg").textContent="Uploading "+(i+1)+" of "+files.length+": "+files[i].name;try{await api("/local/music/api/upload?name="+encodeURIComponent(files[i].name),{method:"POST",body:files[i]});ok++}catch(err){$("#msg").textContent=files[i].name+": "+err.message;await new Promise(r=>setTimeout(r,1800))}}
 e.target.value="";$("#msg").textContent=ok+" of "+files.length+" added. They appear in about a minute.";setTimeout(()=>load(true),6000)};
addEventListener("scroll",()=>{if(innerHeight+scrollY>document.body.scrollHeight-400)load()});
(async()=>{const id=new URLSearchParams(location.search).get("album");await load(true);if(id)showAlbum(id)})();
</script></body></html>`;
