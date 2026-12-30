#!/usr/bin/env node
// Stage gate for chat UI changes: renders fixed scenarios (phone + wide) in headless Firefox with the REAL style.css and ct-kit,
// runs geometry/contrast assertions inside each page, saves screenshots, and exits non-zero on any failure.
//   node scripts/ui-verify.mjs [scenario-name ...]      → screenshots in /tmp/ui-verify/
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { historyReply, boardReply } from "../test/fixtures/kit-render-replies.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pub = path.join(root, "public");
const out = "/tmp/ui-verify"; fs.mkdirSync(out, { recursive: true });
const { kitMain } = await import(path.join(pub, "ct-kit.mjs"));
const CL = "</" + "script>";
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

// A real kit view in a frame; the page grows the frame from the view's own height reports, exactly like the app does.
const kitDoc = (markup) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>:root{color-scheme:dark;--canvas:#000;--tile:#121212;--soft:#1a1a1a;--text:#f2f2f2;--muted:#999;--line:#262626;--aur1:#8a7cf0;--lx:0;--ly:0}</style><script>window.__VIEW_ID="v1";window.__VIEW_MAX=600;(${kitMain.toString()})();${CL}</head><body>${markup}</body></html>`;
const markupView = (markup, slim) => `<div class="ct-w ct-view ct-view-ready${slim ? " ct-view-slim" : ""}"><iframe class="ct-view-frame" style="height:44px;color-scheme:dark" data-kit="1" srcdoc="${esc(kitDoc(markup))}"></iframe></div>`;
const view = (code, slim) => markupView(`<script>${code}${CL}`, slim);
const checks = `<div class="ct-w ct-checks"><span class="ct-ck" data-s="ok" style="--i:0"><span class="ct-st-ico"></span>Pushed<b>committed</b></span><span class="ct-ck" data-s="wait" style="--i:1"><span class="ct-st-ico"></span>Live<b>after reply</b></span></div>`;
const bub = (inner, cls = "") => `<div class="ct-turn"><div class="ct-assistant ${cls}"><div class="ct-text">${inner}</div></div></div>`;
const bubV = (text, v, cls = "") => `<div class="ct-turn"><div class="ct-assistant ${cls}"><div class="ct-text"><p>${text}</p>${v}</div></div></div>`; // views sit inside .ct-text, as in the app
const user = (t) => `<div class="ct-turn"><div class="ct-user">${t}</div></div>`;
const KNOW = `kit.know({"Should know":["**Not checked:** a long line of text that should wrap inside the panel without clipping at the edge.","**Second:** more."],"Can know":["**File:** x"]});`;
// Reproduce a reply folded after mounting but before iframe load, then opened again.
const hiddenReply = (markup) => `<div id="kit-history" style="display:none">${bubV("Preview ready.", markupView(markup))}</div><script>setTimeout(()=>{window.__hiddenKitEvents=(window.__renderEvents||[]).slice();window.__hiddenKitHeights=(window.__heightEvents||[]).slice();document.getElementById("kit-history").style.display=""},350);${CL}`;

const SCEN = {
  ...Object.fromEntries(['claude', 'codex', 'together'].map(provider => [`chat-recovery-${provider}`, `<style>#chat-fixture{height:640px;max-height:90vh;min-height:0}.ct-chat-surface{position:relative}</style><section class="ct-chat-surface" id="chat-fixture"></section><script type="module" src="/chat-recovery-fixture.mjs">${CL}`])),
  'chat-recovery-claude-unaccepted': `<style>#chat-fixture{height:640px;max-height:90vh;min-height:0}.ct-chat-surface{position:relative}</style><section class="ct-chat-surface" id="chat-fixture"></section><script type="module" src="/chat-recovery-fixture.mjs">${CL}`,
  'island-deck': `<style>#claude-screen{height:640px;max-height:92vh;display:flex;flex-direction:column}</style><section id="claude-screen" class="claude-screen"></section><script type="module" src="/qa/island-deck-fixture.mjs">${CL}`,
  'fun-manage': `<style>#claude-screen{height:640px;max-height:92vh;display:flex;flex-direction:column}</style><section id="claude-screen" class="claude-screen"></section><script type="module" src="/qa/fun-manage-fixture.mjs">${CL}`,
  'island-steer': `<style>#claude-screen{height:640px;max-height:92vh;display:flex;flex-direction:column}</style><section id="claude-screen" class="claude-screen"></section><script type="module" src="/qa/island-steer-fixture.mjs"></script>`,
  'chat-switcher-open': `<style>#claude-screen{height:640px;max-height:92vh;display:flex;flex-direction:column}</style><section id="claude-screen" class="claude-screen"></section><script type="module" src="/chat-switcher-fixture.mjs">${CL}`,
  'chat-switcher-pick': `<style>#claude-screen{height:640px;max-height:92vh;display:flex;flex-direction:column}</style><section id="claude-screen" class="claude-screen"></section><script type="module" src="/chat-switcher-fixture.mjs">${CL}`,
  "kit-history-hidden": hiddenReply(historyReply),
  "kit-board-hidden": hiddenReply(boardReply),
  "kit-board-resize": `<div id="kit-history" style="width:300px">${bubV("Preview ready.", markupView(boardReply))}</div><script>setTimeout(()=>document.getElementById("kit-history").style.width="100%",350);${CL}`,
  "kit-fluid": `<div id="kit-history" style="width:300px">${bubV("Kit.", markupView(`<script>kit.board([{title:"Drive",value:"dry · 38°",tone:"ok",ring:0.85,peek:()=>kit.note("x")},{title:"Air",value:"37/100",ring:0.37,peek:()=>kit.note("y")},{title:"Flat",value:"5",spark:[5,5,5]},{title:"Wind",value:"37 mph",bar:0.9}]);kit.chart("line","Temps",[["10p",33],["12a",32],["2a",30],["4a",28],["6a",24],["8a",30],["10a",43]]);kit.chart("donut","Change",[["A",5],["B",-3]]);kit.tabs({"One":()=>kit.note("short"),"Two":()=>{kit.note("a");kit.note("b");kit.note("c")}});</script>`))}</div><script>const D=()=>document.querySelector("iframe").contentDocument;window.__kf={};setTimeout(()=>{const d=D(),t=[...d.querySelectorAll(".k-board>.k-tile")];window.__kf.minis=t.map(x=>!!x.querySelector(".k-mini"));window.__kf.first=t[0];t[0].click();setTimeout(()=>{t[0].click();setTimeout(()=>{window.__kf.same=D().querySelector(".k-board>.k-tile")===window.__kf.first;const ax=[...d.querySelectorAll(".k-chart")[0].querySelectorAll("text.k-axis")].map(x=>x.textContent);window.__kf.axis=ax;window.__kf.donutAsBar=!!d.querySelectorAll(".k-chart")[1].querySelector(".k-barm")&&!d.querySelectorAll(".k-chart")[1].querySelector(".k-slice");const tb=d.querySelectorAll(".k-tabs button")[1];const body=tb.closest(".k-card").lastElementChild;const h0=body.offsetHeight;tb.click();window.__kf.tabHeld=body.offsetHeight===h0;window.__kf.done=true},700)},500)},900);${CL}`,
  "kit-board-open-resize": `<div id="kit-history" style="width:300px">${bubV("Preview ready.", markupView(boardReply))}</div><script>const tile=()=>document.querySelector("iframe").contentDocument.querySelector(".k-tile");setTimeout(()=>{tile().click();window.__boardOpened=!!document.querySelector("iframe").contentDocument.querySelector(".k-tile.on")},180);setTimeout(()=>document.getElementById("kit-history").style.width="100%",350);setTimeout(()=>tile().click(),500);${CL}`,
  "kit-fold-hidden": hiddenReply(`<script>kit.title("Details");for(let i=0;i<10;i++)kit.note("Item "+(i+1)+": "+"A longer detail that wraps across lines. ".repeat(3));${KNOW}${CL}`),
  "kit-error-render": bubV("Preview unavailable.", markupView(`<script>kit.title("Preview");throw new TypeError("Fixture failure");${CL}`)),
  "tv-wall": `<style>body{padding:0!important}body>main{display:block!important;max-width:none!important;margin:0!important;padding:0!important}</style><script type="module">import { wallHtml } from "/tv-wall.mjs"; const w = {"at":"2026-01-06T23:40:00.000Z","tz":"America/Chicago","next":{"start":"2026-01-07T19:00:00.000Z","end":"2026-01-08T04:00:00.000Z","ot":false,"where":"Store 1","now":false},"upcoming":[{"at":"2026-01-07T03:40:00.000Z","title":"Last caffeine","body":"Bed at 3:40 AM"},{"at":"2026-01-07T08:40:00.000Z","title":"Wind down","body":"Bed at 3:40 AM"},{"at":"2026-01-07T09:40:00.000Z","title":"Bedtime","body":"Up at 12:40 PM"},{"at":"2026-01-07T18:40:00.000Z","title":"Time to get ready","body":"Leave by 12:50 PM for 1:00 PM at Store 1."},{"at":"2026-01-07T18:50:00.000Z","title":"Leave now","body":"Shift starts 1:00 PM at Store 1."},{"at":"2026-01-07T23:00:00.000Z","title":"Meal break","body":"Until 6:00 PM."}],"cash":{"syncedAt":"2026-01-06T23:00:00.000Z","today":12.5,"week":96,"dayCap":18,"weekCap":125,"lines":[{"name":"Food","cap":40,"spent":22},{"name":"Fuel","cap":20,"spent":20},{"name":"Other","cap":10,"spent":0}],"bets":5},"sleep":{"last":360,"avg":385,"goal":450,"nights":7},"ot":{"done":1,"total":4,"next":"2026-01-12"}}; const r = document.createElement("div"); r.id = "tv-wall"; r.innerHTML = wallHtml(w, Date.parse(w.at)); document.body.append(r);</script>`,
  "tv-mode": `<script>document.documentElement.dataset.tv="1"</script><style>body{padding:0!important}body>main{display:block!important;max-width:none!important;width:auto!important;margin:0!important;padding:0!important}</style><div class="desktop"><aside id="sidebar" class="sidebar"><nav class="main-nav"><button class="nav-item">Home</button></nav></aside><div class="desktop-main"><header class="topbar"><strong>Desktop</strong></header><main id="main-content"><section id="claude-screen" class="claude-screen"><div class="ct-chat-surfaces"><section class="ct-chat-surface"><header class="ct-head"><button class="ct-top">Chat</button></header><section class="ct-pane ct-claude"><div class="ct-log">${user("Plan tomorrow")}${bubV("Here's tomorrow.", checks)}${user("And the week?")}${bubV("Here's the week.", view(`kit.title("Week","Dec 7");kit.stats([["$104","spent","warn"],["1/4","OT"]]);kit.know({"Should know":["x"]});`))}</div><form class="ct-compose"><div class="ct-compose-row"><textarea class="ct-input">x</textarea></div></form></section></section></div><div class="ct-dock"><button>Claude</button></div></section></main></div></div>`,
  // Dec 28: the owner's 7-column Walmart order table ran off the right edge on the phone. Wide tables must fit the frame.
  "kit-table-wide": bubV("Order.", view(`kit.title("Dec 8 delivery");kit.table(["#","Item","Walmart ID","Qty","Unit","Paid","~Before 10%"],[[1,"Great Value Real Bacon Pieces, 9 oz","51002252",1,"each","$5.73","$6.37"],[2,"Sargento Reserve Aged White Cheddar, 10 sl","969671981",1,"each","$2.91","$3.23"],[3,"Clear American Blue Raspberry, 33.8 oz","19168762566",2,"each","$1.50","$1.67"]],{search:true});kit.table(["Day","Amount"],[["Dec 1","$30"],["Dec 2","$12"]]);`)),
  "reply-short": user("Short question") + bub("<p>Short answer.</p>"),
  "reply-long": bub("<p>" + "A longer reply that has to wrap across several lines inside the bubble. ".repeat(6) + "</p>"),
  "reply-checks": bubV("Opening sentence.", checks),
  "reply-slim-view": bubV("Opening sentence.", view(KNOW, true)),
  "reply-wide-view": bubV("Opening sentence.", view(`kit.title("Board","sub");kit.stats([["85","commits"],["3","bad","bad"]]);kit.chart("bar","Hours",[["Mon","8h"],["Tue","6h"],["Wed","9h"]]);` + KNOW)),
  "know-surface": bubV("Opening sentence.", view(`kit.note("**Not checked:** the phone layout — needed info stays on the surface, never behind the (i).","warn");kit.know({"Can know":["**File:** x"]});`, true)),
  "know-open": bubV("Opening sentence.", view(KNOW + `document.querySelector(".k-info").click();`, true)),
  "pair-long": user("A long message from the user that has to wrap over several lines inside the blue bubble. ".repeat(3)) + bub("<p>" + "And a long reply that also wraps. ".repeat(8) + "</p>"),
  "compose-one-line": `<form class="ct-compose ct-has-text"><div class="ct-compose-row"><textarea class="ct-input" style="height:40px">Short</textarea><button class="ct-send" type="button">&#8593;</button></div></form>`,
  "compose-multi": `<form class="ct-compose ct-multi ct-has-text"><div class="ct-compose-row"><textarea class="ct-input" style="height:132px">A much longer message that wraps over several lines of the message box so the box has to grow taller than one line.</textarea><button class="ct-send" type="button">&#8593;</button></div></form>`,
  // Real-DOM scenarios: the app's own markup and modules, never a copy (copies passed on Dec 6 while the app was still broken).
  "launcher-real": `<style>#launcher-fixture .sidebar{position:static!important;display:block!important;height:auto!important}#launcher-fixture .mobile-nav{position:static!important}</style><div id="launcher-fixture"></div><script type="module" src="/qa/launcher-fixture.mjs">${CL}`,
  "multitap-real": `<style>#mt-fixture{height:520px;max-height:80vh;min-height:0}.ct-chat-surface{position:relative}</style><section class="ct-chat-surface" id="mt-fixture"></section><script type="module" src="/qa/multitap-fixture.mjs">${CL}`,
  "chat-view-real": `<style>#chat-fixture{height:680px;max-height:92vh;min-height:0}.ct-chat-surface{position:relative}</style><section class="ct-chat-surface" id="chat-fixture"></section><script type="module" src="/qa/chat-view-fixture.mjs">${CL}`,
  "board-open": bubV("Opening sentence.", view(`kit.title("Everything","sub");kit.board([{title:"Betting",value:"$80",tone:"bad",bar:1,peek:()=>{kit.note("**Cap** text","bad");kit.table(["Day","Amount"],[["Dec 1","$30"]]);}},{title:"Gas",value:"$119",tone:"warn",ring:.6,peek:()=>kit.progress("Gas",119,200)},{title:"Food",value:"$74",tone:"ok",spark:[1,3,2]}]);` + KNOW + `setTimeout(()=>document.querySelector(".k-tile").click(),300);`)) + `<p class="after">Text after the view</p>`,
  "reply-code": bub(`<p>Run this:</p><pre>npm run build && git push origin main --force-with-lease</pre>`),
  // ux tracker in a real page: taps on real markup, a private chat bubble, rage + dead taps, a screen change and an error.
  "ux-tracker": `<nav style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px"><button class="button secondary" data-view="finance" id="ux-nav">Money $120</button><button class="button" id="ux-save" onclick="this.textContent='Saved'">Save</button><button class="button secondary" id="ux-dead">Nothing</button><input id="ux-field" name="q" value="typed secret" style="width:120px"></nav>` + user("my private message 555") + `<pre id="ux-out" style="color:#ccc;font-size:12px;white-space:pre-wrap"></pre>
<script type="module">import { createTracker } from "/ux-tracker.mjs"; const sent = []; let view = "home";
const tr = createTracker({ getScreen: () => view, flushMs: 50, send: async (b) => (sent.push(b), 200) });
const $ = (q) => document.querySelector(q);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
$("#ux-save").click(); $("#ux-field").click(); $(".ct-user").click(); await wait(30);
$("#ux-dead").click(); await wait(650); // nothing changes after this tap: one dead tap
for (let k = 0; k < 4; k++) $("#ux-nav").click(); // rage taps that lead to a screen change: not dead
view = "finance"; tr.screen("finance"); setTimeout(() => { throw new TypeError("boom 42.50"); });
setTimeout(async () => { await tr.flush(); window.__ux = sent; const ev = sent.map((x) => x.value).flatMap((b) => b.e.map((e) => [e[1], ...e.slice(2).map((x, k) => typeof x === "number" && (k === 0 || e[1] === "n" && k === 1) && e[1] !== "e" ? b.i[x] : x)]));
  $("#ux-out").textContent = ev.map((e) => e.join("  ")).join("\\n"); }, 60);${CL}`,
  // kit view usage: a real view posts render + pieces, tile open/peek, tab, row, (i) and its layer, ask, and errors — ids and counts only.
  "kit-usage": `<script>addEventListener("message",(e)=>{if(e.data&&e.data.ux)(window.__kux||=[]).push(e.data.ux)});setTimeout(()=>{document.getElementById("kux").textContent=(window.__kux||[]).map((m)=>m.join("  ")).join("\\n")},950)${CL}` + bubV("Opening sentence.", view(`kit.title("Usage","sub");kit.board([{title:"Betting",value:"$80",tone:"bad",peek:()=>kit.note("Cap 555")},{title:"Gas",value:"$119"},{title:"Food",value:"$74"}]);kit.tabs({"One":()=>kit.note("first"),"Two":()=>kit.note("second")});kit.rows([{title:"Row",meta:"m",detail:"secret detail 555"}]);kit.ask(["Fix it $40","Later"]);` + KNOW + `setTimeout(()=>{const q=(s)=>document.querySelector(s),all=(s)=>[...document.querySelectorAll(s)];q(".k-board > .k-tile").click();q(".k-board > .k-tile").click();const g=all(".k-board > .k-tile")[1];g.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));setTimeout(()=>{dispatchEvent(new PointerEvent("pointerup"));all(".k-tabs button")[1].click();all(".k-row").at(-1).click();q(".k-info").click();all(".k-depth button")[1].click();all(".k-ask button")[1].click();setTimeout(()=>{throw new TypeError("boom 42.50")})},380)},250);`)) + `<pre id="kux" style="color:#ccc;font-size:12px;white-space:pre-wrap"></pre>`,
  // Status & Analytics → Usage: the digest board from tracker batches; one tile (Errors) unfolded in place, plus Kit opened.
  "account-linking": `<section class="settings-screen"><details id="account-settings-a" class="settings-card settings-disclosure" open><summary><strong>Account (Google)</strong><span id="prev-a"></span></summary><div class="settings-detail"><div id="al-a" class="account-linking"></div></div></details><details id="account-settings-b" class="settings-card settings-disclosure" open><summary><strong>Account (Manual)</strong><span id="prev-b"></span></summary><div class="settings-detail"><div id="al-b" class="account-linking"></div></div></details></section>
<script type="module">import { mountAccountLinking, summarizeAuthProviders } from "/account-linking.mjs";
const gState = summarizeAuthProviders({ uid: "u1", email: "owner@gmail.com", providerData: [{ providerId: "google.com", email: "owner@gmail.com" }] });
const pState = summarizeAuthProviders({ uid: "u2", email: "kiosk@example.com", providerData: [{ providerId: "password", email: "kiosk@example.com" }] });
const a = mountAccountLinking({ root: document.getElementById("al-a"), previewEl: document.getElementById("prev-a"), getState: async () => gState, linkGoogle: async () => gState, linkPassword: async () => gState, updatePassword: async () => gState });
const b = mountAccountLinking({ root: document.getElementById("al-b"), previewEl: document.getElementById("prev-b"), getState: async () => pState, linkGoogle: async () => pState, linkPassword: async () => pState, updatePassword: async () => pState });
await a.refresh(); await b.refresh();${CL}`,
  // Lite mode with the real module + real CSS: motion off everywhere, the working orbit light kept (owner likes it).
  "lite-real": `<div class="ct-compose ct-working" id="lite-compose" style="height:60px;position:relative"></div><div id="lite-spin" style="animation:ct-orbit 1s linear infinite;width:20px;height:20px;background:#555"></div>
<script type="module">import { startLiteMode } from "/lite-mode.mjs"; localStorage.setItem("lite-mode", JSON.stringify({ on: true, forced: true })); startLiteMode();${CL}`,
  // Real mobile shell + simulated keyboard: closing it (any way a phone or kiosk reports it) must release the squeezed layout.
  "keyboard-real": `<div id="kb-fixture"></div><textarea id="kb-box" style="width:200px;height:40px"></textarea><div id="kb-wrap" style="height:300px;overflow:hidden"><div style="height:600px"></div><textarea id="kb-box2" style="width:200px;height:40px"></textarea></div><script type="module" src="/qa/keyboard-fixture.mjs">${CL}`,
  "ux-digest": `<section class="analytics-screen"><div class="uxd-head"><h2>Usage</h2><div class="uxd-span"><button class="active">Day</button><button>Week</button></div></div><div id="ux-digest"></div></section>
<script type="module">import { digest, renderBoard } from "/ux-digest.mjs";
const T = Date.now() - 36e5, I = ["home", "home|Save|button", "claude", "home|Nothing|button", "claude|Send|button", "finance|view:finance|button", "app.mjs:120:4", "done", "v1", "render", "board", "know", "tile", "tabs", "rows", "claude|Stop generating now please|button", "error", "settings|Theme|button", "finance", "pixel-10", "phone", "webview"];
const e = [[0, "c", 1], [1, "c", 1], [2, "c", 1], [3, "r", 1, 4], [4, "d", 3], [5, "c", 3], [6, "c", 4], [7, "c", 5], [8, "c", 15], [9, "c", 17], [10, "n", 0, 2, 64000], [11, "n", 2, 18, 920000], [12, "e", "err", "TypeError", "k2j", 6, 3], [13, "e", "rej", "AbortError", "p0q", 6, 1],
  [20, "t", 1300, 9000, 7, 0, 0], [21, "t", 14500, 62000, 7, 1, 0], [22, "t", -1, 4000, 16, 0, 0], [30, "v", 8, 9, 1, 50, 0, 10, 11, 13, 14], [31, "v", 8, 12, 0], [40, "s", 18, 30000], [41, "h", 19, 20, 21, 8, 80, 412, 915, 26], [42, "l", 300, 2400, 4100], [43, "p", 12, 9000, 1400, 3, 760, 60000]];
const N = Date.now(), Hr = 36e5, opsRow = (at, outdated) => ({ at, src: { onepay: { t: at - 40 * Hr, s: "reauthorization-required" }, health: { t: at - 2 * Hr }, icloud: { t: at - Hr, s: "connected" }, hub: { t: at - 6e4, s: "running" } },
  job: { overnight: { t: at - 9 * Hr, ok: true, r: "1 shipped, 1 blocked" }, codex: { t: at - 0.4 * Hr, ok: true, r: "no change" }, checkins: { t: at - 85 * Hr, ok: false, r: "0 of 3 due today" }, reload: { t: at - 5 * Hr, ok: true, r: "restarted when idle" } },
  ins: { outdated }, q: { claude: { h5: 33, wk: 42 }, codex: { h5: 0, wk: 100, lim: true } } });
const ops = { "2026-12-08": opsRow(N - 48 * Hr, 60), "2026-12-09": opsRow(N - 24 * Hr, 65), "2026-12-10": opsRow(N - 6e5, 65) };
const td = new Date(N), today = td.getFullYear() + "-" + String(td.getMonth() + 1).padStart(2, "0") + "-" + String(td.getDate()).padStart(2, "0"), S = (k, sub = "", f = 0) => [N, k, "s", -1, sub, f], ev = (k, w, ms, sub = "") => [N, k, w, ms, sub, 0], rep = (n, x) => Array(n).fill(x);
const notify = { [today]: [...rep(9, S("chat", "", 1)), ...rep(6, ev("chat", "o", 9e4)), ev("chat", "a", 4000), ...rep(7, S("nudge", "spend")), ...rep(5, ev("nudge", "x", 6e4, "spend")), ...rep(4, S("nudge", "sleep")), ev("nudge", "o", 3e5, "sleep"),
  ...rep(6, S("shift", "before")), ...rep(3, S("checkin", "evening")), ...rep(2, ev("checkin", "o", 12e5, "evening"))] };
const local = { days: 7, replies: { day: 4, week: 21, byWho: { "_owner-local": 15, "friend-example-com": 6 } }, errors: { day: 0, week: 1 }, tokPerSec: { avg: 9.5, p50: 9.4, last: 9.8 }, firstTokenMs: { p50: 2100, p90: 6400 }, uptime: { day: 96.5, week: 92.1, checks: 1900 }, vram: { last: 0.5, avg: 0.5 }, model: "qwen3.5:4b", up: true, series: [["12-05",null,null],["12-06",null,null],["12-07",6.1,80],["12-08",6.3,91],["12-09",8.9,100],["12-10",9.5,96],["12-11",9.8,100]].map(([d,t,u]) => ({ day: "2026-" + d, replies: t ? 3 : 0, tokPerSec: t, uptime: u })) }; const d = digest([{ date: "today", data: [{ h10: [{ s: "a", t: T, i: I, e }] }] }], { ops, notify, local, screens: [{ view: "home", name: "Home" }, { view: "claude", name: "Claude" }, { view: "finance", name: "Finances" }, { view: "photos", name: "Photos" }, { view: "radar", name: "Discovery Radar" }] });
const g = renderBoard(document.getElementById("ux-digest"), d); g.querySelector('[data-ux="usage:errors"]').open = true; g.querySelector('[data-ux="usage:kit"]').open = true; g.querySelector('[data-ux="usage:ops"]').open = true; g.querySelector('[data-ux="usage:notify"]').open = true; g.querySelector('[data-ux="usage:devices"]').open = true;${CL}`,
};
const WIDTHS = [[390, 760], [900, 700]];

// Assertions run inside the page. Each returns a list of problem strings.
const probe = `(${function () {
  const bad = [], vw = document.documentElement.clientWidth;
  if (document.body.dataset.scenario === 'chat-recovery-claude-unaccepted') {
    const r = window.__chatRecovery;
    if (!r?.done || r.posts !== 1 || r.stops !== 0 || r.gets !== 1 || r.errors.length) bad.push('unconfirmed send lifecycle: ' + JSON.stringify(r));
    if (document.querySelector('.ct-input')?.value !== 'One requested message') bad.push('unconfirmed message was not restored');
    if (!document.querySelector('.ct-error')?.textContent.includes("Delivery couldn't be confirmed")) bad.push('unconfirmed delivery was not shown');
    if (document.querySelector('.ct-log')?.textContent.includes('Reconnecting…')) bad.push('settled delivery still says reconnecting');
  } else if (document.body.dataset.scenario.startsWith('chat-recovery-')) {
    const r = window.__chatRecovery;
    const together = document.body.dataset.scenario.endsWith('together');
    if (!r?.done || r.posts !== 1 || r.stops !== 0 || r.gets !== (together ? 3 : 2) || r.maxConcurrent !== 1) bad.push('recovery lifecycle: ' + JSON.stringify(r));
    if (together && !r?.keptLaggingPreview) bad.push('lagging transcript erased the partial reply');
    if (!r?.keptPartial || !r?.busyWhileRecovering) bad.push('partial answer or working state was lost during recovery');
    if (r?.errors.length) bad.push('chat runtime errors: ' + r.errors.join('; '));
    if (document.body.dataset.scenario.endsWith('codex') && r?.cancelled !== 1) bad.push('foreground did not detach stalled stream');
    if (!document.querySelector('.ct-log')?.textContent.includes('Recovered reply from the laptop.')) bad.push('saved answer was not recovered');
    if (!document.querySelector('.ct-conn')?.hidden) bad.push('retry bar remained after successful recovery');
    if (document.querySelector('.ct-compose')?.classList.contains('ct-working')) bad.push('composer remained working after recovery');
  }
  if (document.body.dataset.scenario === 'island-deck') { // island = a deck of glances; sideways moves to the next, tap opens its sheet
    const r = window.__deck;
    if (!r) bad.push('fixture did not run'); else {
      bad.push(...r.errors.map((e) => 'error: ' + e));
      if (r.first?.length !== 1 || !/^health:2h 22m slept · 15\.6k steps$/.test(r.first[0])) bad.push('island did not show the health glance: ' + JSON.stringify(r.first));
      if (r.dots !== 4) bad.push(`expected 4 deck dots, got ${r.dots}`);
      if (r.afterSwipe?.length !== 1 || !/^money:\$\d+ · .+ · stale$/.test(r.afterSwipe[0])) bad.push('swipe did not move to money: ' + JSON.stringify(r.afterSwipe));
      if (r.sheet !== 'money' || !r.sheetFrame) bad.push(`money sheet did not open (${r.sheet}, ${r.sheetTitle})`);
      if (!r.scrim) bad.push('no dim behind the sheet');
      if (!(r.sheetH > 200)) bad.push(`money sheet view did not render (${r.sheetH}px)`);
      if (r.closed !== true) bad.push('tapping the dim did not close the sheet');
      if (bad.length) bad.push('trace: ' + JSON.stringify(r.trace));
    }
  }
  if (document.body.dataset.scenario === "kit-fluid") { const r = window.__kf || {};
        if (!r.done) bad.push("fixture did not finish");
        else { if (JSON.stringify(r.minis) !== "[false,true,false,false]") bad.push("mini visuals without meaning still drawn: " + JSON.stringify(r.minis));
          if (!r.same) bad.push("opening and closing a tile rebuilt every tile (they re-pop)");
          if (r.axis.some((t) => /^0°?$/.test(t))) bad.push("temperature line chart still starts at 0: " + JSON.stringify(r.axis));
          if (!r.donutAsBar) bad.push("donut with a negative part was not switched to bars");
          if (!r.tabHeld) bad.push("tab swap jumped height instead of gliding"); } }
  if (document.body.dataset.scenario === 'fun-manage') { // entertainment overlay: taps unfold/fold, manage actions persist, Play opens the player
    const r = window.__fun;
    if (!r?.done) bad.push('fixture did not finish'); else {
      bad.push(...r.errors.map((e) => 'error: ' + e));
      const want = { gamingCard: true, gamingOverview: true, fnCard: true, fnPanel: true, fnChips: true, fnModeSwitch: true, fnTrend: true, fnBars: true, fnSessions: true, fnInsights: true, fnInCycle: true, preloaded: true, opened: true, tapSwitch: true, switchOpen: true, switchFolded: true, hideGame: true, gameHiddenStored: true, gameRowGone: true, tapPhoto: true, photoBig: true, fav: true, hidePhoto: true, photoGone: true, cycleToggle: true, musicOffStored: true, play: true, dockShown: true, sheetClosed: true };
      for (const [k, v] of Object.entries(want)) if (r[k] !== v) bad.push(`${k}: expected ${v}, got ${r[k]}` + (k === 'fnInCycle' ? ' ' + JSON.stringify(r.pills) : ''));
      if (!r.posts.some(([u, b]) => u === '/local/photos/api/manage' && b.action === 'favorite')) bad.push('favourite was not sent to Photos');
      if (!r.posts.some(([u, b]) => u === '/local/photos/api/manage' && b.action === 'memoryHide')) bad.push('hide was not sent to Photos');
    }
  }
  if (document.body.dataset.scenario === 'island-steer') { // typing while Claude works steers the running reply; the island shows a working card
    const r = window.__steer;
    if (!r?.done) bad.push('fixture did not finish: ' + JSON.stringify(r)); else {
      bad.push(...r.errors.map((e) => 'error: ' + e));
      if (r.during?.join() !== 'work') bad.push('island did not show the working card while busy: ' + JSON.stringify(r.during));
      if (!r.workText.trim()) bad.push('working card had no label');
      if (!/^\d+:\d\d$/.test(r.workTime)) bad.push('working card had no timer: ' + JSON.stringify(r.workTime));
      if (r.statusShown) bad.push('separate status line still showing under the working card');
      if (r.sendWhileTyped !== 'Send') bad.push('send button was not Send while typing during work: ' + r.sendWhileTyped);
      if (r.steer.length !== 1 || r.steer[0].text !== 'also add tests' || r.steer[0].runId !== 'run-1') bad.push('steer not posted: ' + JSON.stringify(r.steer));
      if (r.stop) bad.push('typing while working stopped the reply');
      if (!/also add tests/.test(r.bubble)) bad.push('no steer bubble in the turn');
      if (r.inputAfter) bad.push('input not cleared after steering');
      if (r.sendEmpty !== 'Stop') bad.push('empty box during work is not Stop: ' + r.sendEmpty);
      if (r.after?.includes('work')) bad.push('working card stayed after the reply ended: ' + JSON.stringify(r.after));
    }
  }
  if (document.body.dataset.scenario.startsWith('chat-switcher-')) { // six assistants fold behind one button at the start of the message box
    const r = window.__switcher;
    if (!r) bad.push('fixture did not run'); else {
      bad.push(...r.errors.map((e) => 'error: ' + e));
      if (!r.inCompose) bad.push('switcher is not inside the message box');
      if (!r.closedHidden) bad.push('assistants visible before tapping the switcher');
      if (document.querySelector('.ct-dock .ct-bead')) bad.push('assistant bar still in the dock');
      if (document.body.dataset.scenario === 'chat-switcher-open') {
        if (!r.openShown || r.beads !== 8) bad.push(`switcher did not open eight assistants (${r.beads})`);
        if (JSON.stringify(r.order) !== JSON.stringify(['claude', 'antigravity', 'grok', 'codex', 'together', 'local', 'people', 'terminal'])) bad.push(`unexpected assistant order: ${JSON.stringify(r.order)}`);
        const p = document.querySelector('.ct-switch-pop').getBoundingClientRect(), c = document.querySelector('.ct-compose').getBoundingClientRect();
        if (p.left < 0 || p.right > innerWidth + 1) bad.push('assistant bar spills off screen');
        if (p.bottom > c.top + 2) bad.push('assistant bar covers the message box');
      } else {
        if (r.afterHidden !== true) bad.push('picking an assistant did not close the bar');
        if (r.afterId !== 'people') bad.push('switcher did not show the picked assistant');
        if (!r.peopleSeat) bad.push('switcher did not move into the People message box');
      }
    }
  }
  if (document.body.dataset.scenario === "launcher-real") { // every Tools launcher in the real markup draws the orb, never the four squares
    const r = window.__launcher;
    if (!r?.done) bad.push("launcher fixture did not finish"); else {
      bad.push(...r.errors.map((e) => "error: " + e));
      const where = new Set(r.launchers.map((l) => l.where));
      if (!where.has("sidebar") || !where.has("bottom bar")) bad.push("launchers missing: " + JSON.stringify(r.launchers));
      for (const l of r.launchers) { if (l.rects) bad.push(l.where + " launcher still draws " + l.rects + " squares"); if (l.circles < 2) bad.push(l.where + " launcher is not the orb"); }
      if (!r.launchers.some((l) => l.h >= 16)) bad.push("no launcher icon is visible");
      if (r.squareGlyph) bad.push("the squares glyph is still in index.html or app.mjs");
      if (r.marks.length < 4) bad.push("app marks missing: " + r.marks.length);
      for (const m of r.marks) if (!m.orb || m.text) bad.push(m.q + " is not the orb (" + m.text + ")");
    }
  }
  if (document.body.dataset.scenario === "multitap-real") { // real message box: 3 quick taps select the whole kept draft, and are not logged as rage
    const r = window.__multitap ?? {};
    if (!r.done) bad.push("multitap fixture did not finish (at " + r.step + ")");
    for (const e of r.errors ?? []) bad.push("multitap fixture error: " + e);
    if (r.label !== "Message Claude") bad.push("multitap: message box label is " + r.label);
    if (!r.marked) bad.push("multitap: message box is not marked data-multitap");
    if (r.selStart !== 0 || r.selEnd !== r.len) bad.push(`multitap: 3 taps selected ${r.selStart}-${r.selEnd} of ${r.len}, want the whole draft`);
    if (r.after !== "new") bad.push("multitap: typing after 3 taps left " + JSON.stringify(r.after));
    if (r.rageWithDraft) bad.push("multitap: select gesture was logged as " + r.rageWithDraft + " rage tap(s)");
    if (r.rageEmpty !== 1) bad.push("multitap: 3 taps on an empty box logged " + r.rageEmpty + " rage taps, want 1");
    if (String(r.twoTapSel) !== "4,4") bad.push("multitap: 2 taps moved the selection to " + r.twoTapSel);
  }
  if (document.body.dataset.scenario === "chat-view-real") { // real chat surface: a tapped tile and the (i) must show content, not a black or hidden frame
    const r = window.__chatView;
    if (!r?.done) bad.push("chat view fixture did not finish"); else {
      bad.push(...r.errors.map((e) => "error: " + e));
      if (!r.mounted) bad.push("the real chat did not mount the reply's view");
      if (!r.inText) bad.push("view is not inside .ct-assistant .ct-text (DOM changed: update the copied scenarios too)");
      if (!r.closedShown) bad.push("view frame not visible before tapping");
      if (!r.tileOpen) bad.push("tapping a tile did not open it");
      if (!r.tileShown || !r.tileText) bad.push("opened tile is hidden or empty (opens black)");
      if (r.infoShown === false || r.infoText === false) bad.push("(i) detail is hidden or empty");
    }
  }
  if (document.body.dataset.scenario === "kit-error-render") {
    const events = window.__renderEvents || [], d = document.querySelector("iframe[data-kit]")?.contentDocument;
    if (events.length !== 1 || events[0][1] !== 0 || events[0][3] !== 1) bad.push("a real script exception was not reported as a failed render");
    if (!d?.body.textContent.includes("View error:")) bad.push("a real script exception has no visible error");
  }
  if (/^kit-(history|board|fold)-/.test(document.body.dataset.scenario)) {
    const events = window.__renderEvents || [], f = document.querySelector("iframe[data-kit]"), d = f?.contentDocument;
    if (events.length !== 1 || events[0][1] !== 1 || events[0][3] !== 0) bad.push("expected one successful Kit render without errors: " + JSON.stringify(events));
    if (window.__hiddenKitEvents?.length) bad.push("a folded reply was marked rendered before it had layout");
    if (window.__hiddenKitHeights?.length) bad.push("a folded reply sent a zero-layout height");
    if (d?.body.textContent.includes("View error:")) bad.push("history reply shows an error instead of content");
    const board = d?.querySelector(".k-board");
    if (board) {
      const width = f.contentWindow.innerWidth, want = width < 430 ? 3 : width < 720 ? 4 : 6;
      const cols = f.contentWindow.getComputedStyle(board).gridTemplateColumns.split(" ").length;
      if (cols !== want) bad.push(`revealed/resized board has ${cols} columns at ${width}px (want ${want})`);
      if (board.querySelector(".k-tile-open")) bad.push("closed tile detail was left in the board");
      if (document.body.dataset.scenario === "kit-board-open-resize" && !window.__boardOpened) bad.push("resize did not exercise an open tile");
    }
    if (document.body.dataset.scenario === "kit-fold-hidden" && !d?.querySelector(".k-fold")) bad.push("revealed tall reply did not fold into More");
  }
  const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number);
  const lum = (c) => { const [r, g, b] = rgb(c).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  for (const f of document.querySelectorAll(".ct-sheet-frame")) {
    const r = f.getBoundingClientRect(), d = f.contentDocument, body = d?.querySelector(".k-sheet .k-sheet-body");
    if (r.height < 200 || r.width < 200 || getComputedStyle(f).display === "none") bad.push(`open sheet's frame is hidden (${Math.round(r.width)}x${Math.round(r.height)}) - black nothingness`);
    if (!body || !body.children.length) bad.push("open sheet has no content");
    for (let a = f.parentElement; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).display === "none") { bad.push("an ancestor of the open frame is hidden: " + a.className); break; }
  }
  if (document.body.dataset.scenario === "board-open") { // a tapped tile unfolds its detail in place: lit tile, panel under its row, sized to its content
    const d = document.querySelector("iframe[data-kit]")?.contentDocument, p = d?.querySelector(".k-tile-open.open"), on = d?.querySelector(".k-tile.on");
    if (!p || !on) bad.push("tapping a tile did not open its detail in place");
    else { const pr = p.getBoundingClientRect(), tr = on.getBoundingClientRect(), inner = p.firstElementChild.getBoundingClientRect();
      if (pr.top < tr.bottom - 1 || pr.top > tr.bottom + 12) bad.push(`detail is not right under its tile (${Math.round(pr.top - tr.bottom)}px)`);
      if (pr.height < inner.height - 2) bad.push(`detail is cut off (${Math.round(pr.height)} < ${Math.round(inner.height)})`);
      if (pr.height > inner.height + 4) bad.push(`detail wastes space (${Math.round(pr.height)} for ${Math.round(inner.height)})`);
      if (!p.querySelector(".k-note, .k-table, table")) bad.push("detail has no content"); }
  }
  if (document.body.dataset.scenario === "ux-tracker") { // every kind of event lands, with ids only: no typed text, message text or money
    const sent = window.__ux?.map((x) => x.value), strings = JSON.stringify(sent?.map((b) => [b.i, b.e.map((e) => e.filter((v) => typeof v === "string"))]) ?? null);
    if (window.__ux?.some((x) => x.op !== "append" || !/^ux-\d{4}-\d\d-\d\d$/.test(x.ns) || !/^h\d\d$/.test(x.key))) bad.push("wrong store call " + JSON.stringify(window.__ux[0]).slice(0, 80));
    if (!sent?.length) bad.push("tracker saved nothing");
    else { const ids = sent.flatMap((x) => x.i), codes = sent.flatMap((x) => x.e.map((e) => e[1]));
      for (const want of ["home|Save|button", "home|q|text", "home|view:finance|button", "home|Nothing|button"]) if (!ids.includes(want)) bad.push("missing element id " + want + " in " + ids.join(","));
      for (const [c, what] of [["c", "taps"], ["r", "rage tap"], ["d", "dead tap"], ["n", "screen change"], ["e", "error"]]) if (!codes.includes(c)) bad.push("no " + what + " event");
      if (codes.filter((c) => c === "d").length !== 1) bad.push("dead taps: " + codes.filter((c) => c === "d").length + " (want only the Nothing button)");
      for (const leak of ["typed", "secret", "private", "555", "120", "42.5"]) if (strings.includes(leak)) bad.push("tracker leaked '" + leak + "'"); }
  }
  if (document.body.dataset.scenario === "account-linking") {
    const a = document.getElementById("al-a"), b = document.getElementById("al-b");
    if (!a?.querySelector("#account-link-password-form")) bad.push("Google account card missing Add manual password form");
    if (!b?.querySelector("#account-link-google")) bad.push("Manual account card missing Link with Google button");
    if (document.getElementById("prev-a")?.textContent !== "Google only · add password") bad.push("unexpected Google preview: " + document.getElementById("prev-a")?.textContent);
    if (document.getElementById("prev-b")?.textContent !== "Password only · link Google") bad.push("unexpected Manual preview: " + document.getElementById("prev-b")?.textContent);
    for (const card of document.querySelectorAll(".settings-card")) {
      const r = card.getBoundingClientRect();
      if (r.right > vw + 1 || card.scrollWidth > card.clientWidth + 1) bad.push("account-linking card overflows sideways at " + vw + "px");
    }
  }
  if (document.body.dataset.scenario === "lite-real") {
    const on = document.documentElement.classList.contains("lite");
    if (!on) bad.push("lite class not applied by the real module");
    if (getComputedStyle(document.getElementById("lite-spin")).animationName !== "none") bad.push("lite: animations still run");
    if (getComputedStyle(document.getElementById("lite-compose"), "::before").animationName !== "ct-orbit") bad.push("lite: working orbit light was turned off");
  }
  if (document.body.dataset.scenario === "keyboard-real") {
    const k = window.__kb ?? {};
    if (!k.done) bad.push("keyboard fixture did not finish");
    for (const e of k.errors ?? []) bad.push("keyboard fixture error: " + e);
    const at = (n) => (k.steps ?? []).find((x) => x.step === n) ?? {};
    if (!at("open").open) bad.push("keyboard: opening the keyboard did not fit the app to the visible area");
    if (at("closed-window-resize").open) bad.push("keyboard: stuck squeezed after closing (window resize only)");
    if (at("closed-no-event").open) bad.push("keyboard: stuck squeezed after closing (no event)");
    if (at("closed-no-event").vh || at("closed-window-resize").vh) bad.push("keyboard: visible-height left behind after closing");
    if (at("android-typing").open || at("android-typing").vh) bad.push("keyboard: Android/kiosk (page resizes itself) got squeezed again");
    if (k.androidWrites) bad.push(`keyboard: typing on Android rewrote the layout ${k.androidWrites}x (screen flashes)`);
    if (!k.pushed) bad.push("keyboard: fixture could not push the box up");
    if (k.afterClose) bad.push(`keyboard: box stayed pushed up ${k.afterClose}px after the keyboard closed`);
    if (k.afterBlur) bad.push(`keyboard: box stayed pushed up ${k.afterBlur}px after leaving the box`);
  }
  if (document.body.dataset.scenario === "ux-digest") { // compact board: 2 columns on a phone, 4 wide; an open tile spans its row, detail fits
    const g = document.querySelector(".uxd-board"), tiles = [...document.querySelectorAll(".uxd-tile")];
    if (!g || tiles.length !== 12) bad.push(`usage board has ${tiles.length} tiles (want 12)`);
    else { const gr = g.getBoundingClientRect(), cols = getComputedStyle(g).gridTemplateColumns.split(" ").length, want = vw <= 650 ? 2 : 4;
      if (cols !== want) bad.push(`usage board has ${cols} columns at ${vw}px (want ${want})`);
      if (gr.right > vw + 1 || g.scrollWidth > g.clientWidth + 1) bad.push("usage board overflows sideways");
      for (const t of tiles) { const r = t.getBoundingClientRect(), s = t.querySelector("summary").getBoundingClientRect();
        if (r.right > gr.right + 1) bad.push(`tile ${t.dataset.ux} sticks out`);
        if (s.height < 44) bad.push(`tile ${t.dataset.ux} tap target ${Math.round(s.height)}px`);
        if (t.open) { if (Math.abs(r.width - gr.width) > 2) bad.push(`open tile ${t.dataset.ux} does not span the row`);
          const det = t.querySelector(".uxd-detail"), dr = det.getBoundingClientRect();
          if (!det.querySelector(".uxd-bar,.uxd-nrow")) bad.push(`open tile ${t.dataset.ux} detail is empty`);
          if (dr.top < s.bottom - 1 || dr.bottom > r.bottom + 1) bad.push(`detail of ${t.dataset.ux} is not inside its tile under the header`);
          for (const b of det.querySelectorAll(".uxd-bar,.uxd-nrow")) if (b.getBoundingClientRect().right > dr.right + 1) bad.push("a detail row sticks out"); } }
      const err = document.querySelector('[data-ux="usage:errors"] strong'); if (!err || getComputedStyle(err).color === getComputedStyle(document.querySelector('[data-ux="usage:taps"] strong')).color) bad.push("new errors are not flagged");
      const ops = document.querySelector('[data-ux="usage:ops"]'); // stale-or-broken: first, full width, flagged, rows wrap inside it
      if (!ops || tiles[0] !== ops) bad.push("stale-or-broken tile is not first");
      else { const or = ops.getBoundingClientRect(); if (Math.abs(or.width - gr.width) > 2) bad.push("stale-or-broken tile does not span the board");
        if (ops.querySelectorAll(".uxd-bar").length !== 4) bad.push(`stale-or-broken lists ${ops.querySelectorAll(".uxd-bar").length} issues (want 4)`);
        if (!ops.classList.contains("uxd-bad")) bad.push("stale-or-broken is not flagged bad");
        if (!/3 days/.test(ops.textContent)) bad.push("stale-or-broken does not say how long OnePay has been stale");
        for (const n of ops.querySelectorAll(".uxd-bar-name")) if (n.scrollWidth > n.clientWidth + 1) bad.push("a stale-or-broken row is cut off"); }
      const nt = document.querySelector('[data-ux="usage:notify"]'); // notifications: per type rows, cut candidates flagged, nothing cut off
      if (!nt) bad.push("no notifications tile");
      else { const rows = [...nt.querySelectorAll(".uxd-nrow")], names = rows.map((r) => r.querySelector(".uxd-bar-name").textContent);
        if (rows.length !== 6) bad.push(`notifications lists ${rows.length} rows (want 6: 4 types + 2 nudge kinds)`);
        if (!nt.classList.contains("uxd-bad")) bad.push("a mostly-swiped notification type is not flagged");
        const spend = rows[names.indexOf("spend")], chat = rows[names.indexOf("Chat replies")];
        if (!spend?.classList.contains("uxd-bad")) bad.push("spend nudges are not flagged to cut"); if (chat?.className.match(/uxd-(warn|bad)/)) bad.push("well-opened chat replies are flagged");
        if (!/9 while in app/.test(chat?.textContent ?? "")) bad.push("chat row does not say how many came while the app was open");
        const dr = nt.querySelector(".uxd-detail").getBoundingClientRect();
        for (const r of rows) { const rr = r.getBoundingClientRect(); if (rr.right > dr.right + 1) bad.push("a notifications row sticks out"); const st = r.querySelector(".uxd-stack > span"); if (!st || st.getBoundingClientRect().width < 4) bad.push("a notifications row has no bar"); } }
      for (const [k, v] of [["ops", "4"], ["notify", "31%"], ["taps", "8"], ["errors", "4"], ["never", "2"], ["turns", "2/3"]]) { const s = document.querySelector(`[data-ux="usage:${k}"] strong`)?.textContent; if (s !== v) bad.push(`tile ${k} shows ${s} (want ${v})`); } }
  }
  if (document.body.dataset.scenario === "kit-usage") { // the view tells the chat what was used and tapped, never any text from it
    const got = window.__kux || [], has = (w, ...v) => got.some((m) => m[0] === w && v.every((x, k) => m[k + 1] === x));
    const render = got.find((m) => m[0] === "render");
    if (!render) bad.push("view posted no render event");
    else { if (render[1] !== 1) bad.push("render not marked ok"); if (!(render[2] > 0)) bad.push("render has no time");
      for (const p of ["title", "board", "tabs", "rows", "ask", "know"]) if (!render.slice(4).includes(p)) bad.push("render pieces miss " + p + ": " + render.slice(4).join(",")); }
    for (const [w, ...v] of [["tile", 0], ["peek", 1], ["tab", 1], ["row", 0], ["know", 0], ["layer", 1], ["ask", 1, 2]]) if (!has(w, ...v)) bad.push(`missing view event ${w} ${v.join(" ")}`);
    if (got.filter((m) => m[0] === "tile").length !== 1) bad.push("closing a tile counted as an open");
    if (!got.some((m) => m[0] === "err" && m[1] === "TypeError" && /^[0-9a-z]+$/.test(m[2]))) bad.push("view error not reported as name + hash");
    const flat = JSON.stringify(got); for (const leak of ["555", "secret", "boom", "42", "Fix", "Betting", "80"]) if (flat.includes(leak)) bad.push("view usage leaked '" + leak + "'");
  }
  if (document.body.dataset.scenario === "tv-wall") { // the wall fills one TV screen: nothing spills off the edges, every tile shows
    const wall = document.getElementById("tv-wall"); if (!wall) bad.push("wall did not render");
    for (const e of wall?.querySelectorAll(".tvw-tile,.tvw-up,.tvw-clock,.tvw-next,.tvw-item") || []) { const r = e.getBoundingClientRect(); if (r.right > innerWidth + 1 || r.bottom > innerHeight + 1) bad.push(`${e.className} spills off screen (${Math.round(r.right)}x${Math.round(r.bottom)})`); }
    if ((wall?.querySelectorAll(".tvw-tile").length ?? 0) < 3) bad.push("money, sleep and OT tiles missing");
  }
  if (document.body.dataset.scenario === "tv-mode") { // TV: no sidebar, top bar or message box; the live chat spans the screen
    for (const sel of ["#sidebar", ".topbar", ".ct-compose", ".ct-head", ".ct-dock"]) { const e = document.querySelector(sel); if (e && e.getBoundingClientRect().width > 0) bad.push(sel + " still visible on the TV"); }
    const lw = document.querySelector(".ct-log").getBoundingClientRect().width; if (lw < Math.min(1900, innerWidth * 0.85) - 2) bad.push(`chat only ${Math.round(lw)}px of ${innerWidth}`);
    if (getComputedStyle(document.body).cursor !== "none") bad.push("cursor shows on the TV");
  }
  for (const el of document.querySelectorAll(".ct-assistant:not(.ct-sheet-on),.ct-user")) {
    if (el.hidden || el.closest('.ct-turn[hidden]')) continue; // pending/older answers are intentionally hidden
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el), name = el.classList.contains('ct-user') ? 'ct-user' : 'ct-assistant';
    if (r.height === 0 && el.closest('.ct-folded')) continue; // real chat folds the answered user bubble
    if (r.right > vw + 1 || r.left < -1) bad.push(`${name} outside viewport (${Math.round(r.left)}..${Math.round(r.right)} of ${vw})`);
    if (el.scrollWidth > el.clientWidth + 1) bad.push(`${name} content overflows horizontally (${el.scrollWidth}>${el.clientWidth})`);
    const a = rgb(cs.backgroundColor)[3]; if (a === 0 || cs.backgroundColor === "rgba(0, 0, 0, 0)") bad.push(`${name} has no background`);
    else { const c = ratio(cs.color, cs.backgroundColor); const min = name === "ct-user" ? 2.5 : 4.5; if (c < min) bad.push(`${name} text contrast ${c.toFixed(1)} < ${min}`); }
    if (cs.borderRadius === "0px") bad.push(`${name} is not rounded`);
    if (r.width < 24 || r.height < 24) bad.push(`${name} collapsed (${Math.round(r.width)}x${Math.round(r.height)})`);
    for (const p of el.querySelectorAll("p,.ct-ck,pre")) { const q = p.getBoundingClientRect(); if (q.right > r.right + 1) bad.push(`${p.tagName.toLowerCase()} sticks out of the bubble`); }
  }
  for (const c of document.querySelectorAll(".ct-compose")) { const r = c.getBoundingClientRect(), rad = parseFloat(getComputedStyle(c).borderTopLeftRadius); if (r.height > 64 && rad >= r.height / 2 - 1) bad.push(`message box is an oval (${Math.round(rad)}px radius on ${Math.round(r.height)}px height)`); if (r.height <= 64 && rad < r.height / 2 - 2) bad.push("one-line message box is not a pill"); }
  const me = document.querySelector(".ct-user"); if (me && getComputedStyle(me).backgroundColor !== "rgb(74, 168, 245)") bad.push("user bubble is not the send-button blue: " + getComputedStyle(me).backgroundColor);
  for (const f of document.querySelectorAll("iframe[data-kit]:not(.ct-sheet-frame)")) {
    const d = f.contentDocument, h = d?.body ? Math.ceil(d.body.getBoundingClientRect().height) : 0, fh = f.getBoundingClientRect().height;
    if (!d || !d.querySelector(".k-info-row, .k-card, .k-stats, .k-title")) bad.push("view rendered nothing");
    if (h > fh + 2) bad.push(`view content clipped by its frame (${h} > ${Math.round(fh)})`);
    if (fh > h + 90) bad.push(`dead gap under view (${Math.round(fh)} frame for ${h} content)`);
    const info = d?.querySelector(".k-info"); if (info) { const ir = info.getBoundingClientRect(); if (ir.top < 0 || ir.bottom > fh + 1) bad.push("(i) button is clipped by the frame"); }
    for (const t of d?.querySelectorAll(".k-table") || []) { const c = t.closest(".k-card") || t.parentElement; if (t.getBoundingClientRect().right > c.getBoundingClientRect().right + 1 || c.scrollWidth > c.clientWidth + 1) bad.push(`table wider than its card (${Math.round(t.getBoundingClientRect().width)} > ${c.clientWidth})`); }
    if (document.body.dataset.scenario === "kit-table-wide") { const ts = d?.querySelectorAll(".k-table") || []; if (ts.length !== 2) bad.push("expected 2 tables"); else { if (!ts[1].querySelector("th")) bad.push("narrow table lost its header row"); const cell = ts[0].querySelector("td:nth-child(3)"); if (!cell || !/51002252|969671981|19168762566/.test(ts[0].textContent)) bad.push("wide table lost a column's values"); const tt = ts[0].querySelector(".k-ti"); if (ts[0].classList.contains("k-stack") && !/Bacon/.test(tt?.textContent || "")) bad.push("stacked card title is not the item name: " + (tt?.textContent || "none")); } }
    for (const e of d?.querySelectorAll(".k-know-inline,.k-card") || []) { const q = e.getBoundingClientRect(); if (q.right > f.getBoundingClientRect().width + 1) bad.push("view content wider than frame"); }
    if (document.body.dataset.scenario === "know-open" && !d.querySelector(".k-know-inline.open")) bad.push("(i) did not open its panel");
  }
  return bad;
}.toString()})()`;

const page = (name, body) => `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>.k-know-inline,.k-layers{transition:none!important}</style></head><body data-scenario="${name}" style="background:#000;margin:0;padding:12px"><main>${body}</main><img src="/hold${name.startsWith("chat-recovery-codex") || name === "chat-view-real" ? "?ms=5200" : name === "multitap-real" ? "?ms=6600" : name === "island-deck" ? "?ms=3800" : name === "island-steer" ? "?ms=5600" : name === "fun-manage" ? "?ms=9000" : name === "kit-fluid" ? "?ms=3600" : ""}" width="1" height="1" alt="">
<script>
window.__renderEvents=[];window.__heightEvents=[];
addEventListener("message",e=>{for(const f of document.querySelectorAll("iframe[data-kit]"))if(e.source===f.contentWindow&&e.data?.ctView){if(e.data.ux?.[0]==="render")window.__renderEvents.push(e.data.ux);if(e.data.h!=null)window.__heightEvents.push(e.data.h)}});
addEventListener("message",e=>{const d=e.data;if(d&&d.ctView&&d.sheet!=null){for(const f of document.querySelectorAll("iframe[data-kit]"))if(f.contentWindow===e.source){f.classList.toggle("ct-sheet-frame",!!d.sheet);f.closest(".ct-assistant").classList.toggle("ct-sheet-on",!!d.sheet);if(d.sheet){f._h0=f.style.height;f.style.height="560px"}}return}if(!d||!d.ctView||!d.h)return;for(const f of document.querySelectorAll("iframe[data-kit]"))if(f.contentWindow===e.source){f.style.height=Math.min(12000,Math.max(40,d.h))+"px";if(f.closest(".ct-view"))f.closest(".ct-view").classList.toggle("ct-view-slim",d.h<=52)}});
setTimeout(()=>{let bad;try{bad=${probe}}catch(x){bad=["probe crashed: "+x.message]}navigator.sendBeacon("/report?n="+encodeURIComponent(location.search),JSON.stringify(bad))},${name === "chat-view-real" ? 4200 : name === "multitap-real" ? 5600 : name === "kit-fluid" ? 2600 : name === "kit-board-open-resize" || name.startsWith("chat-switcher-") ? 1600 : name === "island-deck" ? 3000 : name === "island-steer" ? 4800 : name === "fun-manage" ? 8200 : name.startsWith("chat-recovery-codex") ? 4600 : 1100});
${CL}</body></html>`;

const reports = new Map(); const waiters = new Map();
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/hold") return void setTimeout(() => { res.writeHead(200, { "content-type": "image/gif" }); res.end(Buffer.from("R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==", "base64")); }, Number(u.searchParams.get("ms")) || 1800);
  if (u.pathname === "/report") { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { reports.set(new URLSearchParams(u.searchParams.get("n")).get("k"), JSON.parse(b)); res.end("ok"); }); return; }
  if (u.pathname === "/page") { const n = u.searchParams.get("s"); res.writeHead(200, { "content-type": "text/html" }); return void res.end(page(n, SCEN[n])); }
  for (const [pre, dir] of [["/qa/", "scripts/qa"], ["/fixtures/", "test/fixtures"], ["/src/", "src"]]) if (u.pathname.startsWith(pre)) { // real modules the fixtures import
    const f = path.join(root, dir, path.basename(u.pathname)); if (!fs.existsSync(f)) { res.writeHead(404); return void res.end(); }
    res.writeHead(200, { "content-type": "text/javascript" }); return void res.end(fs.readFileSync(f)); }
  if (u.pathname === '/chat-switcher-fixture.mjs') { res.writeHead(200, { 'content-type': 'text/javascript' }); return void res.end(fs.readFileSync(path.join(root, 'scripts/qa/chat-switcher-fixture.mjs'))); }
  if (u.pathname === '/chat-recovery-fixture.mjs') { res.writeHead(200, { 'content-type': 'text/javascript' }); return void res.end(fs.readFileSync(path.join(root, 'scripts/qa/chat-recovery-fixture.mjs'))); }
  const f = path.join(pub, path.normalize(u.pathname).replace(/^(\.\.[/\\])+/, ""));
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); return void res.end(); } res.writeHead(200, { "content-type": f.endsWith(".css") ? "text/css" : f.endsWith(".mjs") ? "text/javascript" : "application/octet-stream" }); res.end(d); });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const only = process.argv.slice(2), names = Object.keys(SCEN).filter((n) => !only.length || only.includes(n));
// Own throwaway profile: an open Firefox on the laptop locks the default one and every render silently failed (Dec 28).
const FXPROFILE = fs.mkdtempSync("/tmp/ui-verify-fx-");
let failed = 0;
for (const n of names) for (const [w, h] of (n.startsWith("tv-") ? [[2560, 1440]] : WIDTHS)) {
  const key = `${n}@${w}`, png = path.join(out, `${n}-${w}.png`);
  const url = `http://127.0.0.1:${port}/page?s=${n}&k=${encodeURIComponent(key)}`;
  // the report beacon carries ?k via location.search, so route it under the same key
  await new Promise((resolve) => { const p = spawn("firefox", ["--headless", "--no-remote", "--profile", FXPROFILE, "--screenshot", png, `--window-size=${w},${h}`, url], { stdio: "ignore" }); const t = setTimeout(() => p.kill(), 25000); p.on("exit", () => { clearTimeout(t); resolve(); }); });
  const bad = reports.get(key) ?? ["no report (page did not finish)"];
  if (bad.length) failed++;
  console.log(`${bad.length ? "FAIL" : "ok  "} ${key}${bad.length ? "\n       - " + bad.join("\n       - ") : ""}`);
}
server.close();
console.log(failed ? `\n${failed} scenario(s) failed. Screenshots: ${out}` : `\nAll ${names.length * WIDTHS.length} renders passed. Screenshots: ${out}`);
process.exit(failed ? 1 : 0);
