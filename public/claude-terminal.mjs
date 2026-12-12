import { mountPeopleChat } from "./people-chat.mjs";
import { consumeChatStream, readChatHistory, ChatConnectionError } from "./chat-transport.mjs";
import { kitMain } from "./ct-kit.mjs";
import { vizCore, vizMain } from "./ct-viz.mjs";
import { uxEvent, viewEvent } from "./ux-tracker.mjs";
import { publishNotificationContext } from "./notification-context.mjs";
// "Claude & Terminal": chat with Claude Code and use a shell on the laptop.
// Talks to the laptop's local host (/local/*), which only answers the owner over Tailscale.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const MODES = [
  ["plan", "Read-only", "Claude can look around and plan, but not change anything."],
  ["acceptEdits", "Edit files", "Claude can edit files; commands that change things are refused."],
  ["auto", "Auto", "Claude decides, with safety checks, what it can run without asking."],
  ["bypassPermissions", "Full access", "Claude can run anything on the laptop without asking."],
];
const SEND_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const STOP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';
// Show/hide with a short exit animation (.ct-leaving), honoring reduced motion.
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function reveal(node, open) {
  clearTimeout(node._leaveTimer);
  if (open) { node.classList.remove("ct-leaving"); node.hidden = false; return; }
  if (node.hidden) return;
  if (reduceMotion()) { node.hidden = true; return; }
  node.classList.add("ct-leaving");
  node._leaveTimer = setTimeout(() => { node.hidden = true; node.classList.remove("ct-leaving"); }, 160);
}
const isOpen = (node) => !node.hidden && !node.classList.contains("ct-leaving");
const post = (path, value) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value ?? {}) });
const pref = (k, v) => { try { if (v === undefined) return localStorage.getItem("ct." + k); localStorage.setItem("ct." + k, v); } catch {} };

// ---------- Scramble: letters flicker through random glyphs and settle, one after another ----------
const GLYPHS = "abcdefghijkmnopqrstuvwxyz#%&*+=?<>/";
const glyph = () => GLYPHS[(Math.random() * GLYPHS.length) | 0];
function scrambleTo(node, target, onDone) {
  cancelAnimationFrame(node._scr);
  if (reduceMotion()) { node.textContent = target; onDone?.(); return; }
  const from = node.textContent, n = Math.max(from.length, target.length);
  const dur = Math.min(1300, 300 + target.length * 6), band = 14, t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur), front = k * (n + band);
    let out = "";
    for (let i = 0; i < n; i++) {
      const want = target[i] ?? "";
      if (i < front - band) out += want;
      else if (i < front) out += want && /\s/.test(want) ? want : (want || from[i] ? glyph() : "");
      else out += from[i] ?? "";
    }
    node.textContent = out;
    if (k < 1) node._scr = requestAnimationFrame(step); else { node.textContent = target; onDone?.(); }
  };
  node._scr = requestAnimationFrame(step);
}
// Replies: first a scramble types in letter by letter at a steady pace — each letter locks to one glyph,
// only the newest few flicker — then a descramble front walks through, turning glyphs into the real letters.
const SCRAMBLE_CPS = 300, DESCRAMBLE_CPS = 240, FLICKER = 3, TRAIL = 45; // descramble trails the scramble by ~45 letters
const glyphAt = (g) => GLYPHS[(Math.imul(g + 1, 2654435761) >>> 0) % GLYPHS.length];
const isSpace = (c) => /\s/.test(c);
function scrambleNodes(root) {
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement.closest("code, pre, .ct-visually-hidden") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  const nodes = []; while (tw.nextNode()) nodes.push(tw.currentNode); return nodes;
}
// While streaming: letters before `cleared` are real, the rest are locked glyphs; the newest few flicker.
function scrambleRendered(root, cleared = 0) {
  const nodes = scrambleNodes(root); let total = 0;
  for (const n of nodes) total += n.data.length;
  let g = 0;
  for (const n of nodes) { let out = ""; for (const c of n.data) { out += isSpace(c) || g < cleared ? c : g < cleared + 2 || g >= total - FLICKER ? glyph() : glyphAt(g); g++; } n.data = out; }
}
// Showing a finished reply: the scramble types in and the descramble follows a little behind it.
// typeIn=false starts with everything scrambled (from letter `from` on) and only descrambles.
function decodeIn(root, typeIn = true, from = 0) {
  if (reduceMotion()) return;
  cancelAnimationFrame(root._dec);
  const nodes = scrambleNodes(root), orig = nodes.map((n) => n.data);
  const N = orig.reduce((a, d) => a + d.length, 0); if (!N) return;
  const typeMs = typeIn ? (N / SCRAMBLE_CPS) * 1000 : 0, gapMs = typeIn ? (TRAIL / SCRAMBLE_CPS) * 1000 : 0, t0 = performance.now();
  const step = (now) => {
    const t = now - t0, typing = t < typeMs, typed = typing ? (t / 1000) * SCRAMBLE_CPS : N;
    let clear = from + Math.max(0, ((t - gapMs) / 1000) * DESCRAMBLE_CPS);
    if (typing) clear = Math.min(clear, typed - FLICKER - 2);
    let g = 0;
    nodes.forEach((n, j) => {
      const d = orig[j]; let out = "";
      for (let i = 0; i < d.length; i++, g++) {
        if (g >= typed) break;
        const c = d[i];
        out += isSpace(c) || g < clear ? c : g < clear + 2 || (typing && g >= typed - FLICKER) ? glyph() : glyphAt(g);
      }
      if (n.data !== out) n.data = out;
    });
    if (typing || clear < N + 2) root._dec = requestAnimationFrame(step); else nodes.forEach((n, j) => { n.data = orig[j]; });
  };
  root._dec = requestAnimationFrame(step);
}
const briefCache = new Map();
const briefFor = (text) => {
  if (!briefCache.has(text)) briefCache.set(text, post("/local/claude/brief", { text }).then((r) => (r.ok ? r.json() : {})).then((j) => j.brief || "").catch(() => ""));
  return briefCache.get(text);
};

// ---------- Rich message rendering ----------
// Safe by construction: every piece of text is escaped first, then a small set of formats is added back.
// Understands: tiers (## Should know / ## Can know), lists (labels, steps, tasks), code, tables,
// callouts and ```choices blocks (tap-to-send buttons).
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function inline(s) {
  return s
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}
const fmt = (s) => inline(esc(s));
const plain = (s) => s.replace(/[`*_#>|]/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/^\s*([-+]|\d+[.)])\s+/, "").trim();
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const isBlockStart = (l) => /^\s*```/.test(l) || /^\s*\|.*\|\s*$/.test(l) || /^\s*>/.test(l) || LIST_RE.test(l) || /^#{1,6}\s/.test(l);

function codeHtml(lang, body) {
  const n = body.length, long = n > 12;
  return `<div class="ct-code${long ? " ct-code-long" : ""}"><div class="ct-code-head"><span>${esc(lang || "code")}${n > 1 ? ` · ${n} lines` : ""}</span><button type="button" class="ct-copy">Copy</button></div>` +
    `<pre><code>${esc(body.join("\n"))}</code></pre>${long ? `<button type="button" class="ct-code-more">Show all ${n} lines</button>` : ""}</div>`;
}
// ----- widgets: ```stats ```status ```tabs ```compare ```progress -----
const cells = (l) => l.split("|").map((x) => x.trim());
const TONE = { ok: "ok", done: "ok", pass: "ok", good: "ok", yes: "ok", warn: "warn", attention: "warn", todo: "warn", bad: "bad", fail: "bad", error: "bad", no: "bad", wait: "wait", pending: "wait", running: "wait", info: "info" };
function statsHtml(body) {
  const rows = body.map(cells).filter((r) => r[0]);
  // Tiles flip over (like a card) to show their detail; without one they just squish.
  return `<div class="ct-w ct-stats" data-n="${rows.length}">${rows.map(([v, label = "", tone = "", detail = ""]) => `<button type="button" class="ct-stat${detail ? " ct-flippable" : ""}" data-tone="${TONE[tone.toLowerCase()] ?? ""}"><span class="ct-stat-face ct-front"><strong>${fmt(v)}</strong><span>${fmt(label)}</span></span>${detail ? `<span class="ct-stat-face ct-back">${fmt(detail)}</span>` : ""}</button>`).join("")}</div>`;
}
function statusHtml(body) {
  const rows = body.map(cells).filter((r) => r[1] || r[0]);
  return `<div class="ct-w ct-wstatus">${rows.map(([st, label = "", detail = ""]) => `<div class="ct-st" data-s="${TONE[st.toLowerCase()] ?? "info"}"><span class="ct-st-ico" aria-hidden="true"></span><span class="ct-st-label">${fmt(label)}</span>${detail ? `<span class="ct-st-detail">${fmt(detail)}</span>` : ""}</div>`).join("")}</div>`;
}
function checksHtml(body) {
  // A row of small proof badges: "ok | Tests | 373" → ✓ Tests 373. Tiny, so it doesn't count as the glance widget.
  const rows = body.map(cells).filter((r) => r[1] || r[0]);
  return `<div class="ct-w ct-checks">${rows.map(([st, label = "", val = ""], i) => `<span class="ct-ck" data-s="${TONE[st.toLowerCase()] ?? "info"}" style="--i:${i}"><span class="ct-st-ico" aria-hidden="true"></span>${fmt(label)}${val ? `<b>${fmt(val)}</b>` : ""}</span>`).join("")}</div>`;
}
function tabsHtml(body) {
  const tabs = []; for (const l of body) { const m = l.match(/^#{1,3}\s+(.+)$/); if (m) tabs.push({ title: m[1], lines: [] }); else if (tabs.length) tabs.at(-1).lines.push(l); }
  if (!tabs.length) return blocks(body.join("\n"));
  return `<div class="ct-w ct-tabsw"><div class="ct-tabbar" role="tablist"><span class="ct-tab-ind" aria-hidden="true"></span>${tabs.map((t, i) => `<button type="button" role="tab" class="ct-tab-btn${i ? "" : " on"}" data-tab="${i}" aria-selected="${!i}">${fmt(t.title)}</button>`).join("")}</div><div class="ct-tabpanels">${tabs.map((t, i) => `<div class="ct-tabpanel" data-tab="${i}" role="tabpanel"${i ? " hidden" : ""}><p class="ct-tabpanel-title">${fmt(t.title)}</p>${blocks(t.lines.join("\n"))}</div>`).join("")}</div></div>`;
}
function compareHtml(body) {
  const rows = body.map(cells).filter((r) => r.length >= 2 && (r[0] || r[1]));
  if (!rows.length) return "";
  const [head, ...rest] = rows.length > 1 ? rows : [["Before", "Now"], ...rows];
  // One column that morphs between the two; a switch flips it, press-and-hold peeks at "before".
  return `<div class="ct-w ct-compare ct-side-b"><div class="ct-cmp-switch" role="group" aria-label="Before or now"><span class="ct-cmp-knob" aria-hidden="true"></span><button type="button" data-side="a">${fmt(head[0])}</button><button type="button" data-side="b" class="on">${fmt(head[1])}</button></div>${rest.map((r) => `<div class="ct-cmp-row"><span class="ct-cmp-cell"><span class="ct-cmp-a">${fmt(r[0])}</span><span class="ct-cmp-b">${fmt(r[1])}</span></span></div>`).join("")}</div>`;
}
function progressHtml(body) {
  const items = body.map((l) => l.match(/^\s*[-*]\s*\[( |x|X)\]\s*(.+)$/)).filter(Boolean).map((m) => ({ done: m[1] !== " ", text: m[2] }));
  if (!items.length) return "";
  const done = items.filter((i) => i.done).length, next = items.find((i) => !i.done), C = 2 * Math.PI * 17;
  return `<details class="ct-w ct-progress"${done === items.length ? ' data-complete=""' : ""}><summary><span class="ct-ring" style="--c:${C.toFixed(1)};--p:${(done / items.length).toFixed(3)}"><svg viewBox="0 0 44 44" aria-hidden="true"><circle class="ct-ring-bg" cx="22" cy="22" r="17"/><circle class="ct-ring-fg" cx="22" cy="22" r="17"/></svg><b>${done}/${items.length}</b></span><span class="ct-prog-text"><span class="ct-prog-label">${done === items.length ? "All done" : `${done} of ${items.length} done`}</span><span class="ct-prog-next">${next ? `next: ${fmt(next.text)}` : "nothing left"}</span></span></summary><ul class="ct-prog-list">${items.map((i) => `<li class="${i.done ? "ct-done" : ""}"><span class="ct-check" aria-hidden="true"></span>${fmt(i.text)}</li>`).join("")}</ul></details>`;
}
// After a render: put each tabs indicator under its selected tab.
function placeTabIndicators(root) {
  for (const bar of root.querySelectorAll(".ct-tabbar")) {
    const on = bar.querySelector(".ct-tab-btn.on"), ind = bar.querySelector(".ct-tab-ind");
    if (on && ind) { ind.style.width = on.offsetWidth + "px"; ind.style.transform = `translateX(${on.offsetLeft - 4}px)`; }
  }
}
// Animate an element's height across a change (spring-ish), for things that open and close.
function springHeight(node, mutate) {
  const from = node.getBoundingClientRect().height; mutate(); const to = node.getBoundingClientRect().height;
  if (reduceMotion() || Math.abs(from - to) < 2) return;
  node.animate([{ height: from + "px", overflow: "hidden" }, { height: to + "px", overflow: "hidden" }], { duration: 420, easing: "cubic-bezier(.34,1.3,.64,1)" });
}
// Words that no widget carries get their own polish: the opening becomes a headline,
// numbers stand out, and (on a first look at a finished reply) the headline's words drift in.
function prose(root, cascade) {
  const lead = root.firstElementChild;
  if (lead?.matches("p")) lead.classList.add("ct-lead");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => /\d/.test(n.data) && !n.parentElement.closest("code, pre, .ct-w, .ct-num, button, summary, .ct-wd") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
  const texts = []; while (walker.nextNode()) texts.push(walker.currentNode);
  for (const n of texts) {
    const parts = n.data.split(/((?<![\w.\/-])\d[\d,]*(?:\.\d+)?%?(?![\w\/]))/);
    if (parts.length < 2) continue;
    const frag = document.createDocumentFragment();
    parts.forEach((x, i) => { if (!x) return; if (i % 2) { const b = document.createElement("span"); b.className = "ct-num"; b.textContent = x; frag.append(b); } else frag.append(x); });
    n.replaceWith(frag);
  }
  // Reading light: a glow travels letter by letter, top to bottom, at reading pace (~26 letters a second).
  if (cascade && !reduceMotion() && !root.querySelector(".ct-ch")) {
    let i = 0;
    for (const para of root.querySelectorAll(":scope > p")) {
      const tw = document.createTreeWalker(para, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement.closest("code") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
      const nodes = []; while (tw.nextNode()) nodes.push(tw.currentNode);
      for (const n of nodes) {
        const frag = document.createDocumentFragment();
        for (const ch of n.data) {
          if (/\s/.test(ch)) { frag.append(ch); i++; continue; }
          const sp = document.createElement("span"); sp.className = "ct-ch"; sp.textContent = ch;
          sp.style.cssText = `--d:${i * 38}ms;--h:${Math.round(225 + (i * 1.3) % 175)}`; i++;
          frag.append(sp);
        }
        n.replaceWith(frag);
      }
      i += 8; // a short breath between paragraphs
    }
    // When the light reaches the end, rest a couple of beats, then read through again.
    clearTimeout(root._lit);
    const cycle = i * 38 + 1100 + 2200;
    const again = () => {
      const chars = root.querySelectorAll(".ct-ch");
      if (!root.isConnected || !chars.length) return;
      if (!root.closest("[hidden]")) { chars.forEach((c) => c.classList.remove("ct-ch")); void root.offsetWidth; chars.forEach((c) => c.classList.add("ct-ch")); }
      root._lit = setTimeout(again, cycle);
    };
    root._lit = setTimeout(again, cycle);
  }
}
// Numbers in stats tiles count up the first time a reply finishes.
function countUp(root) {
  if (reduceMotion()) return;
  for (const n of root.querySelectorAll(".ct-stat strong:not([data-counted])")) {
    n.dataset.counted = "1";
    const m = n.textContent.match(/^([^\d-]*)(-?[\d,]*\.?\d+)(.*)$/s);
    if (!m) continue;
    const [, pre, num, post] = m, target = parseFloat(num.replace(/,/g, "")), dec = (num.split(".")[1] ?? "").length, commas = num.includes(",");
    if (!isFinite(target) || Math.abs(target) < 2) continue;
    const t0 = performance.now(), dur = 750;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3), v = target * e;
      let txt = dec ? v.toFixed(dec) : String(Math.round(v)); if (commas) txt = Number(txt).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
      n.textContent = pre + txt + post;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}
// people: "Name | note | tone" per line → initials chips (phone: tap for the note) / cards (desktop: notes visible)
function peopleHtml(body) {
  const rows = body.map(cells).filter((r) => r[0]);
  const initials = (n) => n.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const hue = (n) => [...n].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
  return `<div class="ct-w ct-people">${rows.map(([name, note = "", tone = ""]) => `<button type="button" class="ct-person" data-tone="${TONE[tone.toLowerCase()] ?? ""}"><span class="ct-avatar" style="--h:${hue(name)}">${esc(initials(name))}</span><span class="ct-person-text"><b>${fmt(name)}</b>${note ? `<span class="ct-person-note">${fmt(note)}</span>` : ""}</span></button>`).join("")}</div>`;
}
// chips: "- tag" lines or "a · b · c" → wrapping tags
function chipsHtml(body) {
  const items = body.flatMap((l) => l.replace(/^\s*[-*+]\s+/, "").split(/\s+·\s+|,\s+/)).map((x) => x.trim()).filter(Boolean);
  return `<div class="ct-w ct-chips">${items.map((x) => `<span class="ct-chipw">${fmt(x)}</span>`).join("")}</div>`;
}
// ---------- Data widgets: chart, calc, diagram, run ----------
const num = (s) => { const m = String(s).replace(/,/g, "").match(/-?\d*\.?\d+/); return m ? parseFloat(m[0]) : NaN; };
const unitOf = (s) => { const t = String(s).trim(), m = t.match(/^([^\d-]*)-?[\d,]*\.?\d+(.*)$/); return m ? { pre: m[1].trim(), post: m[2].trim() } : { pre: "", post: "" }; };
const fmtNum = (v, u = { pre: "", post: "" }) => { if (!isFinite(v)) return "—"; const a = Math.abs(v); const money = /^[$€£]/.test(u.pre); const s = money && a < 100000 && Math.round(v) !== v ? v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : a >= 1000 ? Math.round(v).toLocaleString() : a >= 100 ? String(Math.round(v * 10) / 10) : String(Math.round(v * 100) / 100); return `${u.pre}${s}${u.post && !/^[a-z]/i.test(u.post) ? u.post : u.post ? " " + u.post : ""}`; };
const niceMax = (v) => { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
let wid = 0;

function chartHtml(body) {
  const lines = body.map((l) => l.trim()).filter(Boolean);
  let type = "bar", title = "";
  const head = cells(lines[0] ?? "");
  if (/^(bar|line|donut|pie|area)$/i.test(head[0])) { type = head[0].toLowerCase().replace("pie", "donut").replace("area", "line"); title = head[1] ?? ""; lines.shift(); }
  let rows = lines.map(cells), series = [];
  if (rows.length && rows[0].slice(1).every((c) => isNaN(num(c)))) series = rows.shift().slice(1);
  rows = rows.filter((r) => r.length > 1 && !isNaN(num(r[1])));
  if (!rows.length) return "";
  const nS = Math.max(1, ...rows.map((r) => r.length - 1));
  if (!series.length) series = Array.from({ length: nS }, (_, k) => (nS === 1 ? title || "Value" : `Series ${k + 1}`));
  const unit = unitOf(rows[0][1]), vals = rows.map((r) => series.map((_, k) => num(r[k + 1] ?? "")));
  const id = `cw${++wid}`, esa = (s) => esc(String(s));
  const legend = series.length > 1 ? `<div class="ct-legend">${series.map((s, k) => `<span><i style="background:var(--s${k + 1})"></i>${fmt(s)}</span>`).join("")}</div>` : "";
  const titleH = title && series.length > 1 ? `<p class="ct-chart-title">${fmt(title)}</p>` : title ? `<p class="ct-chart-title">${fmt(title)}</p>` : "";
  if (type === "donut") {
    const vs = rows.map((r) => Math.max(0, num(r[1]))), total = vs.reduce((a, b) => a + b, 0) || 1;
    const R = 70, r0 = 46, cx = 90, cy = 90; let a0 = -Math.PI / 2, svg = "";
    vs.forEach((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2, gap = vs.length > 1 ? 0.025 : 0, s = a0 + gap, e = Math.max(s + 0.001, a1 - gap), large = e - s > Math.PI ? 1 : 0;
      const p = (rad, ang) => `${(cx + rad * Math.cos(ang)).toFixed(2)},${(cy + rad * Math.sin(ang)).toFixed(2)}`;
      svg += `<path class="ct-mark ct-slice" style="--k:${i}" fill="var(--s${(i % 8) + 1})" d="M${p(R, s)} A${R},${R} 0 ${large} 1 ${p(R, e)} L${p(r0, e)} A${r0},${r0} 0 ${large} 0 ${p(r0, s)}Z" data-tip="${esa(rows[i][0])}: ${esa(fmtNum(v, unit))} · ${Math.round((v / total) * 100)}%"/>`;
      a0 = a1;
    });
    return `<div class="ct-w ct-chart ct-donut" id="${id}">${titleH}<div class="ct-donut-wrap"><svg viewBox="0 0 180 180" role="img" aria-label="${esa(title || "Donut chart")}">${svg}<text class="ct-donut-total" x="90" y="88" text-anchor="middle">${esa(fmtNum(total, unit))}</text><text class="ct-donut-sub" x="90" y="106" text-anchor="middle">total</text></svg>
<div class="ct-legend ct-legend-col">${rows.map((r, i) => `<span><i style="background:var(--s${(i % 8) + 1})"></i>${fmt(r[0])}<b>${esa(fmtNum(vs[i], unit))}</b></span>`).join("")}</div></div><span class="ct-tip" hidden></span></div>`;
  }
  const W = 360, H = 200, L = 34, Rr = 8, T = 14, B = 26, pw = W - L - Rr, ph = H - T - B;
  // nice round gridlines (0, 5, 10… or -150, -100, -50, 0, 50)
  const all = vals.flat().filter(isFinite), lo = Math.min(0, ...all), hi = Math.max(0, ...all);
  const stepV = niceMax((hi - lo || 1) / 3), min = Math.floor(lo / stepV) * stepV, max = Math.ceil(hi / stepV) * stepV || stepV, span = max - min || 1;
  const y = (v) => T + ph - ((v - min) / span) * ph;
  let grid = "";
  for (let v = min; v <= max + stepV / 2; v += stepV) { const yy = y(v); grid += `<line class="ct-grid" x1="${L}" x2="${W - Rr}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}"/><text class="ct-axis" x="${L - 5}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${esa(fmtNum(v, { pre: unit.pre, post: unit.post.length <= 2 ? unit.post : "" }))}</text>`; }
  const n = rows.length, step = pw / n, every = Math.ceil(n / 7);
  const xl = rows.map((r, i) => (i % every === 0 || i === n - 1 ? `<text class="ct-axis" x="${(L + step * (i + 0.5)).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esa(r[0].slice(0, 8))}</text>` : "")).join("");
  let marks = "";
  if (type === "bar") {
    const gw = step * 0.72, bw = Math.max(3, gw / series.length - 2), maxI = vals.findIndex((v) => v[0] === Math.max(...vals.map((x) => x[0])));
    rows.forEach((r, i) => series.forEach((s, k) => {
      const v = vals[i][k]; if (!isFinite(v)) return;
      const x = L + step * i + (step - gw) / 2 + k * (bw + 2), y0 = y(Math.max(0, v)), h = Math.max(1, Math.abs(y(v) - y(0)));
      marks += `<path class="ct-mark ct-bar" style="--k:${i}" fill="var(--s${k + 1})" d="M${x.toFixed(1)},${(y0 + h).toFixed(1)} V${(y0 + Math.min(4, h)).toFixed(1)} q0,-4 4,-4 h${(bw - 8).toFixed(1)} q4,0 4,4 V${(y0 + h).toFixed(1)}Z" data-tip="${esa(r[0])}${series.length > 1 ? " · " + esa(s) : ""}: ${esa(fmtNum(v, unit))}"/>`;
      if (series.length === 1 && i === maxI) marks += `<text class="ct-val" x="${(x + bw / 2).toFixed(1)}" y="${(y0 - 5).toFixed(1)}" text-anchor="middle">${esa(fmtNum(v, unit))}</text>`;
    }));
  } else {
    series.forEach((s, k) => {
      const pts = rows.map((r, i) => [L + step * (i + 0.5), y(vals[i][k])]).filter((p) => isFinite(p[1]));
      const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
      if (series.length === 1) marks += `<path class="ct-area" fill="var(--s1)" d="${d} L${pts.at(-1)[0].toFixed(1)},${y(Math.max(0, min)).toFixed(1)} L${pts[0][0].toFixed(1)},${y(Math.max(0, min)).toFixed(1)}Z"/>`;
      marks += `<path class="ct-line" pathLength="1" stroke="var(--s${k + 1})" d="${d}"/>`;
      const last = pts.at(-1); marks += `<circle class="ct-end" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4" fill="var(--s${k + 1})"/>`;
      if (series.length <= 4) marks += `<text class="ct-val" x="${(last[0] - 6).toFixed(1)}" y="${(last[1] - 8).toFixed(1)}" text-anchor="end">${esa(fmtNum(vals[n - 1][k], unit))}</text>`;
    });
    rows.forEach((r, i) => { marks += `<rect class="ct-hit" x="${(L + step * i).toFixed(1)}" y="${T}" width="${step.toFixed(1)}" height="${ph}" data-x="${(L + step * (i + 0.5)).toFixed(1)}" data-tip="${esa(r[0])} — ${series.map((s, k) => `${esa(series.length > 1 ? s + " " : "")}${esa(fmtNum(vals[i][k], unit))}`).join(" · ")}"/>`; });
    marks += `<line class="ct-cross" x1="0" x2="0" y1="${T}" y2="${T + ph}" hidden/>`;
  }
  return `<div class="ct-w ct-chart ct-${type}" id="${id}">${titleH}${legend}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esa(title || type + " chart")}"><g>${grid}</g><line class="ct-base" x1="${L}" x2="${W - Rr}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>${marks}${xl}</svg><span class="ct-tip" hidden></span></div>`;
}

// Calculator: inputs you can edit, results that recompute live (safe parser, no eval).
function evalExpr(src, vars) {
  let s = src;
  const names = Object.keys(vars).sort((a, b) => b.length - a.length), map = {};
  names.forEach((nm, k) => { const re = new RegExp(`(^|[^\\w])(${nm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\w])`, "gi"); s = s.replace(re, (m0, a) => `${a}§${k}`); map[`§${k}`] = vars[nm]; });
  const toks = s.match(/§\d+|\d*\.?\d+|[a-z_]+|[-+*/^%(),]/gi) ?? []; let i = 0;
  const peek = () => toks[i], next = () => toks[i++];
  const FN = { min: Math.min, max: Math.max, abs: Math.abs, sqrt: Math.sqrt, floor: Math.floor, ceil: Math.ceil, round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d };
  const primary = () => {
    const t = next();
    if (t === "(") { const v = expr(); next(); return v; }
    if (t === "-") return -unary();
    if (t?.startsWith("§")) return map[t];
    if (/^\d*\.?\d+$/.test(t ?? "")) return parseFloat(t);
    if (t && FN[t.toLowerCase()]) { next(); const args = [expr()]; while (peek() === ",") { next(); args.push(expr()); } next(); return FN[t.toLowerCase()](...args); }
    return NaN;
  };
  const unary = () => { const b = primary(); if (peek() === "^") { next(); return b ** unary(); } return b; };
  const term = () => { let v = unary(); while (["*", "/", "%"].includes(peek())) { const o = next(), r = unary(); v = o === "*" ? v * r : o === "/" ? v / r : v % r; } return v; };
  const expr = () => { let v = term(); while (["+", "-"].includes(peek())) { const o = next(), r = term(); v = o === "+" ? v + r : v - r; } return v; };
  try { const v = expr(); return i === toks.length ? v : NaN; } catch { return NaN; }
}
function calcRows(w) {
  const vars = {}, units = {};
  w.querySelectorAll(".ct-calc-row").forEach((row) => {
    const name = row.dataset.name;
    if (row.dataset.expr == null) { vars[name] = num(row.querySelector("input").value); units[name] = JSON.parse(row.dataset.unit); return; }
    const v = evalExpr(row.dataset.expr, vars); vars[name] = v;
    const refs = Object.keys(units).filter((k) => row.dataset.expr.toLowerCase().includes(k.toLowerCase()));
    const used = refs.find((k) => units[k].pre || units[k].post) ?? refs[0];
    const u = row.dataset.unit ? JSON.parse(row.dataset.unit) : units[used] ?? { pre: "", post: "" }; units[name] = u;
    const out = row.querySelector(".ct-calc-out"), txt = fmtNum(v, u);
    if (out.textContent !== txt) { out.textContent = txt; out.classList.remove("ct-bump"); void out.offsetWidth; out.classList.add("ct-bump"); }
  });
}
function calcHtml(body) {
  const rows = body.map(cells).filter((r) => r[0]);
  const html = rows.map((r) => {
    const isOut = r[0].startsWith("="), name = r[0].replace(/^=\s*/, "");
    if (isOut) { const f = (r[2] ?? "").trim(), u = f ? (/^[$€£]/.test(f) ? { pre: f, post: "" } : { pre: "", post: f }) : null; return `<div class="ct-calc-row ct-calc-res" data-name="${esc(name)}" data-expr="${esc(r[1] ?? "")}"${u ? ` data-unit='${esc(JSON.stringify(u))}'` : ""}><span>${fmt(name)}</span><b class="ct-calc-out">—</b></div>`; }
    const u = unitOf(r[1] ?? "0");
    return `<label class="ct-calc-row" data-name="${esc(name)}" data-unit='${esc(JSON.stringify(u))}'><span>${fmt(name)}</span><span class="ct-calc-in">${u.pre ? `<i>${esc(u.pre)}</i>` : ""}<input inputmode="decimal" value="${esc(String(num(r[1] ?? "0")))}" aria-label="${esc(name)}">${u.post ? `<i>${esc(u.post)}</i>` : ""}</span></label>`;
  }).join("");
  return `<div class="ct-w ct-calc">${html}</div>`;
}

// Diagram: "A -> B" / "A -> B: label" / "A -> B -> C" lines become a layered flow, top to bottom.
function diagramHtml(body) {
  const nodes = new Map(), edges = [];
  const node = (t) => { t = t.trim(); if (!nodes.has(t)) nodes.set(t, { t, i: nodes.size, layer: 0, out: [], inn: [] }); return nodes.get(t); };
  for (const raw of body) {
    const l = raw.trim(); if (!l) continue;
    const [chain, label = ""] = l.split(/:(?![^\[]*\])/).map((x) => x.trim());
    const parts = chain.split(/\s*-+>\s*/);
    if (parts.length === 1) { node(parts[0]); continue; }
    for (let k = 0; k < parts.length - 1; k++) { const a = node(parts[k]), b = node(parts[k + 1]); edges.push({ a, b, label: k === parts.length - 2 ? label : "" }); a.out.push(b); b.inn.push(a); }
  }
  if (!nodes.size) return "";
  // longest-path layering (cycles stop at the node count)
  for (let pass = 0; pass < nodes.size; pass++) { let changed = false; for (const e of edges) if (e.b.layer < e.a.layer + 1 && e.a.layer + 1 < nodes.size) { e.b.layer = e.a.layer + 1; changed = true; } if (!changed) break; }
  const layers = []; for (const n of nodes.values()) (layers[n.layer] ??= []).push(n);
  const NH = 30, GAPX = 14, GAPY = 46, cw = (t) => Math.min(150, 22 + t.length * 6.4);
  let W = 0; layers.forEach((ly) => { if (ly) W = Math.max(W, ly.reduce((a, n) => a + cw(n.t), 0) + GAPX * (ly.length - 1)); });
  W = Math.max(W, 200) + 16;
  layers.forEach((ly, k) => {
    if (!ly) return;
    // order each row under its parents to keep lines from crossing
    const bary = (n) => { const ps = n.inn.filter((p) => p.cx != null); return ps.length ? ps.reduce((a, p) => a + p.cx, 0) / ps.length : n.i * 1000; };
    if (k) ly.sort((p, q) => bary(p) - bary(q));
    const tot = ly.reduce((a, n) => a + cw(n.t), 0) + GAPX * (ly.length - 1); let x = (W - tot) / 2;
    ly.forEach((n) => { n.w = cw(n.t); n.x0 = x; n.cx = x + n.w / 2; n.y = 8 + k * (NH + GAPY); x += n.w + GAPX; });
  });
  const H = 8 + layers.length * (NH + GAPY) - GAPY + 8, esa = (s) => esc(String(s));
  let svg = `<defs><marker id="ctarrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" class="ct-arrow"/></marker></defs>`;
  edges.forEach((e, k) => {
    const back = e.b.layer <= e.a.layer, x1 = e.a.cx, y1 = e.a.y + NH, x2 = e.b.cx, y2 = e.b.y;
    const d = back ? `M${e.a.x0 + e.a.w},${e.a.y + NH / 2} C${W - 4},${e.a.y + NH / 2} ${W - 4},${e.b.y + NH / 2} ${e.b.x0 + e.b.w},${e.b.y + NH / 2}` : `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2 - 2}`;
    svg += `<path class="ct-edge" style="--k:${k}" pathLength="1" d="${d}" marker-end="url(#ctarrow)"/>`;
    if (e.label) { const mx = back ? W - 10 : (x1 + x2) / 2, my = back ? (e.a.y + e.b.y) / 2 + NH / 2 : (y1 + y2) / 2; const lw = 10 + e.label.length * 5.4; svg += `<g class="ct-elabel"><rect x="${(mx - lw / 2).toFixed(1)}" y="${(my - 8).toFixed(1)}" width="${lw.toFixed(1)}" height="16" rx="8"/><text x="${mx.toFixed(1)}" y="${(my + 3.5).toFixed(1)}" text-anchor="middle">${esa(e.label)}</text></g>`; }
  });
  for (const n of nodes.values()) svg += `<g class="ct-node" style="--k:${n.layer}" data-tip="${esa(n.t)}"><rect x="${n.x0.toFixed(1)}" y="${n.y}" width="${n.w.toFixed(1)}" height="${NH}" rx="10"/><text x="${n.cx.toFixed(1)}" y="${n.y + NH / 2 + 4}" text-anchor="middle">${esa(n.t.length > 22 ? n.t.slice(0, 21) + "…" : n.t)}</text></g>`;
  return `<div class="ct-w ct-diagram"><svg viewBox="0 0 ${W.toFixed(0)} ${H}" role="img" aria-label="Diagram">${svg}</svg></div>`;
}

// Run: code you can execute in a sealed sandbox (no access to the site, cookies or your data), output shown below.
function runHtml(kind) {
  return (body) => `<div class="ct-w ct-run" data-kind="${kind}"><div class="ct-run-bar"><span>${kind === "html" ? "HTML" : "JavaScript"}</span><button type="button" class="ct-run-go" aria-label="Run"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M7 4.5v15l12-7.5z" fill="currentColor"/></svg></button></div><pre class="ct-run-code"><code>${esc(body.join("\n"))}</code></pre><div class="ct-run-out" hidden></div></div>`;
}

// View: a sandboxed live page that opens on its own, with the kit (ct-kit.mjs) preloaded. The source waits in a
// <template> (untouched by scramble/prose) and is mounted once the reply is complete.
function viewHtml(body) { return `<div class="ct-w ct-view"><template class="ct-view-src">${esc(body.join("\n"))}</template><div class="ct-view-skel"><i></i><i></i><i></i></div></div>`; }
// viz: a structured visualization spec (JSON) the engine lays out itself — see ct-viz.mjs. Invalid JSON stays a code block.
function vizBlock(body) {
  let spec; try { spec = JSON.parse(body.join("\n")); } catch { return codeHtml("json", body); }
  const json = JSON.stringify(spec).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, "");
  return viewHtml([`<script>kit.viz(${json})<\/script>`]);
}
const WIDGETS = { viz: vizBlock, view: viewHtml, chart: chartHtml, graph: chartHtml, calc: calcHtml, calculator: calcHtml, diagram: diagramHtml, flow: diagramHtml, run: runHtml("js"), "run-js": runHtml("js"), "run-html": runHtml("html"), checks: checksHtml, people: peopleHtml, chips: chipsHtml, stats: statsHtml, status: statusHtml, tabs: tabsHtml, compare: compareHtml, progress: progressHtml };

function choicesHtml(body) {
  const opts = body.map((l) => l.replace(/^\s*([-*+]|\d+[.)])\s+/, "").trim()).filter(Boolean);
  return `<div class="ct-choices">${opts.map((o) => `<button type="button" class="ct-choice" data-send="${esc(o)}">${fmt(o)}</button>`).join("")}</div>`;
}
function tableHtml(rows) {
  const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const data = rows.filter((r) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r)).map(cells);
  if (!data.length) return "";
  const [h, ...b] = data;
  return `<div class="ct-table"><table><thead><tr>${h.map((c) => `<th>${fmt(c)}</th>`).join("")}</tr></thead><tbody>${b.map((r) => `<tr>${r.map((c) => `<td>${fmt(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function calloutHtml(lines) {
  const m = (lines[0] ?? "").match(/^\s*\*\*(note|tip|warning|caution|important|heads up)\*\*:?\s*(.*)$/i);
  const kind = m ? m[1].toLowerCase().replace(" ", "") : "note";
  if (m) lines = [m[2], ...lines.slice(1)];
  const tone = /warning|caution|important/.test(kind) ? "warn" : kind === "tip" ? "tip" : "note";
  return `<div class="ct-callout ct-callout-${tone}">${blocks(lines.join("\n"))}</div>`;
}
function listItemHtml(it, ordered, n) {
  let t = it.text, cls = [], lead = "";
  const task = t.match(/^\[( |x|X)\]\s+(.*)$/);
  if (task) { cls.push("ct-task"); if (task[1] !== " ") cls.push("ct-done"); t = task[2]; lead = `<span class="ct-check" aria-hidden="true"></span>`; }
  else if (ordered) lead = `<span class="ct-step-n">${n}</span>`;
  const kv = t.match(/^\*\*([^*]{1,70}?)[:.]\*\*\s*(.+)$/) || t.match(/^\*\*([^*]{1,70}?)\*\*\s*[:—–]\s*(.+)$/) || (!ordered && t.match(/^([A-Z][\w /&()'-]{1,28}):\s+(.+)$/));
  let body = kv ? `<span class="ct-k">${fmt(kv[1])}</span><span class="ct-v">${fmt(kv[2])}</span>` : `<span class="ct-v">${fmt(t)}</span>`;
  if (kv) cls.push("ct-kv");
  if (plain(t).length > 130) cls.push("ct-clamp");
  if (it.indent >= 2) cls.push("ct-sub");
  return `<li class="${cls.join(" ")}">${lead}<div class="ct-li">${body}</div></li>`;
}
function blocks(src) {
  const lines = src.replace(/\r/g, "").split("\n");
  let html = "", i = 0;
  while (i < lines.length) {
    const line = lines[i]; let m;
    if ((m = line.match(/^\s*```\s*([\w+.-]*)\s*$/))) {
      const lang = m[1].toLowerCase(), body = []; i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      html += lang === "choices" ? choicesHtml(body) : WIDGETS[lang] ? WIDGETS[lang](body) : codeHtml(lang, body);
    } else if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = []; while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      html += tableHtml(rows);
    } else if (/^\s*>/.test(line)) {
      const q = []; while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ""));
      html += calloutHtml(q);
    } else if ((m = line.match(LIST_RE))) {
      const ordered = /\d/.test(m[2]), items = [];
      while (i < lines.length) {
        const lm = lines[i].match(LIST_RE);
        if (lm) { items.push({ indent: lm[1].length, text: lm[3] }); i++; }
        else if (items.length && /^\s{2,}\S/.test(lines[i])) { items.at(-1).text += " " + lines[i].trim(); i++; }
        else break;
      }
      let n = 0;
      html += `<${ordered ? "ol class=\"ct-steps\"" : "ul class=\"ct-list\""}>${items.map((it) => listItemHtml(it, ordered, it.indent < 2 ? ++n : n)).join("")}</${ordered ? "ol" : "ul"}>`;
    } else if ((m = line.match(/^#{1,6}\s+(.*?)\s*#*\s*$/))) { html += `<p class="ct-h">${fmt(m[1])}</p>`; i++; }
    else if (!line.trim()) i++;
    else {
      const para = []; while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) para.push(lines[i++]);
      html += `<p>${para.map(fmt).join("<br>")}</p>`;
    }
  }
  return html;
}
const TIERS = [[/^(need to know|tl;?dr|summary|the short version)$/i, "need"], [/^(should know|good to know|worth knowing|why it matters)$/i, "should"], [/^(can know|more detail|more details|details|deeper|nice to know|if you're curious|the details)$/i, "can"]];
const tierOf = (title) => { const t = plain(title).replace(/[:.]$/, ""); for (const [re, k] of TIERS) if (re.test(t)) return k; return null; };
// Full reply: the opening (need to know) stays visible; "Should know" and "Can know" become tap-to-open cards.
function rich(src) {
  const parts = [{ tier: "need", body: [] }], picks = []; let fence = false, inChoices = false;
  for (const l of src.replace(/\r/g, "").split("\n")) {
    // Choice buttons always stay in view: lift ```choices blocks out of any collapsed card.
    if (!fence && /^\s*```\s*choices\s*$/i.test(l)) { inChoices = true; fence = true; picks.push(l); continue; }
    if (inChoices) { picks.push(l); if (/^\s*```\s*$/.test(l)) { inChoices = false; fence = false; } continue; }
    if (/^\s*```/.test(l)) fence = !fence;
    const m = !fence && l.match(/^#{1,3}\s+(.*?)\s*#*\s*$/);
    const t = m && tierOf(m[1]);
    if (t) parts.push({ tier: t, body: [] }); else parts.at(-1).body.push(l);
  }
  let html = "";
  for (const p of parts) {
    const inner = blocks(p.body.join("\n"));
    if (!inner) continue;
    if (p.tier === "need") { html += inner; continue; }
    // One-line preview: the first real sentence; tables and code get a short description instead.
    const first = p.body.find((l) => plain(l) && !/^\s*```/.test(l)) ?? "";
    const peek = (/^\s*\|/.test(first) ? "Table" + (p.body.some((l) => /^\s*```/.test(l)) ? " and code" : "") : plain(first)).slice(0, 90);
    const count = (inner.match(/<li[ >]/g) || []).length;
    html += `<details class="ct-tier ct-tier-${p.tier}"><summary><span class="ct-visually-hidden">${p.tier === "should" ? "More:" : "Details:"} </span><span class="ct-tier-peek">${esc(peek || "More")}</span>${count > 1 ? `<span class="ct-tier-count">${count}</span>` : ""}</summary><div class="ct-tier-body">${inner}</div></details>`;
  }
  if (picks.length) html += blocks(picks.join("\n"));
  return html;
}
// Re-render while keeping any cards the reader already opened.
function renderInto(node, src, render = rich) {
  const open = [...node.querySelectorAll("details")].map((d) => d.open);
  node.innerHTML = render(src);
  requestAnimationFrame(() => placeTabIndicators(node));
  node.querySelectorAll("details").forEach((d, i) => { if (open[i]) d.open = true; });
  node.dataset.raw = src;
}

// ---------- The pond: a frog hops one lily pad per step while Claude works ----------
// Tap a fly to have the frog catch it; tap the water and it bounces. Pads are tinted by the kind of step.
const FROG_SVG = `<svg class="ct-frog-sit" viewBox="0 0 56 46" aria-hidden="true"><defs>
 <radialGradient id="ctfb" cx="40%" cy="28%" r="78%"><stop offset="0" stop-color="#9be894"/><stop offset=".55" stop-color="#52b65c"/><stop offset="1" stop-color="#2c8541"/></radialGradient>
 <radialGradient id="ctfe" cx="38%" cy="32%" r="72%"><stop offset="0" stop-color="#9be894"/><stop offset="1" stop-color="#3c9c4c"/></radialGradient></defs>
 <path d="M6 41l-3 3M9 42l-1 4M50 41l3 3M47 42l1 4" stroke="#2c8541" stroke-width="2.2" stroke-linecap="round"/>
 <ellipse cx="11" cy="39.5" rx="9" ry="4.6" fill="#2f8a43"/><ellipse cx="45" cy="39.5" rx="9" ry="4.6" fill="#2f8a43"/>
 <ellipse cx="28" cy="31" rx="20" ry="13.5" fill="url(#ctfb)"/><ellipse cx="28" cy="35.5" rx="12.5" ry="7.2" fill="#dcf4c4"/>
 <circle cx="19.5" cy="26.5" r="1.7" fill="#2c8541" opacity=".45"/><circle cx="37.5" cy="25" r="2.2" fill="#2c8541" opacity=".4"/><circle cx="33" cy="29" r="1.2" fill="#2c8541" opacity=".4"/>
 <circle cx="18.5" cy="17" r="8.2" fill="url(#ctfe)"/><circle cx="37.5" cy="17" r="8.2" fill="url(#ctfe)"/>
 <g class="ct-frog-eyes"><circle cx="18.5" cy="16.4" r="5.3" fill="#fff"/><circle cx="37.5" cy="16.4" r="5.3" fill="#fff"/>
 <g class="ct-pupils"><circle cx="19.6" cy="16.9" r="2.9" fill="#15231a"/><circle cx="38.6" cy="16.9" r="2.9" fill="#15231a"/>
 <circle cx="20.6" cy="15.7" r="1.05" fill="#fff"/><circle cx="39.6" cy="15.7" r="1.05" fill="#fff"/></g></g>
 <ellipse cx="14.5" cy="28.5" rx="2.7" ry="1.7" fill="#ff8fa3" opacity=".55"/><ellipse cx="41.5" cy="28.5" rx="2.7" ry="1.7" fill="#ff8fa3" opacity=".55"/>
 <path class="ct-frog-mouth" d="M21.5 29.5q6.5 4.5 13 0" stroke="#1d5a2a" stroke-width="1.8" fill="none" stroke-linecap="round"/>
 <ellipse cx="22" cy="21.5" rx="6" ry="2.2" fill="#fff" opacity=".2"/></svg>
<svg class="ct-frog-jump" viewBox="0 0 56 46" aria-hidden="true">
 <path d="M19 33Q9 39 3 45M37 33q10 6 16 12" stroke="#2f8a43" stroke-width="5" stroke-linecap="round" fill="none"/>
 <path d="M18 27q-8-2-11-9M38 27q8-2 11-9" stroke="#3c9c4c" stroke-width="3.4" stroke-linecap="round" fill="none"/>
 <ellipse cx="28" cy="26" rx="14.5" ry="15.5" fill="url(#ctfb)"/><ellipse cx="28" cy="30.5" rx="8.5" ry="8.5" fill="#dcf4c4"/>
 <circle cx="20" cy="12.5" r="7.4" fill="url(#ctfe)"/><circle cx="36" cy="12.5" r="7.4" fill="url(#ctfe)"/>
 <circle cx="20" cy="11.8" r="4.8" fill="#fff"/><circle cx="36" cy="11.8" r="4.8" fill="#fff"/>
 <circle cx="20.6" cy="10.6" r="2.6" fill="#15231a"/><circle cx="36.6" cy="10.6" r="2.6" fill="#15231a"/>
 <ellipse cx="28" cy="24" rx="2.6" ry="2.1" fill="#1d5a2a"/></svg>`;
const PAD_SVG = (hue, sat = 52) => { const id = `ctpad-${hue}-${sat}`; return `<svg viewBox="0 0 48 48" aria-hidden="true"><defs><radialGradient id="${id}" cx="42%" cy="38%" r="68%"><stop offset="0" stop-color="hsl(${hue} ${sat}% 60%)"/><stop offset=".65" stop-color="hsl(${hue} ${sat}% 45%)"/><stop offset="1" stop-color="hsl(${hue} ${sat}% 33%)"/></radialGradient></defs>
 <path d="M24 24 L29.7 2.75 A22 22 0 1 1 18.3 2.75 Z" fill="url(#${id})"/>
 <path d="M24 24 L29.7 2.75 A22 22 0 1 1 18.3 2.75 Z" fill="none" stroke="hsl(${hue} ${sat + 4}% 29%)" stroke-width="1.2"/>
 <path d="M24 24 L7 17 M24 24 L9 35 M24 24 L24 45 M24 24 L39 35 M24 24 L41 17" stroke="hsl(${hue} 62% 66%)" stroke-width="1" stroke-linecap="round" opacity=".6"/>
 <path d="M9 30a16 16 0 0 1 4-15" stroke="#fff" stroke-width="2.2" stroke-linecap="round" fill="none" opacity=".28"/></svg>`; };
const FLOWER_SVG = (c1 = "#ffb3c7", c2 = "#ffd66b") => `<svg viewBox="0 0 20 20" aria-hidden="true"><g fill="${c1}"><ellipse cx="10" cy="5" rx="3" ry="5"/><ellipse cx="10" cy="5" rx="3" ry="5" transform="rotate(72 10 10)"/><ellipse cx="10" cy="5" rx="3" ry="5" transform="rotate(144 10 10)"/><ellipse cx="10" cy="5" rx="3" ry="5" transform="rotate(216 10 10)"/><ellipse cx="10" cy="5" rx="3" ry="5" transform="rotate(288 10 10)"/></g><circle cx="10" cy="10" r="2.6" fill="${c2}"/></svg>`;
const LOTUS_SVG = `<svg viewBox="0 0 40 30" aria-hidden="true"><g fill="#ff9dbb" stroke="#e8628c" stroke-width=".8"><path d="M20 27C10 26 4 20 3 12c6 1 12 5 17 15z"/><path d="M20 27c10-1 16-7 17-15-6 1-12 5-17 15z"/></g><g fill="#ffc2d4" stroke="#e8628c" stroke-width=".8"><path d="M20 27c-7-3-10-11-8-20 5 3 8 11 8 20z"/><path d="M20 27c7-3 10-11 8-20-5 3-8 11-8 20z"/></g><path d="M20 27c-3-6-3-14 0-23 3 9 3 17 0 23z" fill="#ffe1ea" stroke="#e8628c" stroke-width=".8"/></svg>`;
const TREES_SVG = `<svg viewBox="0 0 600 40" preserveAspectRatio="none" aria-hidden="true"><path class="ct-hill-far" d="M0 28 C40 14 80 24 120 16 S200 10 240 20 320 8 380 18 460 12 520 20 580 14 600 18 V40 H0Z"/><path class="ct-hill-near" d="M0 34 q12-14 24-2 q10-16 22-1 q14-12 26 0 q8-18 20-2 q16-10 28 1 q10-14 24 0 q12-16 26-1 q8-12 20 0 q14-18 28-1 q10-10 22 1 q12-16 26-1 q10-12 22 0 q12-18 26-1 q10-12 22 1 q14-14 26-1 q10-16 24 0 q12-10 22 1 q10-16 24-1 q12-12 26 0 q10-14 22 1 q12-16 24-1 q10-10 20 1 V40 H0Z"/></svg>`;
const REEDS_SVG = `<svg viewBox="0 0 60 90" aria-hidden="true"><g stroke="#3e7d4a" stroke-width="2.2" stroke-linecap="round" fill="none"><path d="M12 90C12 60 8 40 6 18"/><path d="M24 90c0-30 2-50 6-74"/><path d="M38 90c0-24-3-40-8-56"/><path d="M48 90c0-20 4-34 9-48"/></g>
 <g fill="#8a5a33"><rect x="2.5" y="10" width="7" height="20" rx="3.5" transform="rotate(-6 6 20)"/><rect x="26.5" y="6" width="7" height="22" rx="3.5" transform="rotate(8 30 17)"/></g>
 <g fill="#5aa35f"><path d="M18 90c-2-18-10-28-16-34 8 4 14 14 16 34z"/><path d="M44 90c2-16 8-26 14-30-7 3-12 12-14 30z"/></g></svg>`;
const FLY_SVG = `<svg viewBox="0 0 16 12" aria-hidden="true"><ellipse class="ct-wing" cx="5.5" cy="3.5" rx="3.5" ry="2.4" fill="#ffffffcc" stroke="#9fb6b0" stroke-width=".5"/><ellipse class="ct-wing ct-wing-b" cx="10.5" cy="3.5" rx="3.5" ry="2.4" fill="#ffffffcc" stroke="#9fb6b0" stroke-width=".5"/><ellipse cx="8" cy="7" rx="3.2" ry="2.6" fill="#2a3530"/><circle cx="10.6" cy="6.4" r="1.3" fill="#b3261e"/></svg>`;
const TOOL_HUE = { Bash: [168, 48], Read: [112, 52], Edit: [78, 58], Write: [78, 58], MultiEdit: [78, 58], NotebookEdit: [78, 58], Grep: [140, 45], Glob: [140, 45], WebFetch: [262, 30], WebSearch: [262, 30], Task: [28, 50], Agent: [28, 50] };
const GAP = 64;
const padPos = (i) => ({ x: 46 + i * GAP, y: 122 + Math.sin(i * 0.95) * 24 - Math.cos(i * 0.4) * 8 });
const rand = (i, n) => { const v = Math.sin(i * 9301 + n * 49297) * 233280; return v - Math.floor(v); };
const frogStats = () => { try { return JSON.parse(localStorage.getItem("ct.frog") || "{}"); } catch { return {}; } };
const saveStats = (s) => { try { localStorage.setItem("ct.frog", JSON.stringify(s)); } catch {} };

// ---------- Together (planning) kit ----------
// Planning isn't work, so no pond: a stage track shows whose turn it is (You → Codex → Claude → you),
// and each reply sits in its own labelled card.
const VOICES = { you: "You", codex: "Codex", claude: "Claude", development: "Development" };
const SETTLED = new Set(["completed", "failed", "stopped", "deferred", "uncertain"]);

// Development has its own lifetime: watching a handed-off job never puts the planning
// composer in its Stop state, and no model-generated reply is treated as a job receipt.
const CLOSED = new Set(["cancelled", "completed", "failed"]);
const tidyTitle = (t) => String(t || "Development task").replace(/`/g, "").replace(/(?:\/[\w.@-]+){3,}\/?/g, (m) => "…/" + m.split("/").filter(Boolean).pop()).replace(/\s+/g, " ").trim();
const handoffHeadline = (jobs) => {
  const n = (f) => jobs.filter(f).length, running = n((j) => j.status === "running"), paused = n((j) => ["paused", "awaiting-verification", "blocked"].includes(j.status)), queued = n((j) => j.status === "queued");
  const parts = [running && `${running} running`, queued && `${queued} waiting`, paused && `${paused} paused`].filter(Boolean);
  return `Sent to dev (${jobs.length})` + (parts.length ? " · " + parts.join(" · ") : "");
};
export function mountTogetherHandoffs({ root, request = async (path, body) => {
  const response = await (body ? post(path, body) : fetch(path, { cache: "no-store" }));
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? "Couldn't check Development.");
  return result;
}, onOpen = () => {}, pollMs = 4000, pausedPollMs = 15000, schedule = setTimeout, cancel = clearTimeout,
newRequestId = () => crypto.randomUUID() } = {}) {
  let roomId = null, generation = 0, serial = 0, timer = null, visible = false, jobs = [], error = "", sending = false, requestId = null, busyAction = null, expanded = false;
  const loopPending = job => job.status === "completed" && job.loop?.steps?.some(step => ["release", "feedback"].includes(step.id) && !["passed", "recorded"].includes(step.status));
  const closed = job => CLOSED.has(job.status) && !loopPending(job);
  const actionRequests = new Map();
  root.className = "ct-dev-handoffs"; root.setAttribute("aria-label", "Development handoffs"); root.setAttribute("aria-live", "polite");
  const clear = () => { if (timer !== null) cancel(timer); timer = null; };
  const paint = () => {
    root.replaceChildren(); root.hidden = !jobs.length && !sending && !error;
    if (root.hidden) return;
    const header = el("div", "ct-dev-handoff-head");
    const live = jobs.filter(j => !closed(j));
    const label = sending ? "Sending to dev…" : busyAction?.startsWith('check:') ? 'Checking blockers…' : live.length ? handoffHeadline(live) : jobs.length ? "Queue clear" : "Development";
    const toggle = el("button", "ct-dev-handoff-toggle", label); toggle.type = "button"; toggle.setAttribute("aria-expanded", String(expanded));
    toggle.onclick = () => { expanded = !expanded; paint(); };
    header.append(toggle);
    const open = el("button", "ct-dev-handoff-open", "Open Development"); open.type = "button"; open.onclick = onOpen; header.append(open);
    root.append(header);
    const checkable = job => job.canCheckNow ?? (job.status === 'queued' && !job.runId);
    if (jobs.some(checkable)) {
      const check = el('button', 'ct-dev-handoff-control', busyAction === 'check:all' ? 'Checking…' : 'Check now');
      check.type = 'button'; check.disabled = sending || !!busyAction; check.setAttribute('aria-label', 'Check queued tasks now');
      check.onclick = () => checkNow().catch(() => {}); header.append(check);
    }
    const list = el("div", "ct-dev-handoff-list");
    const done = el("details", "ct-dev-done");
    const closedN = jobs.filter(j => closed(j)).length;
    if (closedN) done.append(el("summary", "ct-dev-done-sum", `${closedN} finished`));
    for (const job of [...jobs.filter(j => !closed(j)), ...jobs.filter(j => closed(j))]) {
      const into = closed(job) ? done : list;
      let card = el("details", "ct-dev-handoff"), summary = el("summary", "ct-dev-handoff-summary");
      const status = String(job.status ?? "queued"), agent = VOICES[job.agent] ?? "Agent";
      const releaseStep=job.loop?.steps?.find(step=>step.id==='release');
      const label = status === 'completed' && releaseStep && releaseStep.status !== 'passed' ? `${agent} verified · release ${releaseStep.status==='blocked'?'blocked':'pending'}` : status === "awaiting-verification" ? "Awaiting verification" : `${agent} ${status}`;
      card.dataset.status = status;
      summary.append(el("span", "ct-dev-handoff-state", label), el("span", "ct-dev-handoff-title", tidyTitle(job.title)));
      const blockers = Array.isArray(job.blockers) ? job.blockers : [];
      if (blockers.length) {
        const labels = [...new Set(blockers.map(blocker => blocker.label))];
        summary.append(el('span', 'ct-dev-handoff-blocker-peek', 'Waiting: ' + labels.slice(0,2).join(' · ') + (labels.length > 2 ? ` +${labels.length - 2} more` : '')));
      }
      card.append(summary);
      if (blockers.length) {
        const blocked = el('ul', 'ct-dev-handoff-blockers');
        for (const blocker of blockers) {
          const item = el('li'); item.append(el('strong', '', blocker.label), el('p', '', blocker.detail));
          if (blocker.action) item.append(el('p', 'ct-dev-handoff-next', blocker.action));
          blocked.append(item);
        }
        card.append(blocked);
      } else if (job.reason) card.append(el("p", "ct-dev-handoff-reason", job.reason));
      const more = el('details', 'ct-dev-more'); more.append(el('summary', '', 'Details')); const card0 = card; card = { append: (...n) => more.append(...n) };
      card.append(el('p', 'ct-dev-handoff-meta', job.executionStarted ? 'Execution started' : job.runId ? 'Run created · execution not confirmed' : 'Execution not started'));
      if(job.loop?.steps?.length){
        const loop=el('details','ct-dev-loop'),recorded=job.loop.steps.filter(step=>['passed','recorded'].includes(step.status)).length;
        loop.append(el('summary','',`Development loop · ${recorded}/${job.loop.steps.length} steps evidenced`));
        const steps=el('ol');for(const step of job.loop.steps)steps.append(el('li','',`${step.title} · ${step.status}`));loop.append(steps);
        loop.append(el('p','ct-dev-handoff-meta',`Integration ${job.loop.releasePermissions?.integrate?'authorized after verification':'requires owner action'} · push ${job.loop.releasePermissions?.push?'authorized':'not requested'}`));
        if(job.loop.feedbackError)loop.append(el('p','ct-dev-handoff-error',job.loop.feedbackError));
        if(job.feedback?.deliveredAt)loop.append(el('p','ct-dev-handoff-meta','Latest result saved back to Together.'));
        card.append(loop);
      }
      const timing = [];
      if (job.checkedAt) timing.push('Checked ' + new Date(job.checkedAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'}));
      if (job.retry?.automatic) timing.push(`Checks automatically every ${Math.round(job.retry.intervalMs / 1000)}s`);
      else if (['paused','blocked','awaiting-verification'].includes(status)) timing.push('Needs action before execution can continue');
      if (timing.length) card.append(el('p', 'ct-dev-handoff-meta', timing.join(' · ')));
      if (job.readyAt && job.retry?.automatic) card.append(el('p', 'ct-dev-handoff-meta', 'Resource estimate: ' + new Date(job.readyAt).toLocaleString() + ' · other blockers must also clear'));
      card = card0; if (more.children.length > 1) card.append(more);
      const actions = status === "paused" ? [["resume", "Resume"], ["cancel", "Cancel"]]
        : ["queued", "running"].includes(status) ? [["pause", "Pause"], ["cancel", "Cancel"]]
        : ["blocked", "failed"].includes(status) && !job.runId ? [["cancel", "Dismiss"]] : [];
      if (checkable(job)) actions.unshift(['check', 'Check now']);
      if (actions.length) {
        const controls = el("div", "ct-dev-handoff-controls");
        for (const [action, text] of actions) {
          const button = el("button", "ct-dev-handoff-control", text); button.type = "button";
          button.disabled = sending || !!busyAction; button.setAttribute("aria-label", `${text}: ${job.title || "Development task"}`);
          button.onclick = () => (action === 'check' ? checkNow(job.id) : control(job.id, action)).catch(() => {}); controls.append(button);
        }
        card.append(controls);
      }
      const canBack = ["queued", "paused"].includes(status), swipeable = (canBack || ["blocked", "failed"].includes(status)) && !job.runId;
      if (swipeable) {
        const wrap = el("div", "ct-dev-swipe"); wrap.dataset.dir = "";
        wrap.append(el("span", "ct-dev-swipe-back", "To back"), el("span", "ct-dev-swipe-del", "Delete"));
        card.className += " ct-dev-swipe-card"; wrap.append(card);
        let x0 = null, y0 = 0, dx = 0, locked = false;
        card.addEventListener?.("pointerdown", (e) => { if (e.target.closest?.("button")) return; x0 = e.clientX; y0 = e.clientY; dx = 0; locked = false; });
        card.addEventListener?.("pointermove", (e) => {
          if (x0 === null) return; dx = e.clientX - x0; const dy = e.clientY - y0;
          if (!locked && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.5) { locked = true; card.setPointerCapture?.(e.pointerId); }
          if (!locked) return; card.style.transition = "none"; card.style.transform = `translateX(${dx}px)`; wrap.dataset.dir = dx < 0 ? "del" : "back";
        });
        const end = () => {
          if (x0 === null) return; const go = locked ? dx : 0; x0 = null; card.style.transition = ""; card.style.transform = ""; wrap.dataset.dir = "";
          if (Math.abs(go) < 90) return;
          card.dataset.swiped = "1";
          if (go > 0 && !canBack) { card.dataset.swiped = ""; return; }
          control(job.id, go < 0 ? "cancel" : "back").catch(() => {});
        };
        card.addEventListener?.("pointerup", end); card.addEventListener?.("pointercancel", end);
        card.addEventListener?.("click", (e) => { if (locked) { e.preventDefault(); locked = false; } }, true);
        into.append(wrap);
      } else into.append(card);
    }
    if (closedN) list.append(done);
    root.append(list); root.dataset.open = expanded ? "1" : "0";
    if (error) root.append(el("p", "ct-dev-handoff-error", error));
  };
  const queue = (retry = false) => {
    clear(); if (!visible || !roomId) return;
    const pending = jobs.some(job => ["queued", "running"].includes(job.status));
    const waiting = jobs.some(job => ["paused", "awaiting-verification", "blocked"].includes(job.status) || loopPending(job));
    const delay = retry || pending ? pollMs : waiting ? pausedPollMs : 0;
    if (delay > 0) timer = schedule(() => { timer = null; refresh(); }, delay);
  };
  async function refresh() {
    if (!roomId || !visible || sending || busyAction) return;
    const id = roomId, epoch = generation, attempt = ++serial;
    try {
      const result = await request(`/local/together/handoffs?id=${encodeURIComponent(id)}`);
      if (epoch !== generation || id !== roomId || attempt !== serial) return;
      jobs = (result.handoffs ?? []).filter(job => job.roomId === id); error = ""; paint(); queue();
    } catch {
      if (epoch !== generation || id !== roomId || attempt !== serial) return;
      error = "Development status unavailable · retrying"; paint(); queue(true);
    }
  }
  async function control(id, action) {
    if (!roomId || !jobs.some(job => job.id === id)) throw new Error("This task is not in the current Together conversation.");
    if (!["pause", "resume", "cancel", "back"].includes(action)) throw new Error("Unknown development action.");
    if (sending || busyAction) return;
    const sourceRoom = roomId, epoch = generation, attempt = ++serial, key = `${id}:${action}`;
    if (!actionRequests.has(key)) actionRequests.set(key, newRequestId());
    busyAction = key; error = ""; clear(); paint();
    try {
      const result = await request("/local/together/handoffs/control", { sessionId: sourceRoom, id, action, requestId: actionRequests.get(key) });
      if (epoch !== generation || sourceRoom !== roomId || attempt !== serial) return;
      jobs = (result.handoffs ?? []).filter(job => job.roomId === sourceRoom); actionRequests.delete(key); return result;
    } catch (e) {
      if (epoch !== generation || sourceRoom !== roomId || attempt !== serial) return;
      error = e.message || "Couldn't update Development."; throw e;
    } finally {
      if (epoch === generation && sourceRoom === roomId && attempt === serial) { busyAction = null; paint(); queue(!!error); }
    }
  }
  async function checkNow(id) {
    if (!roomId || (id && !jobs.some(job => job.id === id && (job.canCheckNow ?? (job.status === 'queued' && !job.runId))))) throw new Error('Choose a queued task in this conversation.');
    if (sending || busyAction) return;
    const sourceRoom = roomId, epoch = generation, attempt = ++serial;
    busyAction = 'check:' + (id || 'all'); error = ''; clear(); paint();
    try {
      const result = await request('/local/together/handoffs/check', {sessionId:sourceRoom,...(id ? {id} : {})});
      if (epoch !== generation || sourceRoom !== roomId || attempt !== serial) return;
      jobs = (result.handoffs ?? []).filter(job => job.roomId === sourceRoom); return result;
    } catch (e) {
      if (epoch !== generation || sourceRoom !== roomId || attempt !== serial) return;
      error = e.message || "Couldn't check Development."; throw e;
    } finally {
      if (epoch === generation && sourceRoom === roomId && attempt === serial) { busyAction = null; paint(); queue(!!error); }
    }
  }
  paint();
  return {
    setRoom(id) {
      if (roomId === id) return;
      generation++; serial++; clear(); roomId = id || null; jobs = []; error = ""; sending = false; requestId = null; busyAction = null; actionRequests.clear(); paint();
      if (visible) refresh();
    },
    show() { visible = true; refresh(); },
    hide() { visible = false; clear(); },
    refresh,
    control,
    checkNow,
    acceptReceipt(receipt) {
      if (!roomId || receipt.sessionId !== roomId || sending || busyAction) return;
      serial++; clear(); jobs = (receipt.handoffs ?? []).filter(job => job.roomId === roomId); error = ''; paint(); queue();
    },
    async send({ requestedAgent = null } = {}) {
      if (!roomId) throw new Error("Run a planning round before sending to Development.");
      if (sending || busyAction) return;
      const id = roomId, epoch = generation, attempt = ++serial;
      requestId ??= newRequestId(); sending = true; error = ""; clear(); paint();
      try {
        const result = await request("/local/together/handoff", { sessionId: id, requestId, ...(requestedAgent ? { requestedAgent } : {}) });
        if (epoch !== generation || id !== roomId || attempt !== serial) return;
        jobs = (result.handoffs ?? []).filter(job => job.roomId === id); requestId = null; return result;
      } catch (e) {
        if (epoch !== generation || id !== roomId || attempt !== serial) return;
        error = e.message || "Couldn't send to Development."; throw e;
      } finally {
        if (epoch === generation && id === roomId && attempt === serial) { sending = false; paint(); queue(!!error); }
      }
    },
    lock() { generation++; serial++; clear(); roomId = null; visible = false; sending = false; jobs = []; error = ""; requestId = null; busyAction = null; actionRequests.clear(); paint(); },
  };
}

function createStage() {
  const root = el("div", "ct-stage"); root.setAttribute("role", "status");
  const track = el("div", "ct-stage-track"), label = el("div", "ct-stage-label");
  root.append(track, label);
  let steps = [], activity = null;
  const paint = () => {
    const done = steps.length > 0 && steps.every((x) => SETTLED.has(x.status));
    const all = [{ speaker: "you", status: "completed" }, ...steps, { speaker: "you", status: done ? "thinking" : "queued", turn: true }];
    track.replaceChildren();
    all.forEach((x, i) => {
      if (i) track.append(el("span", "ct-stage-line" + (SETTLED.has(all[i - 1].status) ? " is-on" : "")));
      track.append(el("span", `ct-stage-pill ct-v-${x.speaker} is-${x.status}`, x.turn ? "Your turn" : VOICES[x.speaker] ?? x.speaker));
    });
    const at = steps.findIndex((x) => x.status === "thinking"), live = steps[at];
    label.textContent = live && activity?.speaker === live.speaker ? `${VOICES[live.speaker]} · ${activity.label}…` : live
      ? (at > 0 && steps[at - 1].status === "completed" ? `${VOICES[live.speaker]} is reading ${VOICES[steps[at - 1].speaker]} and weighing in…` : `${VOICES[live.speaker]} is thinking it over…`)
      : done ? "Your turn. Push back on either idea, or ask for another round." : steps.length ? "Up next…" : "Sharing your message with both…";
  };
  paint();
  return {
    el: root,
    setSteps(next) { steps = (next ?? []).map(({ speaker, status }) => ({ speaker, status })); paint(); },
    setActivity(speaker, label) { activity = { speaker, label }; paint(); },
    hopTo() {}, setTodos() {}, stepStart() {}, stepEnd() {}, fixBugs() {},
    finish() { root.classList.add("ct-stage-done"); setTimeout(() => root.remove(), 700); },
  };
}
// "#### Codex" / "#### Claude" sections → one card per voice; notes and choices stay outside.
function groupVoices(root) {
  let card = null;
  for (const n of [...root.children]) {
    const name = n.matches("p.ct-h") ? n.textContent.trim().toLowerCase() : "";
    if (name === "codex" || name === "claude" || name === "development") {
      card = el("div", `ct-voice ct-v-${name}`); card.append(el("div", "ct-voice-tag", VOICES[name]));
      n.replaceWith(card); continue;
    }
    if (n.matches(".ct-choices, .ct-callout")) { card = null; continue; }
    if (card) card.append(n);
  }
  // Every voice stays up front: its opening line and first view/widget show; anything after folds inside its own card.
  for (const c of root.querySelectorAll(":scope > .ct-voice")) {
    const kids = [...c.children].slice(1);
    const lead = kids.find((n) => n.matches("p")), main = kids.find((n) => n.matches(".ct-view, .ct-w, ul, ol, pre"));
    const rest = kids.filter((n) => n !== lead && n !== main);
    if (rest.length < 2) continue;
    const more = el("details", "ct-voice-more"), sum = el("summary");
    sum.append(el("span", "", `More from ${c.querySelector(".ct-voice-tag").textContent}`), el("span", "ct-tier-count", String(rest.length)));
    more.append(sum, ...rest); c.append(more);
  }
}

function createPond(start = 0) {
  const root = el("div", "ct-pond"); root.setAttribute("role", "img");
  const sky = el("div", "ct-sky"), hills = el("div", "ct-hills"), water = el("div", "ct-water");
  const far = el("div", "ct-pond-far"), track = el("div", "ct-pond-track"), air = el("div", "ct-pond-air");
  sky.append(el("div", "ct-sun"));
  for (let k = 0; k < 14; k++) { const s = el("span", "ct-star"); s.style.cssText = `left:${rand(k, 11) * 100}%;top:${4 + rand(k, 12) * 40}px;animation-delay:${(-rand(k, 13) * 3).toFixed(2)}s`; sky.append(s); }
  hills.innerHTML = TREES_SVG + TREES_SVG;
  for (let k = 0; k < 3; k++) { const p = el("span", "ct-petal"); p.style.cssText = `top:${70 + k * 34}px;animation-duration:${22 + k * 7}s;animation-delay:${-k * 9}s`; water.append(p); }
  const frogShadow = el("div", "ct-frog-shadow");
  const frog = el("div", "ct-frog"), body = el("div", "ct-frog-body"), tongue = el("div", "ct-tongue");
  body.innerHTML = FROG_SVG; frog.append(body);
  const hud = el("div", "ct-pond-hud"), badge = el("div", "ct-pond-badge"), flyBadge = el("div", "ct-pond-badge ct-pond-flies");
  hud.append(badge, flyBadge);
  const reedsL = el("div", "ct-reeds ct-reeds-l"), reedsR = el("div", "ct-reeds ct-reeds-r");
  reedsL.innerHTML = reedsR.innerHTML = REEDS_SVG;
  track.append(frogShadow, frog);
  root.append(sky, hills, water, el("div", "ct-pond-ripples"), far, track, air, tongue, reedsL, reedsR, hud);
  // Distant pads drift slower than the frog (depth).
  for (let k = 0; k < 40; k++) { const d = el("span", "ct-far-pad"); d.style.cssText = `left:${k * 70 + rand(k, 7) * 40}px;top:${58 + rand(k, 8) * 20}px;--sz:${8 + rand(k, 9) * 10}px`; far.append(d); }

  const stats = frogStats(); stats.hops ??= 0; stats.best ??= 0; stats.flies ??= 0;
  let at = 0, target = 0, busy = false, done = false, cam = 0, caught = 0, lastAct = performance.now(), lastAuto = performance.now(), ribbitAt = 0;
  const names = [], pads = [];
  const motion = !reduceMotion();

  function addPad(i, animate, name) {
    const p = padPos(i), milestone = i > 0 && i % 10 === 0;
    const [hue, sat] = TOOL_HUE[name] ?? [110 + Math.round(rand(i, 1) * 24), 52];
    const pad = el("div", "ct-pad" + (i === 0 ? " ct-pad-start" : "") + (milestone ? " ct-pad-lotus" : ""));
    const bob = el("div", "ct-pad-bob"); bob.innerHTML = PAD_SVG(hue, sat); pad.append(bob);
    pad.style.cssText = `left:${p.x}px;top:${p.y}px;--r:${Math.round(rand(i, 2) * 360)}deg;--s:${(milestone ? 1.12 : 0.88 + rand(i, 3) * 0.24).toFixed(2)};--i:${i}`;
    if (i > 0) bob.append(el("span", "ct-pad-n", String(i)));
    if (milestone) { const f = el("span", "ct-pad-bloom"); f.innerHTML = LOTUS_SVG; bob.append(f); }
    else if (i > 0 && i % 5 === 0) { const f = el("span", "ct-pad-flower"); f.innerHTML = FLOWER_SVG(); bob.append(f); }
    if (!animate) pad.classList.add("ct-pad-still");
    const shade = el("div", "ct-pad-shade"); shade.style.cssText = `left:${p.x + 3}px;top:${p.y + 6}px;--s:${pad.style.getPropertyValue("--s")}`;
    if (animate) shade.classList.add("ct-shade-in");
    track.insertBefore(shade, frogShadow); track.insertBefore(pad, frogShadow); pads[i] = pad;
  }
  const place = (i) => { const p = padPos(i); frog.style.transform = `translate(${p.x}px,${p.y}px)`; frogShadow.style.transform = `translate(${p.x}px,${p.y + 3}px)`; };
  function camera(i, smooth) {
    const w = root.clientWidth || 320; cam = Math.max(0, padPos(i).x - w * 0.42);
    const t = smooth ? "transform .6s cubic-bezier(.3,.7,.3,1)" : "none";
    track.style.transition = far.style.transition = hills.style.transition = t;
    track.style.transform = `translateX(${-cam}px)`; far.style.transform = `translateX(${-cam * 0.35}px)`; hills.style.transform = `translateX(${-cam * 0.12}px)`;
  }
  const frogXY = () => { const p = padPos(at); return { x: p.x - cam, y: p.y }; };
  function paintHud(pop) {
    badge.textContent = String(at); badge.setAttribute("aria-label", `${at} steps`);
    const left = flies.filter((f) => f.kind === "todo" && !f.eating).length, bugs = flies.filter((f) => f.kind === "bug" && !f.eating).length;
    // (Running steps show as their own fly; the counter tracks to-dos, bugs and what's been eaten.)
    // Icons + numbers: flies waiting, bugs, eaten.
    const parts = [];
    if (left) parts.push(`<span class="ct-cnt">${FLY_SVG}<b>${left}</b></span>`);
    if (bugs) parts.push(`<span class="ct-cnt ct-cnt-bug">${FLY_SVG}<b>${bugs}</b></span>`);
    if (eaten) parts.push(`<span class="ct-cnt ct-cnt-eaten"><i>✓</i><b>${eaten}</b></span>`);
    flyBadge.innerHTML = parts.join(""); flyBadge.hidden = !parts.length;
    flyBadge.setAttribute("aria-label", `${left} to do, ${bugs} bugs, ${eaten} done`);
    root.setAttribute("aria-label", `Claude has taken ${at} step${at === 1 ? "" : "s"}`);
    if (pop) { badge.classList.remove("ct-pop"); void badge.offsetWidth; badge.classList.add("ct-pop"); }
  }
  function fx(cls, x, y, text, life = 900, layer = track) { const s = el("span", cls, text); s.style.cssText = `left:${x}px;top:${y}px`; layer.append(s); setTimeout(() => s.remove(), life); return s; }
  function sparkle(x, y) { for (let k = 0; k < 10; k++) { const s = fx("ct-spark", x, y, undefined, 900); s.style.setProperty("--a", `${k * 36}deg`); s.style.setProperty("--d", `${26 + rand(k, at) * 18}px`); } }

  async function hop(i, ms, name) {
    const a = padPos(at), b = padPos(i), top = Math.min(a.y, b.y) - 46;
    addPad(i, true, name); camera(i, true); lastAct = performance.now();
    if (!motion) { at = i; place(i); paintHud(); return; }
    await new Promise((r) => setTimeout(r, Math.min(180, ms * 0.3)));
    frog.classList.add("ct-airborne");
    frogShadow.animate([
      { transform: `translate(${a.x}px,${a.y + 3}px) scale(1)`, opacity: 1 },
      { transform: `translate(${(a.x + b.x) / 2}px,${(a.y + b.y) / 2 + 3}px) scale(.55)`, opacity: .45, offset: 0.55 },
      { transform: `translate(${b.x}px,${b.y + 3}px) scale(1)`, opacity: 1 },
    ], { duration: ms, easing: "cubic-bezier(.35,.1,.3,1)" });
    await frog.animate([
      { transform: `translate(${a.x}px,${a.y}px) scale(1,1)` },
      { transform: `translate(${a.x}px,${a.y + 3}px) scale(1.16,.8)`, offset: 0.16 },
      { transform: `translate(${(a.x + b.x) / 2}px,${top}px) scale(.88,1.16) rotate(-6deg)`, offset: 0.55 },
      { transform: `translate(${b.x}px,${b.y + 3}px) scale(1.2,.8)`, offset: 0.86 },
      { transform: `translate(${b.x}px,${b.y}px) scale(1,1)` },
    ], { duration: ms, easing: "cubic-bezier(.35,.1,.3,1)" }).finished.catch(() => {});
    frog.classList.remove("ct-airborne");
    at = i; place(i); stats.hops++;
    fx("ct-splash", b.x, b.y, undefined, 800);
    for (let k = 0; k < 7; k++) { const d = fx("ct-drop", b.x, b.y, undefined, 700); d.style.setProperty("--dx", `${(k - 3) * 7 + (rand(k, i) - 0.5) * 6}px`); d.style.setProperty("--h", `${14 + rand(k, i + 1) * 18}px`); }

    if (i % 10 === 0) { sparkle(b.x, b.y - 8); paintHud(true); } else paintHud();
    pads[i]?.animate([{ transform: "translate(-50%,-50%) rotate(var(--r)) scale(var(--s)) scaleY(.58)" }, { transform: "translate(-50%,-45%) rotate(var(--r)) scale(calc(var(--s) * .9)) scaleY(.58)" }, { transform: "translate(-50%,-50%) rotate(var(--r)) scale(var(--s)) scaleY(.58)" }], { duration: 380, easing: "ease-out" });
  }
  async function run() {
    if (busy) return; busy = true;
    while (at < target && !done) { const backlog = target - at; await hop(at + 1, backlog > 5 ? 260 : backlog > 2 ? 380 : 540, names[at + 1]); }
    busy = false;
  }

  // ----- flies = Claude's real to-dos and problems (nothing random, nothing to tap) -----
  // A to-do item is a fly with its name; the one in progress hovers in front of the frog.
  // When Claude marks it done, the frog eats it. A failed step shows a red bug until that kind of step works again.
  const flies = [];
  let eaten = 0, eatChain = Promise.resolve();
  const MAX_VISIBLE = 6, short = (s) => (s.length > 30 ? s.slice(0, 28) + "…" : s);
  function makeFly(key, label, kind) {
    const w = root.clientWidth || 320, m = frogXY();
    const f = { key, label, kind, state: "pending", el: el("div", `ct-fly ct-fly-${kind}`), ph: Math.random() * 6, x: 0, y: 0 };
    f.ax = f.tx = Math.min(w - 40, m.x + 70 + Math.random() * Math.max(40, w * 0.45)); f.ay = f.ty = 26 + Math.random() * 60;
    f.el.innerHTML = FLY_SVG; f.tag = el("span", "ct-fly-tag", short(label)); f.el.append(f.tag);
    air.append(f.el); flies.push(f); layoutFlies();
    return f;
  }
  function dropFly(f) { const i = flies.indexOf(f); if (i >= 0) flies.splice(i, 1); f.el.classList.add("ct-fly-gone"); setTimeout(() => f.el.remove(), 400); layoutFlies(); }
  function layoutFlies() {
    const alive = flies.filter((f) => !f.eating);
    const active = alive.find((f) => f.kind === "bug") ?? alive.findLast((f) => f.kind === "step") ?? alive.find((f) => f.state === "in_progress") ?? null;
    alive.forEach((f, i) => { f.el.hidden = i >= MAX_VISIBLE && f !== active; f.el.classList.toggle("ct-fly-active", f === active); f.active = f === active; });
    paintHud();
  }
  function eat(f, instant = false) {
    if (f.eating) return eatChain; f.eating = true; layoutFlies();
    eatChain = eatChain.then(() => doEat(f, instant)); return eatChain;
  }
  async function doEat(f, instant) {
    while (busy && !done) await new Promise((r) => setTimeout(r, 100)); // let a hop land first
    if (instant || !motion || !root.isConnected) { f.el.remove(); flies.splice(flies.indexOf(f), 1); if (f.kind !== "bug") eaten++; layoutFlies(); return; }
    f.el.hidden = false; lastAct = performance.now();
    const m = frogXY(), mx = m.x + 2, my = m.y - 12, dx = f.x - mx, dy = f.y - my, len = Math.hypot(dx, dy), ang = Math.atan2(dy, dx);
    tongue.style.cssText = `left:${mx}px;top:${my}px;width:${len}px;transform:rotate(${ang}rad) scaleX(0)`;
    body.classList.add("ct-gulp");
    await tongue.animate([{ transform: `rotate(${ang}rad) scaleX(0)` }, { transform: `rotate(${ang}rad) scaleX(1)`, offset: 0.45 }, { transform: `rotate(${ang}rad) scaleX(0)` }], { duration: 320, easing: "ease-in-out" }).finished.catch(() => {});
    f.el.remove(); const i = flies.indexOf(f); if (i >= 0) flies.splice(i, 1);
    if (f.kind !== "bug") { eaten++; stats.flies++; }
    fx("ct-eaten-tag" + (f.kind === "bug" ? " ct-eaten-bug" : ""), m.x, m.y - 50, short(f.label), 1600, air);
    flyBadge.classList.remove("ct-pop"); void flyBadge.offsetWidth; flyBadge.classList.add("ct-pop");
    setTimeout(() => body.classList.remove("ct-gulp"), 250);
    layoutFlies();
    await new Promise((r) => setTimeout(r, 260));
  }
  function setTodos(todos = [], instant = false) {
    const keys = new Set();
    for (const td of todos) {
      const key = String(td.content ?? td.activeForm ?? "").trim(); if (!key) continue; keys.add(key);
      let f = flies.find((x) => x.kind === "todo" && x.key === key);
      if (td.status === "completed") {
        if (f && !f.eating) eat(f, instant);
        else if (!f && !doneKeys.has(key)) { if (instant) eaten++; else { f = makeFly(key, td.content ?? key, "todo"); setTimeout(() => eat(f), 350); } }
        doneKeys.add(key);
      } else {
        if (!f) f = makeFly(key, td.content ?? key, "todo");
        f.state = td.status; if (td.status === "in_progress" && td.activeForm) f.tag.textContent = short(td.activeForm);
      }
    }
    for (const f of [...flies]) if (f.kind === "todo" && !f.eating && !keys.has(f.key)) dropFly(f);
    layoutFlies();
  }
  const doneKeys = new Set();
  let raf = 0;
  function tick(now) {
    if (done && !root.isConnected) return;
    const w = root.clientWidth || 320, m = frogXY();
    let focus = null;
    for (const f of flies) {
      if (f.el.hidden) continue;
      // The active fly hovers just in front of the frog; the rest drift around the far side of the pond.
      if (f.active && !f.eating) { f.tx = Math.min(w - 30, m.x + 44); f.ty = Math.max(22, m.y - 58); }
      else if (Math.hypot(f.tx - f.ax, f.ty - f.ay) < 4) { f.tx = Math.min(w - 30, Math.max(m.x + 70, Math.random() * w)); f.ty = 24 + Math.random() * 66; }
      const k = f.active ? 0.05 : 0.012;
      f.ax += (f.tx - f.ax) * k; f.ay += (f.ty - f.ay) * k; f.ph += 0.05;
      const wob = f.active ? 6 : 16;
      f.x = f.ax + Math.sin(f.ph * 1.7) * wob; f.y = f.ay + Math.cos(f.ph * 2.3) * (wob * 0.55);
      f.el.style.transform = `translate(${f.x}px,${f.y}px)`;
      if (f.active || !focus) focus = f;
    }
    // The frog keeps an eye on what it's working on.
    if (focus) { const ex = Math.max(-1.2, Math.min(1.2, (focus.x - m.x) / 60)), ey = Math.max(-1, Math.min(1, (focus.y - (m.y - 14)) / 60)); body.style.setProperty("--ex", ex.toFixed(2)); body.style.setProperty("--ey", ey.toFixed(2)); }
    raf = requestAnimationFrame(tick);
  }

  for (let i = 0; i <= start; i++) addPad(i, false);
  at = target = start; place(start); paintHud();
  requestAnimationFrame(() => camera(start, false));
  if (motion) raf = requestAnimationFrame(tick);
  return {
    el: root,
    hopTo(n, name) { if (name) names[n] = name; if (n > target) { target = n; run(); } },
    setTodos,
    bug(key, label) { if (!flies.some((f) => f.key === key)) { makeFly(key, label, "bug").tool = key.split(":")[0]; } },
    fixBugs(tool) { for (const f of [...flies]) if (f.kind === "bug" && f.tool === tool && !f.eating) eat(f); },
    // Every step is a fly while it runs: eaten when it finishes, or it turns into a red bug if it failed.
    stepStart(id, label) { if (!flies.some((f) => f.key === id)) { const f = makeFly(id, label, "step"); f.state = "in_progress"; layoutFlies(); } },
    stepEnd(id, ok, tool) {
      const f = flies.find((x) => x.key === id && x.kind === "step"); if (!f) return;
      if (ok) eat(f);
      else { f.kind = "bug"; f.tool = tool; f.el.className = "ct-fly ct-fly-bug"; f.tag.textContent = short(f.label); layoutFlies(); }
    },
    // Finished: a happy jump, the score, then the pond tucks away so the answer has the space.
    async finish() {
      while (busy && at < target) await new Promise((r) => setTimeout(r, 120));
      await eatChain;
      done = true;
      const best = at > stats.best && at >= 3; if (at > stats.best) stats.best = at; saveStats(stats);
      if (!root.isConnected) { cancelAnimationFrame(raf); return; }
      if (motion) {
        const p = padPos(at); sparkle(p.x, p.y - 10);
        await frog.animate([{ transform: `translate(${p.x}px,${p.y}px)` }, { transform: `translate(${p.x}px,${p.y - 36}px) rotate(-12deg) scale(1.1)`, offset: 0.45 }, { transform: `translate(${p.x}px,${p.y}px) scale(1.15,.85)`, offset: 0.85 }, { transform: `translate(${p.x}px,${p.y}px)` }], { duration: 620, easing: "ease-in-out" }).finished.catch(() => {});
      }
      const left = flies.filter((f) => !f.eating).length;
      badge.textContent = best ? `${at} ★` : String(at); badge.classList.add("ct-pond-done-badge");

      await new Promise((r) => setTimeout(r, motion ? 1100 : 0));
      root.classList.add("ct-pond-done");
      setTimeout(() => { cancelAnimationFrame(raf); root.remove(); }, motion ? 900 : 0);
    },
  };
}

const STEP_KIND = { Bash: ["Ran", "cmd", 168], Read: ["Read", "doc", 112], Edit: ["Edited", "pen", 78], MultiEdit: ["Edited", "pen", 78], Write: ["Wrote", "pen", 78], NotebookEdit: ["Edited", "pen", 78], Grep: ["Searched", "find", 140], Glob: ["Found files", "find", 140], WebFetch: ["Fetched", "web", 262], WebSearch: ["Searched the web", "web", 262], Task: ["Agent", "agent", 28], Agent: ["Agent", "agent", 28], TodoWrite: ["Planned", "list", 205] };
const STEP_STATUS = { Bash: "Running a command…", Read: "Reading…", Edit: "Editing…", MultiEdit: "Editing…", Write: "Writing…", Grep: "Searching…", Glob: "Finding files…", WebFetch: "Fetching a page…", WebSearch: "Searching the web…", Task: "Working with an agent…", Agent: "Working with an agent…", TodoWrite: "Planning…" };
const STEP_ICON = { cmd: '<path d="M3 4.5l3.5 3.5L3 11.5M8.5 12h4.5"/>', doc: '<path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3"/>', pen: '<path d="M3 13l.8-3.2 7.4-7.4 2.4 2.4-7.4 7.4z"/>', find: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2l3.6 3.6"/>', web: '<circle cx="8" cy="8" r="5.8"/><path d="M2.2 8h11.6M8 2.2c2.2 2.4 2.2 9.2 0 11.6M8 2.2c-2.2 2.4-2.2 9.2 0 11.6"/>', agent: '<circle cx="8" cy="5.8" r="2.6"/><path d="M3.2 13.8c.6-3 2.4-4.6 4.8-4.6s4.2 1.6 4.8 4.6"/>', list: '<path d="M6 4.5h7M6 8h7M6 11.5h7M3 4.5h.01M3 8h.01M3 11.5h.01"/>', tool: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v2.4M8 11.8v2.4M1.8 8h2.4M11.8 8h2.4"/>' };
function stepDetail(name, i) {
  if (name === "Bash") return i.description || i.command || "";
  const file = i.file_path || i.notebook_path; if (file) return String(file).split("/").pop();
  if (i.pattern) return i.pattern + (i.path ? ` · ${String(i.path).split("/").pop()}` : "");
  if (i.url) { try { return new URL(i.url).host + new URL(i.url).pathname.replace(/\/$/, ""); } catch { return i.url; } }
  if (i.query) return i.query;
  if (Array.isArray(i.todos)) return `${i.todos.length} item${i.todos.length === 1 ? "" : "s"}`;
  return i.description || i.prompt || "";
}

// A conversation owns its controller for its whole lifetime. Navigating changes which
// controller is visible; it never changes a running controller's provider or session.
export function createParallelChatRouter({ mount, initialSession = () => null, remember = () => {}, onVisible = () => {} }) {
  const surfaces = new Map(), latest = new Map();
  let current = null, visible = false, sequence = 0;
  const publishPresence = () => onVisible(visible && current && current.tab !== 'terminal' ? { chat: current.provider, sessionId: current.sessionId } : null);
  const isWorking = () => [...new Set(surfaces.values())].some((surface) => surface.ui?.isWorking());
  const hasPendingInput = () => [...new Set(surfaces.values())].some(surface => surface.ui?.hasPendingInput?.());
  const select = (provider, { sessionId, fresh = false, tab = provider } = {}) => {
    if (!['claude', 'codex', 'together', 'local', 'people'].includes(provider)) throw new Error('Unknown chat provider.');
    let surface = !fresh && sessionId === undefined ? latest.get(provider) : null;
    const id = sessionId === undefined ? initialSession(provider) : sessionId;
    if (!surface && !fresh && id) surface = surfaces.get(provider + ':' + id);
    if (!surface) {
      const key = provider + ':' + (!fresh && id || 'new-' + ++sequence);
      surface = { key, provider, sessionId: fresh ? null : id, ui: null };
      surfaces.set(key, surface);
      surface.ui = mount({
        provider, sessionId: surface.sessionId, isAnyWorking: isWorking, hasAnyPendingInput: hasPendingInput,
        onProvider: (next) => select(next),
        onSession: (next) => select(provider, { sessionId: next }),
        onNew: () => select(provider, { fresh: true }),
        // Together → a fresh Claude/Codex chat that starts working from the shared plan.
        onHandoff: (target, text) => { const ui = select(target, { fresh: true }); setTimeout(() => ui.send?.(text), 50); },
        onIdentity: (next) => {
          if (!next) return;
          surfaces.delete(surface.key); surface.key = provider + ':' + next;
          surface.sessionId = next; surfaces.set(surface.key, surface);
          remember(provider, next);
          if (current === surface) publishPresence();
        },
      });
    }
    if (current && current !== surface) current.ui.hide();
    current = surface; surface.tab = tab; latest.set(provider, surface);
    if (visible) surface.ui.show(tab);
    publishPresence();
    return surface.ui;
  };
  return {
    select,
    setVisible(next) { visible = next; if (current) next ? current.ui.show(current.tab) : current.ui.hide(); publishPresence(); },
    isWorking,
    hasPendingInput,
    lock() { visible = false; for (const surface of new Set(surfaces.values())) surface.ui.lock(); surfaces.clear(); latest.clear(); current = null; publishPresence(); },
    get current() { return current; },
    get size() { return surfaces.size; },
    get all() { return [...new Set(surfaces.values())]; },
  };
}

// The dock: one place to switch between Claude, Codex, Together, Local and Terminal, see who is working
// and what is happening right now. Everything else (shared tasks, other devices' runs) is one tap away.
const DOCK = [["claude", "Claude"], ["codex", "Codex"], ["together", "Together"], ["local", "Local"], ["people", "People"], ["terminal", "Terminal"]];
// One symbol per assistant (stroke icons, coloured by voice): spark = Claude, hexagon = Codex,
// two rings = Together, chip = Local, prompt = Terminal.
const DOCK_ICON = {
  claude: '<path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4"/>',
  codex: '<path d="M12 2.8 20 7.4v9.2l-8 4.6-8-4.6V7.4z"/><path d="M9.5 10 7.5 12l2 2M14.5 10l2 2-2 2"/>',
  together: '<circle cx="9" cy="12" r="5.5"/><circle cx="15" cy="12" r="5.5"/>',
  local: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 1.5v2.5M15 1.5v2.5M9 20v2.5M15 20v2.5M1.5 9h2.5M1.5 15h2.5M20 9h2.5M20 15h2.5"/><rect x="8.5" y="8.5" width="7" height="7" rx="1.5"/>',
  people: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><circle cx="16.5" cy="9.5" r="2.6"/><path d="M15.2 14.3c2.6-.4 4.6 1.2 5.3 4.2"/>',
  terminal: '<rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="m7.5 10 3 2.5-3 2.5M12.5 15.5h4"/>',
};
const dockIcon = (id) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${DOCK_ICON[id]}</svg>`;
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
// How much you page back through earlier exchanges (swipes and ‹ count). Decays as you send new
// messages, so the pager is prominent only for people who actually use it.
const pagerUse = { get: () => Number(pref('pagerUse') || 0), bump() { pref('pagerUse', String(Math.min(10, this.get() + 1))); }, decay() { pref('pagerUse', String(Math.round(this.get() * 80) / 100)); } };
export function mountClaudeTerminal({ toast, root = document.querySelector('#claude-screen') }) {
  // The island: one centred, living bar. The open assistant's bead grows to show what it's doing
  // (label, step meter, time); other beads are symbols with a light when they work.
  const dock = el('div', 'ct-dock'), island = el('div', 'ct-island');
  island.setAttribute('role', 'tablist'); island.setAttribute('aria-label', 'Assistants');
  const beads = new Map(), seg = el('div', 'ct-seg'), pill = el('span', 'ct-pill'), status = el('button', 'ct-dock-status'); status.type = 'button';
  seg.style.setProperty('--n', String(DOCK.length));
  pill.setAttribute('aria-hidden', 'true'); status.setAttribute('aria-live', 'polite'); seg.append(pill);
  // Tap the live line to switch a bubbly overlay of what the assistant is doing (replaces the pill above the reply).
  let liveSheet = null, liveTimer = 0;
  const closeLive = () => { clearInterval(liveTimer); const sh = liveSheet; liveSheet = null; if (!sh) return; sh.classList.add('is-out'); setTimeout(() => sh.remove(), 260); };
  const paintLive = () => {
    if (!liveSheet) return;
    const w = [...document.querySelectorAll('.ct-turn .ct-work.ct-live')].pop();
    const head = liveSheet.querySelector('.ct-ls-head'), body = liveSheet.querySelector('.ct-ls-body');
    head.textContent = status.textContent || 'Working';
    body.replaceChildren(...(w ? [...w.querySelectorAll('.ct-work-body > *')].map((n) => n.cloneNode(true)) : []));
    if (!body.children.length) body.append(el('p', 'ct-ls-empty', 'Thinking…'));
  };
  status.onclick = () => {
    if (liveSheet) return closeLive();
    liveSheet = el('div', 'ct-live-sheet'); liveSheet.append(el('div', 'ct-ls-head'), el('div', 'ct-ls-body'));
    liveSheet.addEventListener('click', (e) => { if (e.target === liveSheet) closeLive(); });
    document.body.append(liveSheet); paintLive(); liveTimer = setInterval(() => { if (!status.classList.contains('is-on')) return closeLive(); paintLive(); }, 800);
  };
  for (const [id, label] of DOCK) {
    const b = el('button', `ct-bead ct-v-${id}`); b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.id = id; b.setAttribute('aria-label', label);
    const ico = el('span', 'ct-bead-ico'); ico.innerHTML = dockIcon(id);
    const ctx = el('span', 'ct-bead-ctx'), what = el('span', 'ct-bead-what'), meter = el('span', 'ct-bead-meter'), time = el('span', 'ct-bead-time');
    for (let k = 0; k < 5; k++) meter.append(el('i'));
    ctx.append(what, meter, time);
    b.append(ico, el('span', 'ct-bead-light'), ctx);
    b.onclick = () => { go(id); setPick(false); }; beads.set(id, { b, what, meter, time }); seg.append(b);
  }
  // Pager: full arrows if you page back often (or you're not on the latest exchange), otherwise a quiet count.
  const pg = el('div', 'ct-island-pager'), pgPrev = el('button', 'ct-pg-btn', '‹'), pgLabel = el('button', 'ct-pg-label'), pgNext = el('button', 'ct-pg-btn', '›');
  [pgPrev, pgLabel, pgNext].forEach((x) => { x.type = 'button'; });
  pgPrev.setAttribute('aria-label', 'Earlier exchange'); pgNext.setAttribute('aria-label', 'Later exchange');
  pgPrev.onclick = () => { router.current?.ui.page?.(-1); paint(); };
  pgNext.onclick = () => { router.current?.ui.page?.(1); paint(); };
  pgLabel.onclick = () => { const info = router.current?.ui.pagerInfo?.(); if (info && info.at < info.n - 1) router.current.ui.page('latest'); else router.current?.ui.page?.(-1); paint(); };
  pg.append(pgPrev, pgLabel, pgNext);
  const menu = el('button', 'ct-island-menu'), badge = el('span', 'ct-island-badge');
  menu.type = 'button'; menu.setAttribute('aria-label', 'Conversations, new chat and settings');
  menu.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 7h14M5 12h14M5 17h9"/></svg>';
  menu.append(badge); badge.hidden = true;
  menu.onclick = (e) => { e.stopPropagation(); router.current?.ui.openPanel?.(serverTasks); };
  // The six assistants live behind one button beside the message box (the current one's symbol);
  // tapping it opens them in a small floating bar just above, and picking one closes it again.
  const pick = el('button', 'ct-switch-btn'), pop = el('div', 'ct-switch-pop');
  pick.type = 'button'; pick.setAttribute('aria-haspopup', 'true'); pick.setAttribute('aria-expanded', 'false');
  pop.hidden = true; pop.append(seg);
  const placePop = () => { const r = pick.getBoundingClientRect(); pop.style.bottom = `${Math.max(8, innerHeight - r.top + 8)}px`; pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`; };
  const setPick = (open) => { pop.hidden = !open; pick.setAttribute('aria-expanded', String(open)); pick.classList.toggle('on', open); if (open) placePop(); };
  pick.onclick = (e) => { e.preventDefault(); e.stopPropagation(); setPick(pop.hidden); };
  document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target) && !pick.contains(e.target)) setPick(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { setPick(false); pick.focus(); } });
  addEventListener('resize', () => { if (!pop.hidden) placePop(); });
  // Put the button at the start of whichever message box is showing; with no box (Terminal) it waits in the dock.
  const seatPick = () => {
    const surface = [...surfaces.children].find((x) => !x.hidden);
    const row = surface?.querySelector('.ct-compose-row, .pc-compose');
    const home = row && row.offsetParent !== null ? row : island;
    if (pick.parentNode !== home) home.prepend(pick);
  };
  island.append(pg, menu);
  // One glass capsule, fixed-width cells, one pill. Position is a single number (--p = fractional cell index), so
  // there is nothing to measure: tap/paint set it to an integer and the CSS spring glides; dragging sets it
  // continuously from your finger with the transition off, and release snaps to the nearest cell.
  const ids = DOCK.map((d) => d[0]);
  let drag = null;
  const setP = (p) => seg.style.setProperty('--p', String(p));
  const near = (i) => beads.forEach(({ b }, id) => b.classList.toggle('is-near', i != null && ids.indexOf(id) === i));
  const fracAt = (x) => { const r = seg.getBoundingClientRect(), cell = (r.width - 8) / ids.length; return Math.max(0, Math.min(ids.length - 1, (x - r.left - 4) / cell - .5)); };
  seg.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' || !e.target.closest?.('.ct-bead')) return; drag = { id: e.pointerId, x: e.clientX, on: false }; });
  seg.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.on) { if (Math.abs(e.clientX - drag.x) < 8) return; drag.on = true; seg.classList.add('is-dragging'); try { seg.setPointerCapture(e.pointerId); } catch {} if (navigator.vibrate) navigator.vibrate(4); }
    const p = fracAt(e.clientX); setP(p); const i = Math.round(p); if (drag.i !== i) { drag.i = i; near(i); }
  });
  const finish = (e, cancel) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag; drag = null;
    if (!d.on) return;
    seg.classList.remove('is-dragging'); near(null);
    const eat = (c) => { c.stopPropagation(); c.preventDefault(); }; seg.addEventListener('click', eat, true); setTimeout(() => seg.removeEventListener('click', eat, true), 320);
    const target = cancel ? null : ids[Math.round(fracAt(e.clientX))];
    if (target) { go(target); setPick(false); } paint();
  };
  seg.addEventListener('pointerup', (e) => finish(e, false)); seg.addEventListener('pointercancel', (e) => finish(e, true));
  dock.append(status, island);
  const surfaces = el('div', 'ct-chat-surfaces');
  root.replaceChildren(surfaces, dock, pop);
  // Swipe in from the left edge opens conversations, new chat and settings.
  { let x0 = null, y0 = 0, done = false;
    const edge = Math.max(24, Math.round(innerWidth * 0.06));
    document.addEventListener('touchstart', (e) => { const t = e.touches[0]; x0 = !root.hidden && root.style.display !== 'none' && t.clientX <= edge ? t.clientX : null; y0 = t.clientY; done = false; }, { passive: true });
    document.addEventListener('touchmove', (e) => { if (x0 === null || done) return; const t = e.touches[0], dx = t.clientX - x0, dy = Math.abs(t.clientY - y0); if (dx > 56 && dx > dy * 1.6) { done = true; router.current?.ui.openPanel?.(serverTasks); } }, { passive: true });
    document.addEventListener('touchend', () => { x0 = null; }, { passive: true }); }
  let visible = false, generation = 0, tasksLoading = false, serverTasks = [], dockTab = pref('tab') || 'claude';
  // Opened from a notification (?chat=codex&session=…): land on that chat.
  const linked = (() => { const u = new URL(location.href), chat = u.searchParams.get('chat'), session = u.searchParams.get('session'); if (!['claude', 'codex', 'together', 'local', 'people'].includes(chat)) return null; u.searchParams.delete('chat'); u.searchParams.delete('session'); history.replaceState(history.state, '', u); return { chat, session: /^[0-9a-f-]{36}$/i.test(session ?? '') ? session : null }; })();
  if (linked) { dockTab = linked.chat; if (linked.session) pref(linked.chat === 'claude' ? 'session' : 'session.' + linked.chat, linked.session); }
  const router = createParallelChatRouter({
    initialSession: (provider) => pref(provider === 'claude' ? 'session' : 'session.' + provider) || null,
    remember: (provider, id) => pref(provider === 'claude' ? 'session' : 'session.' + provider, id),
    onVisible: publishNotificationContext,
    mount(options) {
      const surface = el('section', 'ct-chat-surface'); surface.hidden = true;
      surfaces.append(surface);
      if (options.provider === 'people') return mountPeopleChat({ root: surface, toast }); // real people, not an AI
      return mountChatSurface({ ...options, root: surface, toast, sharedTasks: () => serverTasks });
    },
  });
  function go(id) {
    dockTab = id;
    if (id === 'terminal') router.select(router.current?.provider ?? 'claude', { tab: 'terminal' });
    else router.select(id, { tab: id });
    paint();
  }
  function statusOf(id) {
    const mine = router.all.filter((x) => x.provider === id).map((x) => x.ui.status?.()).filter(Boolean);
    const live = mine.find((x) => x.working);
    if (live) return { working: true, label: live.label, since: live.since, steps: live.steps };
    const remote = serverTasks.find((t) => t.provider === id && t.status === 'running');
    if (remote) return { working: true, label: remote.summary || remote.title || 'working on another device', remote: true };
    return { working: false, error: mine.some((x) => x.error) };
  }
  const short = (label) => String(label || '').replace(/…$/, '').replace(/\b(?:\/?[\w.-]+\/)+([\w.-]+)/g, '$1');
  function paint() {
    const cur = router.current?.ui.currentTab?.() ?? dockTab;
    const active = cur === 'terminal' ? 'terminal' : router.current?.provider ?? dockTab;
    let busy = 0, line = '';
    if (!drag?.on) setP(Math.max(0, ids.indexOf(active)));
    for (const [id] of DOCK) {
      const { b, what, meter, time } = beads.get(id), st = id === 'terminal' ? { working: false } : statusOf(id), on = id === active;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on));
      b.classList.toggle('is-working', !!st.working); b.classList.toggle('is-error', !st.working && !!st.error);
      // Context only where there's something to say: the open bead while it works (or any working bead on wide screens).
      const open = !!st.working && (on || matchMedia('(min-width: 900px)').matches);
      b.classList.toggle('is-open', open);
      if (st.working) busy++;
      if (open) {
        what.textContent = short(st.label) || (st.remote ? 'on another device' : 'thinking');
        const n = Math.min(5, st.steps ?? 0); [...meter.children].forEach((x, k) => x.classList.toggle('on', k < n)); meter.hidden = !st.steps;
        time.textContent = st.since ? clock(performance.now() - st.since) : '';
        if (on) line = [what.textContent, time.textContent].filter(Boolean).join(' · ');
      }
      b.title = `${DOCK.find((d) => d[0] === id)[1]}${st.working ? ' · ' + (st.label || 'working') : st.error ? ' · last reply had a problem' : ''}`;
    }
    island.classList.toggle('is-busy', busy > 0);
    const curLabel = DOCK.find((d) => d[0] === active)?.[1] ?? 'Claude';
    if (pick.dataset.id !== active) { pick.dataset.id = active; pick.className = `ct-switch-btn ct-v-${active}${pop.hidden ? '' : ' on'}`; pick.innerHTML = `<span class="ct-bead-ico">${dockIcon(active)}</span><span class="ct-bead-light"></span>`; }
    const othersBusy = DOCK.some(([id]) => id !== active && beads.get(id).b.classList.contains('is-working'));
    pick.classList.toggle('is-working', othersBusy || beads.get(active)?.b.classList.contains('is-working'));
    pick.setAttribute('aria-label', `${curLabel} · switch assistant`); pick.title = pick.getAttribute('aria-label');
    seatPick();
    if (status.textContent !== line) status.textContent = line; status.classList.toggle('is-on', !!line);
    // Adaptive pager.
    const info = cur === 'terminal' ? null : router.current?.ui.pagerInfo?.();
    const show = info && info.n > 1, behind = show && info.at < info.n - 1, often = pagerUse.get() >= 2;
    pg.hidden = !show; pg.classList.toggle('is-full', !!(behind || often)); pg.classList.toggle('is-behind', !!behind);
    if (show) { pgLabel.textContent = behind ? `${info.at + 1}/${info.n}` : String(info.n); pgLabel.title = behind ? 'Back to the latest exchange' : `${info.n} exchanges · tap to go back`; pgPrev.disabled = info.at <= 0; pgNext.disabled = !behind; }
    const runningTasks = serverTasks.filter((t) => t.status === 'running').length;
    badge.hidden = !runningTasks; badge.textContent = String(runningTasks);
  }
  async function loadTasks() {
    if (!visible || tasksLoading) return;
    const epoch = generation; tasksLoading = true;
    try {
      const response = await fetch('/local/agents/tasks', { cache: 'no-store' });
      if (!response.ok) throw new Error('Task status unavailable.');
      const { tasks: rows = [] } = await response.json();
      if (epoch !== generation || !visible) return;
      serverTasks = rows; paint();
    } catch {} finally { tasksLoading = false; }
  }
  setInterval(() => { if (visible) loadTasks(); }, 5000);
  setInterval(() => { if (visible) paint(); }, 1000);
  // Notification tapped while the app is open: jump to that chat and reload its history.
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type !== 'open-url') return;
    const u = new URL(e.data.url), chat = u.searchParams.get('chat'), session = u.searchParams.get('session');
    if (!['claude', 'codex', 'together', 'local'].includes(chat)) return;
    if (/^[0-9a-f-]{36}$/i.test(session ?? '')) pref(chat === 'claude' ? 'session' : 'session.' + chat, session);
    location.href = u.href;
  });
  const initialProvider = ['codex', 'together', 'local', 'people'].includes(dockTab) ? dockTab : 'claude';
  router.select(initialProvider, { tab: dockTab });
  paint();
  return {
    setView(view) {
      const next = view === 'claude' || view === 'codex';
      if (next && !router.current) router.select(view === 'codex' ? 'codex' : 'claude');
      if (view === 'codex' && router.current?.provider !== 'codex') go('codex');
      visible = next; router.setVisible(next); if (next) { loadTasks(); paint(); }
    },
    lock() { generation++; visible = false; router.lock(); surfaces.replaceChildren(); serverTasks = []; },
  };
}

export function mountChatSurface({ toast, root, provider, sessionId: initialSession, onProvider, onSession, onNew, onIdentity, onHandoff, isAnyWorking, hasAnyPendingInput = () => false, sharedTasks = () => [] }) {
  let active = false, checked = false, available = false, tab = provider, generation = 0;
  const chat = provider;
  const storageKey = provider + '.' + (initialSession || 'new-' + Math.random().toString(36).slice(2));
  const chatPref = (key, value) => pref(storageKey + '.' + key, value);
  // "together" = you + Codex + Claude in one planning conversation (discussion only, no tools).
  const who = () => ({ codex: "Codex", together: "Codex & Claude", local: "Local AI" })[chat] ?? "Claude";
  const api = () => ({ codex: "/local/codexchat", together: "/local/together", local: "/local/ollama" })[chat] ?? "/local/claude";

  // ---------- layout ----------
  // Top: one button (conversation title ▾) that opens a panel holding everything else.
  const head = el("header", "ct-head");
  const h1 = el("h1", "ct-visually-hidden", `${who()} chat`);
  const topBtn = el("button", "ct-top"); topBtn.type = "button"; topBtn.setAttribute("aria-expanded", "false"); topBtn.setAttribute("aria-haspopup", "true");
  const topTitle = el("span", "ct-top-title", "New conversation");
  const modeTag = el("span", "ct-mode-tag"); modeTag.append(el("span", "", "Full"), el("span", "ct-mode-tag-more", " access")); modeTag.hidden = true;
  topBtn.append(modeTag, topTitle, el("span", "ct-top-caret", "▾"));
  head.append(h1, topBtn);
  const panel = el("div", "ct-panel"); panel.hidden = true;
  const backdrop = el("div", "ct-backdrop"); backdrop.hidden = true;
  const notice = el("div", "ct-notice"); notice.hidden = true;
  const claudePane = el("section", "ct-pane ct-claude");
  const termPane = el("section", "ct-pane ct-terminal");
  root.replaceChildren(head, backdrop, panel, notice, claudePane, termPane);

  const tabs = el("div", "ct-tabs"); tabs.setAttribute("role", "tablist");
  const tabBtn = (id, label) => { const b = el("button", "ct-tab", label); b.type = "button"; b.setAttribute("role", "tab"); b.onclick = () => { setTab(id); openPanel(false); }; b.dataset.tab = id; return b; };
  tabs.append(tabBtn("claude", "Claude"), tabBtn("codex", "Codex"), tabBtn("together", "Together"), tabBtn("local", "Local"), tabBtn("terminal", "Terminal"));
  const newChat = el("button", "ct-new"); newChat.type = "button";
  newChat.innerHTML = `<span class="ct-new-ico ct-v-${chat}">${dockIcon(chat)}</span><span>New ${({ codex: "Codex", together: "Together", local: "Local AI" })[chat] ?? "Claude"} chat</span><span class="ct-new-plus">＋</span>`;
  const convoList = el("div", "ct-convos"); convoList.setAttribute("role", "list");
  const panelTop = el("div", "ct-panel-top"); panelTop.append(tabs, newChat);

  function openPanel(open = !isOpen(panel)) {
    reveal(panel, open); reveal(backdrop, open); topBtn.setAttribute("aria-expanded", String(open));
    if (open) { loadSessions(); paintActivity(); paintResources(); if (matchMedia("(pointer:fine)").matches) (convoList.querySelector("[aria-current=true]") ?? newChat).focus({ preventScroll: true }); }
  }
  topBtn.onclick = (e) => { e.stopPropagation(); openPanel(); };
  document.addEventListener("click", (e) => { if (isOpen(panel) && !panel.contains(e.target) && !topBtn.contains(e.target)) openPanel(false); });
  document.addEventListener("keydown", (e) => { if (active && e.key === "Escape" && isOpen(panel)) { openPanel(false); topBtn.focus(); } });

  function setTab(id) {
    if (id !== 'terminal' && id !== chat) { onProvider(id); return; }
    tab = id; pref("tab", id);
    for (const b of tabs.children) { const on = b.dataset.tab === id; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); }
    claudePane.hidden = id === "terminal"; termPane.hidden = id !== "terminal";
    (id !== "terminal" ? claudePane : termPane).classList.remove("ct-fade"); void claudePane.offsetWidth;
    (id !== "terminal" ? claudePane : termPane).classList.add("ct-fade");
    paintTitle(); paintPager?.();
    if (id === "terminal" && available) openTerminal();
    if (id !== "terminal") setTimeout(() => { if (!active) return; if (matchMedia("(pointer:fine)").matches) input.focus({ preventScroll: true }); scroll(); }, 0);
  }

  // ---------- Claude chat ----------
  let planPath = null, sessionId = initialSession || null, running = null, controller = null, poll = null, following = false, followRunId = null, historyFlight = null, historyController = null, lastSig = "", knownSessions = [], convoSig = "";
  let recoveryPreview = null;
  root.dataset.chat = chat;
  function paintTitle() {
    if (tab === "terminal") { topTitle.textContent = "Terminal"; return; }
    topTitle.textContent = knownSessions.find((s) => s.id === sessionId)?.title ?? "New conversation";
  }

  const log = el("div", "ct-log"); log.setAttribute("aria-live", "polite");
  const form = el("form", "ct-compose");
  const input = el("textarea", "ct-input"); input.rows = 1; input.placeholder = `Message ${who()}…`; input.setAttribute("aria-label", `Message ${who()}`);
  const send = el("button", "ct-send"); send.type = "submit"; send.setAttribute("aria-label", "Send"); send.innerHTML = SEND_ICON;
  send.addEventListener("pointerdown", () => holdFocus()); send.addEventListener("mousedown", (e) => e.preventDefault());
  const iconBtn = (cls, label, glyph) => { const b = el("button", `ct-icon ${cls}`, glyph); b.type = "button"; b.setAttribute("aria-label", label); b.title = label; return b; };
  // ≡ opens the app's own navigation (other pages and tools); + attaches photos and files.
  const navBtn = iconBtn("ct-nav", "Menu: pages and tools", "≡");
  const addBtn = iconBtn("ct-add", "Attach photos or files", "+");
  addBtn.hidden = chat === "local";
  navBtn.onclick = (e) => { e.stopPropagation(); document.querySelector("#menu-toggle")?.click(); };
  const addMenu = el("div", "ct-add-menu"); addMenu.hidden = true;
  const picker = (accept, capture) => { const f = el("input"); f.type = "file"; f.multiple = !capture; f.hidden = true; if (accept) f.accept = accept; if (capture) f.capture = "environment"; f.onchange = () => { addFiles([...f.files]); f.value = ""; }; return f; };
  const photoPick = picker("image/*"), cameraPick = picker("image/*", true), filePick = picker("");
  const addItem = (label, f) => { const b = el("button", "ct-add-item", label); b.type = "button"; b.onclick = () => { reveal(addMenu, false); addBtn.classList.remove("ct-on"); f.click(); }; return b; };
  addMenu.append(addItem("Photos", photoPick), addItem("Take photo", cameraPick), addItem("File", filePick), photoPick, cameraPick, filePick);
  addBtn.onclick = (e) => { e.stopPropagation(); const open = !isOpen(addMenu); reveal(addMenu, open); addBtn.classList.toggle("ct-on", open); };
  document.addEventListener("click", (e) => { if (isOpen(addMenu) && !addMenu.contains(e.target)) { reveal(addMenu, false); addBtn.classList.remove("ct-on"); } });
  const tray = el("div", "ct-tray"); tray.hidden = true;
  // While typing, ≡ and + fold into a small › so the text gets the room; tap › to bring them back.
  const moreBtn = iconBtn("ct-more", chat === "local" ? "Show menu" : "Show menu and attach", "›");
  moreBtn.onclick = (e) => { e.stopPropagation(); form.classList.add("ct-tools-open"); };
  const tools = el("div", "ct-tools-btns"); tools.append(navBtn, addBtn);
  // Placeholder overlay: rotates example prompts with a gentle slide.
  const field = el("div", "ct-field-wrap"), ph = el("span", "ct-ph"); ph.setAttribute("aria-hidden", "true");
  input.placeholder = ""; field.append(input, ph);
  const row = el("div", "ct-compose-row"); row.append(tools, moreBtn, field, send);
  // Quick replies: Claude's suggested next messages, in a strip above the box while you're about to type.
  const quick = el("div", "ct-quick"); quick.hidden = true; quick.setAttribute("aria-label", "Quick replies");
  form.append(addMenu, tray, row);

  // Attachments waiting to be sent.
  let attachments = [];
  function addFiles(files) {
    if (chat === "local") { toast?.("Local AI supports text messages. Paste the text you want to discuss."); return; }
    let added = 0;
    for (const file of files) {
      if (file.size > 25 * 1024 * 1024) { toast?.(`${file.name} is over 25 MB.`); continue; }
      attachments.push({ file, url: file.type.startsWith("image/") ? URL.createObjectURL(file) : null }); added++;
    }
    if (added) uxEvent("a", "attach", added);
    paintTray(); input.focus({ preventScroll: true });
  }
  function paintTray() {
    tray.replaceChildren();
    attachments.forEach((a, i) => {
      const chip = el("div", "ct-attach");
      if (a.url) { const img = el("img"); img.src = a.url; img.alt = ""; chip.append(img); } else chip.append(el("span", "ct-attach-name", a.file.name));
      const x = el("button", "ct-attach-x", "×"); x.type = "button"; x.setAttribute("aria-label", `Remove ${a.file.name}`);
      x.onclick = () => { if (a.url) URL.revokeObjectURL(a.url); attachments.splice(i, 1); uxEvent("a", "unattach", 1); paintTray(); };
      chip.append(x); tray.append(chip);
    });
    tray.hidden = !attachments.length;
    paintCompose?.();
  }
  input.addEventListener("paste", (e) => { const files = [...(e.clipboardData?.files ?? [])]; if (files.length) { e.preventDefault(); addFiles(files); } });
  async function uploadAll() {
    const paths = [];
    for (const a of attachments) {
      const r = await fetch(`/local/upload?name=${encodeURIComponent(a.file.name || "image.png")}`, { method: "POST", body: a.file });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error ?? `Couldn't upload ${a.file.name}.`);
      paths.push(out.path);
    }
    return paths;
  }

  // Panel: Claude/Terminal, New chat, conversations, and permissions/folder settings.
  const settings = el("div", "ct-settings");
  const modeSelect = el("select", "ct-select"); modeSelect.setAttribute("aria-label", "Permission mode");
  for (const [v, label, help] of MODES) { const o = el("option", "", label); o.value = v; o.title = help; modeSelect.append(o); }
  modeSelect.value = chatPref("mode") || pref(chat + ".mode") || pref("mode") || "auto";
  const cwdInput = el("input", "ct-cwd"); cwdInput.placeholder = "~ (home folder)"; cwdInput.value = chatPref("cwd") || pref(chat + ".cwd") || ""; cwdInput.setAttribute("aria-label", "Working folder"); cwdInput.spellcheck = false; cwdInput.autocapitalize = "off";
  const modeLabel = el("label", "ct-field"); modeLabel.append(el("span", "", "Permissions"), modeSelect);
  const cwdLabel = el("label", "ct-field ct-field-grow"); cwdLabel.append(el("span", "", "Folder"), cwdInput);
  const modeHelp = el("p", "ct-mode-help");
  // Fingertip tour: the cursor that presents hidden detail while you wait. Off unless you turn it on.
  const handToggle = el("label", "ct-field ct-switch-row"), handBox = el("input", "ct-switch");
  handBox.type = "checkbox"; handBox.role = "switch"; handBox.checked = pref("hand") === "on"; handBox.setAttribute("aria-label", "Fingertip tour");
  handToggle.append(el("span", "", "Fingertip tour"), handBox);
  handBox.onchange = () => { pref("hand", handBox.checked ? "on" : "off"); if (handBox.checked) { const t = turns[view]; if (t) { t.agenda = null; t.agendaAt = 0; present(t); } } else presenter++; paintSettings(); };
  settings.append(modeLabel, cwdLabel, handToggle, modeHelp);
  import("./notifications.mjs").then((m) => { const n = m.notificationControl({ toast: (t) => { const d = el("div", "ct-mini-toast", t); document.body.append(d); setTimeout(() => d.remove(), 2600); } }); n.classList.add("ct-notify"); settings.append(n); }).catch(() => {});
  if (chat === "together" || chat === "local") { modeLabel.hidden = cwdLabel.hidden = modeHelp.hidden = true; } // planning only: no folder, no permissions
  const convoSearch = el("input", "ct-convo-search"); convoSearch.type = "search"; convoSearch.placeholder = "Search conversations"; convoSearch.setAttribute("aria-label", "Search conversations"); convoSearch.autocapitalize = "off";
  convoSearch.oninput = () => filterConvos();
  function filterConvos() {
    const q = convoSearch.value.trim().toLowerCase(); let shown = 0;
    for (const n of convoList.querySelectorAll(".ct-convo-row")) { const hit = !q || n.dataset.title.toLowerCase().includes(q); n.hidden = !hit; if (hit) shown++; }
    const others = convoList.querySelector(".ct-convo-others");
    if (others) { const any = [...others.querySelectorAll(".ct-convo-row")].some((r) => !r.hidden); others.hidden = !any && !!q; if (q && any) others.open = true; }
    for (const g of convoList.querySelectorAll(".ct-convo-group")) { let sib = g.nextElementSibling, any = false; while (sib && !sib.classList.contains("ct-convo-group")) { if (!sib.hidden) any = true; sib = sib.nextElementSibling; } g.hidden = !any && !!q; }
    convoList.querySelector(".ct-convo-none")?.remove();
    if (q && !shown) convoList.append(el("p", "ct-convo-group ct-convo-none", "No matches."));
  }
  const settingsBox = el("details", "ct-settings-box"), settingsSum = el("summary");
  const settingsPeek = el("span", "ct-settings-peek");
  settingsSum.append(el("span", "ct-settings-name", "Settings"), settingsPeek);
  settingsBox.append(settingsSum, settings);
  // Activity: shared tasks from both assistants (other devices too), folded until you want it.
  const activity = el("details", "ct-activity"), activitySum = el("summary"), activityRows = el("div", "ct-activity-rows");
  activity.append(activitySum, activityRows);
  function paintActivity() {
    const rows = sharedTasks() ?? [], running = rows.filter((x) => x.status === "running");
    activity.hidden = !rows.length;
    activitySum.replaceChildren(el("span", "ct-activity-name", "Activity"), el("span", "ct-activity-peek", running.length ? `${running.length} working now` : `${rows.length} recent`));
    activityRows.replaceChildren(...rows.slice(0, 12).map((x) => {
      const row = el("div", `ct-act is-${x.status}`), ico = el("span", `ct-act-ico ct-v-${x.provider}`); ico.innerHTML = dockIcon(x.provider === "codex" ? "codex" : "claude");
      const main = el("span", "ct-act-main"); main.append(el("strong", "", x.title || "Task"), el("small", "", [(x.cwd || "").replace(/^\/home\/[^/]+/, "~"), x.summary].filter(Boolean).join(" · ")));
      row.append(ico, main, el("span", "ct-act-state", x.status === "running" ? "working" : x.status)); return row;
    }));
  }
  // Resources: live allowance windows for both plans + the laptop, folded; summary shows the tightest window.
  const resBox = el("details", "ct-activity ct-res"), resSum = el("summary"), resBody = el("div", "ct-res-body");
  resBox.append(resSum, resBody); resSum.append(el("span", "ct-activity-name", "Resources"), el("span", "ct-activity-peek", "…"));
  const until = (iso) => { if (!iso) return ""; const m = Math.round((Date.parse(iso) - Date.now()) / 60000); return m <= 0 ? "resetting" : m < 90 ? `resets in ${m}m` : m < 2880 ? `resets in ${Math.round(m / 60)}h` : `resets in ${Math.round(m / 1440)}d`; };
  async function paintResources() {
    let s; try { const r = await fetch("/local/resources", { cache: "no-store" }); if (!r.ok) throw 0; s = await r.json(); } catch { resSum.lastChild.textContent = "unavailable"; return; }
    const rows = [], tight = [];
    for (const [id, name] of [["claude", "Claude"], ["codex", "Codex"]]) {
      const q = s.quota[id], row = el("div", `ct-res-row ct-v-${id}`), head = el("div", "ct-res-head"), ico = el("span", "ct-act-ico"); ico.innerHTML = dockIcon(id);
      head.append(ico, el("strong", "", name), el("small", "", q?.primary ? `${q.plan ? q.plan + " · " : ""}${q.freshness === "stale" ? "last seen " + new Date(q.observedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "live"}` : "no reading yet"));
      row.append(head);
      for (const [w, label] of [[q?.primary, "5 hours"], [q?.secondary, "Week"]]) {
        if (!w) continue; const used = Math.max(0, Math.min(100, w.usedPercent ?? 0)); tight.push(used);
        const bar = el("div", "ct-res-bar"), fill = el("i"); fill.style.width = used + "%"; fill.dataset.level = used >= 80 ? "high" : used >= 60 ? "mid" : "low"; bar.append(fill);
        const line = el("div", "ct-res-line"); line.append(el("span", "", label), bar, el("span", "ct-res-pct", `${Math.round(used)}%`), el("small", "", until(w.resetsAt)));
        row.append(line);
      }
      rows.push(row);
    }
    const sys = s.system, lap = el("div", "ct-res-row"), lh = el("div", "ct-res-head");
    lh.append(el("strong", "", "Laptop"), el("small", "", `CPU ${Math.round(sys.cpu.loadPerCore * 100)}% · memory ${100 - sys.memory.freePercent}% · ${sys.disk ? sys.disk.freeGb + " GB free" : ""} · local AI ${sys.localLlm.status}`)); lap.append(lh); rows.push(lap);
    const dev = s.decisions?.development, note = el("p", "ct-res-note", dev?.choice ? `Background work can run on ${dev.choice === "codex" ? "Codex" : "Claude"} now.` : `Background work is waiting: ${dev?.options?.[0]?.reasons?.[0] ?? "no allowance reading"}.`);
    rows.push(note);
    // Saver: what's being done automatically to stretch the limits, with an on/off switch.
    const sv = s.saver;
    if (sv) {
      const box = el("div", "ct-res-row ct-saver"), head = el("div", "ct-res-head");
      const label = { balanced: "Balanced", saving: "Saving", strict: "Strict", off: "Off" }[sv.mode] ?? sv.mode;
      const tip = sv.mode === "off" ? "Claude's defaults for everything." : sv.mode === "strict" ? "Limits are tight: every chat uses Sonnet." : sv.mode === "saving" ? "New chats use Sonnet until limits ease." : "Light messages use Sonnet; building and fixing keep the strongest model.";
      const sw = el("button", "ct-saver-toggle", sv.saver === "off" ? "Turn on" : "Turn off"); sw.type = "button";
      sw.onclick = async (e) => { e.stopPropagation(); sw.disabled = true; await post("/local/resources/policy", { saver: sv.saver === "off" ? "auto" : "off" }).catch(() => {}); sw.disabled = false; paintResources(); };
      head.append(el("strong", "", "Saver"), el("span", `ct-saver-mode is-${sv.mode}`, label), sw);
      box.append(head, el("p", "ct-res-note", `${tip} Chats summarize themselves at ${Math.round(sv.contextCap / 1000)}k tokens of context instead of re-reading everything. Together and planning/review stages use Sonnet.`));
      const by = s.today?.bySurface ?? {}, parts = Object.entries(by).map(([k, v]) => `${({ "claude-chat": "Claude chat", "codex-chat": "Codex chat", together: "Together", development: "Development" })[k] ?? k} ${v.runs}`);
      if (parts.length) box.append(el("p", "ct-res-note", `Runs today: ${parts.join(" · ")}`));
      rows.push(box);
    }
    rows.push(...costSections(s, await fetch("/local/resources/usage", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).catch(() => null)));
    resBody.replaceChildren(...rows);
    const max = tight.length ? Math.max(...tight) : null;
    resSum.lastChild.textContent = max == null ? "no readings" : `tightest ${Math.round(max)}%`;
    resBox.classList.toggle("is-tight", max != null && max >= 80);
  }
  // Costs: where allowance went (per conversation, work item and message), the wait queue, and the rules.
  const SURF = { "claude-chat": "claude", "codex-chat": "codex", together: "together", development: "terminal" };
  const money = (c) => c == null ? "" : c >= 100 ? `≈$${(c / 100).toFixed(2)}` : `≈${Math.round(c)}¢`;
  const tok = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.max(0, Math.round(n / 1000))}k`;
  const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
  function costRow(icon, title, meta, value, share) {
    const r = el("div", "ct-cost-row"), i = el("span", "ct-act-ico"); i.innerHTML = dockIcon(icon);
    const body = el("div", "ct-cost-main"); body.append(el("span", "ct-cost-title", title || "Untitled"), el("small", "", meta));
    const bar = el("i", "ct-cost-share"); bar.style.width = Math.max(2, Math.round((share ?? 0) * 100)) + "%";
    r.append(i, body, el("span", "ct-res-pct", value), bar); return r;
  }
  function fold(name, peek, build, open = false) {
    const d = el("details", "ct-cost-fold"), sm = el("summary"); d.open = open;
    sm.append(el("strong", "", name), el("small", "", peek)); d.append(sm);
    let built = false; const fill = () => { if (!built) { built = true; d.append(...build()); } };
    if (open) fill(); d.addEventListener("toggle", () => d.open && fill());
    return d;
  }
  // Workloads: what's running now (ticking), today's spend split by surface, by hour, and per workload with
  // its message-by-message cost. Refreshes in place every few seconds while Resources is open.
  const SURF_NAME = { "claude-chat": "Claude chat", "codex-chat": "Codex chat", together: "Together", development: "Development", "resource-ask": "Cost questions" };
  const SURF_CLASS = { "claude-chat": "claude", "codex-chat": "codex", together: "together", development: "dev" };
  const secs = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`; };
  const workloads = (() => {
    const root = el("div", "ct-wl"), stats = el("div", "ct-wl-stats"), mix = el("div", "ct-wl-mix"), legend = el("div", "ct-wl-legend");
    const liveBox = el("div", "ct-wl-live"), hours = el("div", "ct-wl-hours"), list = el("div", "ct-wl-list"), foot = el("p", "ct-res-note");
    const hoursWrap = el("div", "ct-wl-hourswrap"); hoursWrap.append(el("small", "", "Last 24 hours"), hours);
    // Ask a small model about the numbers (the digest is sent, not your chats). A workload row can focus the question.
    const askBox = el("details", "ct-wl-ask"), askSum = el("summary", "", "Ask about these costs"), askForm = el("form", "ct-wl-askform");
    const askIn = el("input"), askGo = el("button", "", "Ask"), askFocus = el("span", "ct-wl-focus"), askOut = el("div", "ct-wl-answer"), askChips = el("div", "ct-wl-chips");
    askIn.placeholder = "Why was today expensive?"; askIn.setAttribute("aria-label", "Ask about costs"); askIn.maxLength = 300; askGo.type = "submit"; askFocus.hidden = true; askOut.hidden = true; askOut.setAttribute("aria-live", "polite");
    let focus = null;
    const setFocus = (f) => { focus = f; askFocus.hidden = !f; askFocus.replaceChildren(); if (f) { askFocus.append(document.createTextNode(f.label), Object.assign(el("button", "", "×"), { type: "button", ariaLabel: "Clear focus", onclick: () => setFocus(null) })); } };
    async function sendAsk(q) {
      if (!q.trim()) return; askGo.disabled = true; askOut.hidden = false; askOut.classList.add("is-busy"); askOut.textContent = "Asking…";
      try {
        const r = await fetch("/local/resources/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: q, session: focus?.id ?? null, days: 1 }) });
        const j = await r.json(); askOut.textContent = r.ok ? j.answer : (j.error || "Couldn't answer.");
      } catch { askOut.textContent = "Couldn't reach the desktop."; }
      askOut.classList.remove("is-busy"); askGo.disabled = false;
    }
    askForm.onsubmit = (e) => { e.preventDefault(); sendAsk(askIn.value); };
    for (const q of ["Why was today expensive?", "Which chat should I restart?", "Where can I save the most?"]) askChips.append(Object.assign(el("button", "", q), { type: "button", onclick: () => { askIn.value = q; sendAsk(q); } }));
    askForm.append(askIn, askGo); askBox.append(askSum, askFocus, askChips, askForm, askOut);
    root.append(stats, mix, legend, liveBox, hoursWrap, list, askBox, foot);
    const open = new Set(); let last = null, liveAt = 0;
    const stat = (v, l) => { const d = el("div", "ct-wl-stat"); d.append(el("strong", "", v), el("small", "", l)); return d; };
    function spark(vals) {
      const w = 120, h = 28, m = Math.max(...vals, 0.01), step = vals.length > 1 ? w / (vals.length - 1) : w;
      const pts = vals.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / m) * (h - 4)).toFixed(1)}`).join(" ");
      return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
    }
    function paintLive() {
      if (!last) return;
      const items = last.live ?? [], drift = Date.now() - liveAt;
      liveBox.hidden = !items.length;
      liveBox.replaceChildren(...items.map((x) => {
        const r = el("div", `ct-wl-liverow ct-wl-${SURF_CLASS[x.surface] ?? "dev"}`), dot = el("i", "ct-wl-pulse");
        const main = el("div", "ct-cost-main");
        main.append(el("span", "ct-cost-title", x.label || SURF_NAME[x.surface] || "Working"),
          el("small", "", [SURF_NAME[x.surface], x.model, x.calls ? `${x.calls} call${x.calls > 1 ? "s" : ""}` : "", x.steps ? `${x.steps} step${x.steps > 1 ? "s" : ""}` : "", x.read ? `${tok(x.read)} read` : ""].filter(Boolean).join(" · ")));
        r.append(dot, main, el("span", "ct-res-pct", secs(x.elapsedMs + drift))); return r;
      }));
    }
    function row(w, max, isWork) {
      const key = (isWork ? "w:" : "c:") + w.key, cls = isWork ? "dev" : SURF_CLASS[w.surface] ?? "dev";
      const d = el("div", `ct-wl-row ct-wl-${cls}`); d.tabIndex = 0; d.setAttribute("role", "button"); d.setAttribute("aria-expanded", open.has(key));
      const ico = el("span", "ct-act-ico"); ico.innerHTML = dockIcon(isWork ? "terminal" : SURF[w.surface] ?? "terminal");
      const main = el("div", "ct-cost-main");
      main.append(el("span", "ct-cost-title", w.label || (isWork ? "Development" : "Untitled")),
        el("small", "", isWork ? `${w.stages ?? w.runs} stages · ${tok(w.context)} read` : `${w.runs} msg · ${tok(w.context)} read · ${ago(w.lastAt)} ago`));
      const bar = el("i", "ct-wl-share"); bar.style.width = Math.max(2, Math.round(w.cents / max * 100)) + "%";
      d.append(ico, main, el("span", "ct-res-pct", money(w.cents)), bar);
      if (open.has(key)) {
        const more = el("div", "ct-wl-more");
        const avg = w.runs ? w.cents / w.runs : 0;
        const facts = el("div", "ct-wl-facts");
        facts.append(stat(money(avg), "per message"), stat(money(w.peak ?? avg), "biggest"), stat(tok(w.runs ? w.context / w.runs : 0), "read / msg"));
        more.append(facts);
        if (w.spark?.length > 1) { const s = el("div", "ct-wl-spark"); s.innerHTML = spark(w.spark); more.append(s); }
        const tip = !isWork && w.context / Math.max(1, w.runs) > 400e3 ? "Each message re-reads a lot of context. A new chat (or a lower context cap in Rules) makes messages cheaper." : w.model ? `Model: ${w.model.replace(/^claude-/, "")}` : "";
        if (tip) more.append(el("p", "ct-res-note", tip));
        const why = Object.assign(el("button", "ct-wl-why", "Ask why"), { type: "button", onclick: (e) => { e.stopPropagation(); setFocus({ id: w.key, label: w.label || "this workload" }); askBox.open = true; askIn.value = "Why did this cost what it did, and how do I cut it?"; askIn.focus(); } });
        more.append(why);
        d.append(more);
      }
      const toggle = (e) => { e.stopPropagation(); open.has(key) ? open.delete(key) : open.add(key); paint(); };
      d.onclick = toggle; d.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(e); } };
      return d;
    }
    function paint() {
      const u = last; if (!u?.totals) return;
      stats.replaceChildren(stat(money(u.totals.cents) || "≈0¢", "today"), stat(String(u.totals.runs), "messages"), stat(String(u.live?.length ?? 0), "running now"));
      const total = Math.max(0.01, u.bySurface.reduce((a, x) => a + x.cents, 0));
      mix.replaceChildren(...u.bySurface.map((x) => { const seg = el("i", `ct-wl-${SURF_CLASS[x.key] ?? "dev"}`); seg.style.flexGrow = String(Math.max(0.6, x.cents / total * 100)); seg.title = `${SURF_NAME[x.key] ?? x.key} ${money(x.cents)}`; return seg; }));
      legend.replaceChildren(...u.bySurface.map((x) => { const s = el("span", `ct-wl-${SURF_CLASS[x.key] ?? "dev"}`); s.append(el("i"), document.createTextNode(`${SURF_NAME[x.key] ?? x.key} ${money(x.cents)} · ${Math.round(x.cents / total * 100)}%`)); return s; }));
      const hm = Math.max(0.01, ...u.byHour.map((h) => h.cents));
      hours.replaceChildren(...u.byHour.map((h) => { const b = el("i"); b.style.height = Math.max(4, Math.round(h.cents / hm * 100)) + "%"; b.title = `${new Date(h.at).toLocaleTimeString([], { hour: "numeric" })} ${money(h.cents)}`; if (!h.cents) b.className = "is-zero"; return b; }));
      const max = Math.max(0.01, ...u.conversations.map((c) => c.cents), ...u.work.map((w) => w.cents));
      const rows = [...u.conversations.map((c) => [c, false]), ...u.work.map((w) => [w, true])].sort((a, b) => b[0].cents - a[0].cents);
      list.replaceChildren(...(rows.length ? rows.map(([w, isWork]) => row(w, max, isWork)) : [el("p", "ct-res-note", "Nothing recorded today yet.")]));
      foot.textContent = u.note;
      paintLive();
    }
    return { el: root, update(u) { if (!u?.totals) return; last = u; liveAt = Date.now(); paint(); }, tick: paintLive };
  })();
  setInterval(() => workloads.tick(), 1000);
  setInterval(async () => {
    if (!resBox.open || !resBox.isConnected || document.hidden || !resBox.offsetParent) return;
    const u = await fetch("/local/resources/usage", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).catch(() => null);
    if (u) workloads.update(u);
  }, 4000);
  function costSections(s, u) {
    const out = [];
    if (u?.totals) {
      const max = Math.max(1, ...u.conversations.map((c) => c.cents), ...u.work.map((w) => w.cents));
      workloads.update(u); out.push(workloads.el);
      if (false) out.push(fold("Where it went", `today ${money(u.totals.cents)} · ${u.totals.runs} messages`, () => {
        const list = [];
        for (const c of u.conversations) list.push(costRow(SURF[c.surface] ?? "terminal", c.label, `${c.runs} msg · ${tok(c.context)} read · ${ago(c.lastAt)} ago`, money(c.cents), c.cents / max));
        for (const w of u.work) list.push(costRow("terminal", w.label ?? "Development", `${w.stages ?? w.runs} stages · ${tok(w.context)} read`, money(w.cents), w.cents / max));
        if (!list.length) list.push(el("p", "ct-res-note", "Nothing recorded today yet."));
        const surf = u.bySurface.map((x) => `${({ "claude-chat": "Claude", "codex-chat": "Codex", together: "Together", development: "Development" })[x.key] ?? x.key} ${money(x.cents)}`).join(" · ");
        list.push(el("p", "ct-res-note", surf + ". " + u.note));
        return list;
      }, true));
      out.push(fold("Messages", u.recent[0] ? `last ${money(u.recent[0].cents)}` : "", () => u.recent.slice(0, 12).map((r) =>
        costRow(SURF[r.surface] ?? "terminal", r.label ?? (r.stage ? `${r.stage} stage` : r.surface), [r.plan || r.model?.replace(/^claude-|-\d.*$/g, "") || (r.provider === "codex" ? "Codex" : ""), `${tok(r.context)} read`, `${ago(r.at)} ago`, r.outcome === "failed" ? "failed" : ""].filter(Boolean).join(" · "), money(r.cents), 0))));
    }
    const q = s.queue ?? [];
    out.push(fold("Queue", q.length ? `${q.length} waiting` : "empty", () => q.length ? q.map((x) => costRow(x.agent, x.title, [x.reason, x.readyAt ? `resource estimate ${new Date(x.readyAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}; other checks still apply` : 'waiting for updated resource evidence'].filter(Boolean).join(' · '), x.kind, 0))
      : [el("p", "ct-res-note", "Approved development runs that hit a limit wait here and resume on their own when there's room.")]));
    out.push(fold("Rules", `you ${s.policy.interactiveReservePercent}% · Together ${s.policy.togetherReservePercent ?? 10}% kept`, () => rulesForm(s.policy)));
    return out;
  }
  function rulesForm(p) {
    const box = el("div", "ct-rules");
    const save = async (patch) => { await post("/local/resources/policy", patch).catch(() => {}); paintResources(); };
    const pick = (label, value, opts, onPick) => {
      const row = el("label", "ct-rule"), sel = el("select");
      for (const [v, t] of opts) { const o = el("option", "", t); o.value = String(v); o.selected = String(v) === String(value); sel.append(o); }
      sel.onchange = () => onPick(sel.value); row.append(el("span", "", label), sel); return row;
    };
    const pct = (vals) => vals.map((v) => [v, `${v}%`]);
    const hours = (h) => h.from === h.to ? "any" : `${h.from}-${h.to}`;
    box.append(
      pick("Kept for you", p.interactiveReservePercent, pct([10, 15, 20, 30, 40]), (v) => save({ interactiveReservePercent: +v })),
      pick("Kept for Together", p.togetherReservePercent ?? 10, pct([0, 5, 10, 15, 20, 30]), (v) => save({ togetherReservePercent: +v })),
      pick("Background weekly max", p.developmentWeeklyMaxPercent, pct([40, 60, 70, 80, 90]), (v) => save({ developmentWeeklyMaxPercent: +v })),
      pick("Spread over the week", p.pacing === false ? "off" : "on", [["on", "Even pace"], ["off", "As available"]], (v) => save({ pacing: v === "on" })),
      pick("Background runs", hours(p.backgroundHours ?? { from: 0, to: 0 }), [["any", "Any time"], ["23-7", "Nights 23–7"], ["8-23", "Days 8–23"], ["9-17", "Work hours 9–17"]], (v) => { const [f, t] = v === "any" ? [0, 0] : v.split("-").map(Number); save({ backgroundHours: { from: f, to: t } }); }),
      pick("Claude chat model", p.chatModel ?? "auto", [["auto", "Auto (saver)"], ["default", "Strongest"], ["sonnet", "Sonnet"], ["haiku", "Haiku"]], (v) => save({ chatModel: v })),
      pick("Codex effort", p.codexEffort ?? "auto", [["auto", "Auto (saver)"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"], ["null", "Your config"]], (v) => save({ codexEffort: v === "null" ? null : v })),
      pick("Together · Claude", p.togetherClaudeModel ?? "null", [["sonnet", "Sonnet"], ["haiku", "Haiku"], ["null", "Strongest"]], (v) => save({ togetherClaudeModel: v === "null" ? null : v })),
      pick("Together · Codex", p.togetherCodexEffort ?? "null", [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["null", "Your config"]], (v) => save({ togetherCodexEffort: v === "null" ? null : v })),
      pick("Chat context cap", p.chatContextTokens, [[100000, "100k"], [120000, "120k"], [160000, "160k"], [250000, "250k"], [500000, "500k"]], (v) => save({ chatContextTokens: +v })),
    );
    box.querySelectorAll("select").forEach((x) => x.addEventListener("click", (e) => e.stopPropagation()));
    return [box];
  }
  const panelHead = el("div", "ct-panel-head"); panelHead.append(newChat, convoSearch);
  // Server update: shown only while a completed build is waiting. Restart is always the owner's tap.
  const upBox = el("div", "ct-upd"); upBox.hidden = true;
  let upBusy = false, upMsg = "", upErr = "", bootSeen = null;
  async function paintUpdate() {
    let s; try { const r = await fetch("/local/update-status", { cache: "no-store" }); if (!r.ok) throw 0; s = await r.json(); } catch { if (!upBusy) upBox.hidden = true; return; }
    if (bootSeen == null) bootSeen = s.bootBuildId;
    else if (s.bootBuildId && s.bootBuildId !== bootSeen && !upBusy && !input.value.trim() && !form.classList.contains("ct-working")) { location.reload(); return; } // the server restarted onto a newer build: pick it up without a tap
    if (!s.pendingBuildId) { upBox.hidden = true; return; }
    upBox.hidden = false; upBox.replaceChildren();
    const safe = s.safe, head = el("div", "ct-upd-head");
    head.append(el("strong", "", "Update ready"), el("small", "", s.pendingSince ? "built " + new Date(s.pendingSince).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""));
    upBox.append(head);
    for (const c of s.checks ?? []) { const row = el("div", "ct-upd-row"); row.dataset.ok = c.ok ? "1" : "0"; row.append(el("span", "ct-upd-dot"), el("span", "", c.detail || c.label)); upBox.append(row); }
    const err = upErr || s.error; if (err) upBox.append(el("div", "ct-upd-err", err));
    if (upMsg) upBox.append(el("div", "ct-upd-msg", upMsg));
    const btn = el("button", "ct-upd-btn", upBusy ? "Restarting…" : safe ? "Restart now" : "Restart anyway"); btn.type = "button"; btn.disabled = upBusy || !s.canApply;
    if (!safe) btn.classList.add("is-warn");
    btn.onclick = async () => {
      if (!safe && !confirm("Work is still running. Restarting now will interrupt it. Restart anyway?")) return;
      upBusy = true; upErr = ""; upMsg = ""; paintUpdate();
      try {
        const r = await fetch("/local/update-apply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force: !safe }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) { upBusy = false; upErr = j.error || "Restart failed (" + r.status + ")."; paintUpdate(); return; }
        upMsg = "Restarting — the page reloads when the server is back.";
        const was = s.bootBuildId;
        for (let i = 0; i < 40; i++) {
          await new Promise((res) => setTimeout(res, 1500));
          try { const r2 = await fetch("/local/update-status", { cache: "no-store" }); if (r2.ok) { const n = await r2.json(); if (n.bootBuildId !== was) { location.reload(); return; } } } catch {}
        }
        upBusy = false; upErr = "The server did not come back within a minute. Check the service."; paintUpdate();
      } catch (e) { upBusy = false; upErr = "Could not reach the server: " + e.message; paintUpdate(); }
    };
    upBox.append(btn);
  }
  paintUpdate(); setInterval(() => { if (!document.hidden && !upBusy) paintUpdate(); }, 4000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !upBusy) paintUpdate(); });
  panel.append(el("span", "ct-panel-grip"), panelHead, upBox, convoList, activity, resBox, settingsBox);
  if (chat === "together" || chat === "local") settingsBox.querySelector(".ct-settings-name").textContent = "Display";

  // Pager: one exchange (your message + the reply) at a time; swipe or tap ‹ › for earlier ones.
  const pager = el("div", "ct-pager"); pager.hidden = true;
  const prevBtn = el("button", "ct-page-btn", "‹"); prevBtn.type = "button"; prevBtn.setAttribute("aria-label", "Earlier exchange");
  const nextBtn = el("button", "ct-page-btn", "›"); nextBtn.type = "button"; nextBtn.setAttribute("aria-label", "Later exchange");
  const pageLabel = el("span", "ct-page-label");
  pager.append(prevBtn, pageLabel, nextBtn);
  const jump = el("button", "ct-jump", "↓"); jump.type = "button"; jump.hidden = true; jump.setAttribute("aria-label", "Jump to the end of this reply");
  jump.onclick = () => { uxEvent("a", "bottom"); log.scrollTo({ top: log.scrollHeight, behavior: "smooth" }); };
  panelHead.after(pager);
  // Connection bar: says what's wrong, retries on its own, and has a Retry now button.
  const conn = el("div", "ct-conn"); conn.hidden = true; conn.setAttribute("role", "status");
  const connText = el("span", "ct-conn-text"), connRetry = el("button", "ct-conn-retry", "Retry now"); connRetry.type = "button";
  conn.append(el("span", "ct-conn-dot"), connText, connRetry);
  const developmentHandoffs = chat === "together" ? el("section") : null;
  const handoffUI = developmentHandoffs ? mountTogetherHandoffs({ root: developmentHandoffs, onOpen() {
    history.pushState({ desktopView: "development" }, "", "/?view=development"); dispatchEvent(new PopStateEvent("popstate"));
  } }) : null;
  handoffUI?.setRoom(sessionId);
  claudePane.append(conn, ...(developmentHandoffs ? [developmentHandoffs] : []), log, jump, quick, form);   // suggestions float in their own row above the box
  log.addEventListener("scroll", () => { jump.hidden = nearBottom(); log.classList.toggle("ct-scrolled", log.scrollTop > 4); }, { passive: true });
  new ResizeObserver(() => claudePane.style.setProperty("--ct-compose-h", form.offsetHeight + "px")).observe(form);

  function paintSettings() {
    if (chat === "local") {
      modeHelp.textContent = ""; modeHelp.dataset.danger = "false";
      topBtn.dataset.danger = "false"; modeTag.hidden = true;
      settingsPeek.textContent = handBox.checked ? "Tour on" : "Text chat";
      return;
    }
    const m = MODES.find((x) => x[0] === modeSelect.value);
    modeHelp.textContent = chat === 'codex' ? ({plan:'Codex can read files and plan.',acceptEdits:'Codex can edit the selected folder; system access is restricted.',auto:'Codex uses the access configured by the laptop owner.',bypassPermissions:'Codex runs with your laptop user permissions, without its command sandbox or approval prompts.'})[m[0]] : m[2]; modeHelp.dataset.danger = String(m[0] === "bypassPermissions");
    topBtn.dataset.danger = modeHelp.dataset.danger; modeTag.hidden = chat === "together" || m[0] !== "bypassPermissions";
    settingsPeek.textContent = `${m[1]} · ${cwdInput.value.trim() || "~"}${handBox.checked ? " · tour" : ""}`;
  }
  modeSelect.onchange = () => { chatPref("mode", modeSelect.value); pref(chat + '.mode', modeSelect.value); paintSettings(); };
  cwdInput.onchange = () => { chatPref("cwd", cwdInput.value.trim()); pref(chat + '.cwd', cwdInput.value.trim()); paintSettings(); };
  paintSettings();
  // Grow/shrink smoothly: measure the new height, then let CSS animate from the old one.
  function fitInput() {
    const from = input.offsetHeight; input.style.height = "auto";
    const to = Math.min(200, Math.max(40, input.scrollHeight));
    input.style.height = from + "px"; void input.offsetHeight; input.style.height = to + "px";
    form.classList.toggle("ct-multi", to > 46); // more than one line: a rounded box, never an oval
  }
  function paintCompose() {
    const has = !!input.value.trim() || attachments.length > 0;
    form.classList.toggle("ct-has-text", has);
    form.classList.toggle("ct-typing", !!input.value);
    if (!input.value) form.classList.remove("ct-tools-open");
    ph.hidden = !!input.value;
  }
  let quickSig = "", focusHeldUntil = 0;
  const holdFocus = () => { focusHeldUntil = Date.now() + 700; };   // a tap on send/quick replies must not count as leaving the box
  function quickOptions() { const t = turns.at(-1); return t && !t.answer.hidden ? [...t.answerText.querySelectorAll(".ct-choice")].map((b) => b.dataset.send) : []; }
  function paintQuick() {
    const opts = running || following ? [] : quickOptions();
    const sig = opts.join("\u0001");
    if (sig !== quickSig) {
      quickSig = sig; quick.replaceChildren();
      for (const o of opts) {
        const b = el("button", "ct-quick-opt", o), at = quick.children.length; b.type = "button";
        b.addEventListener("click", () => uxEvent("a", "quick", at, opts.length));
        b.onpointerdown = (e) => { holdFocus(); e.preventDefault(); }; // keep the keyboard up
        b.onmousedown = (e) => e.preventDefault();   // iOS moves focus on the synthesized mousedown, not pointerdown
        if (chat === "together" && o === "Send to Development") {
          b.title = "Authorize a bounded development run. Agent selected by available resources; publishing and integration remain separate.";
          b.onclick = () => sendToDevelopment(b);
        } else b.onclick = () => { input.value = o; input.oninput(); form.requestSubmit(); };
        quick.append(b);
      }
      requestAnimationFrame(markCenter);
    }
    const show = opts.length > 0 && form.classList.contains("ct-focus") && !input.value.trim();
    if (show !== !quick.hidden) reveal(quick, show);
  }
  // The option nearest the middle is highlighted (they snap to the center as you swipe).
  function markCenter() {
    const mid = quick.getBoundingClientRect().left + quick.clientWidth / 2; let best = null, bd = 1e9;
    for (const b of quick.children) { const r = b.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - mid); if (d < bd) { bd = d; best = b; } }
    for (const b of quick.children) b.classList.toggle("on", b === best);
  }
  quick.addEventListener("scroll", () => requestAnimationFrame(markCenter), { passive: true });
  input.addEventListener("focus", () => { form.classList.add("ct-focus"); paintQuick(); });
  input.addEventListener("blur", () => { setTimeout(() => { if (document.activeElement !== input && Date.now() > focusHeldUntil) { form.classList.remove("ct-focus"); paintQuick(); } }, 120); });
  input.oninput = () => { fitInput(); paintCompose(); chatPref("draft", input.value); paintQuick(); };
  input.value = chatPref("draft") || "";
  input.addEventListener("blur", () => { if (!input.value) form.classList.remove("ct-tools-open"); });
  const HINTS = ["Message"];
  let hint = 0;
  function showHint(text) {
    if (ph.textContent === text) return;
    if (reduceMotion() || !ph.textContent) { ph.textContent = text; return; }
    ph.classList.add("ct-ph-out");
    setTimeout(() => { ph.textContent = text; ph.classList.remove("ct-ph-out"); ph.classList.add("ct-ph-in"); setTimeout(() => ph.classList.remove("ct-ph-in"), 400); }, 220);
  }
  showHint(HINTS[0]); paintCompose(); if (input.value) requestAnimationFrame(fitInput);
  setInterval(() => { if (!active || form.classList.contains("ct-working") || input.value || document.activeElement === input || document.hidden) return; hint = (hint + 1) % HINTS.length; showHint(HINTS[hint]); }, 4500);
  input.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer:fine)").matches) { e.preventDefault(); form.requestSubmit(); } };

  // Only follow new output if the reader is already near the bottom.
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  const scroll = (force = true) => { if (force) log.scrollTop = log.scrollHeight; jump && (jump.hidden = nearBottom()); };

  // ----- connection problems: explain, keep what's on screen, retry with backoff -----
  let connTimer = null, connTick = null, connDelay = 0, connRetryFn = null;
  function connReason(err) {
    if (!navigator.onLine) return "You're offline";
    const st = err?.status;
    if (st === 403) return "Not allowed here — open the desktop from your Tailscale address";
    if (st === 502 || st === 503 || st === 504) return "Your laptop is restarting";
    if (st >= 500) return "Your laptop had a problem answering";
    if (st === 404) return "This conversation wasn't found on the laptop";
    return "Can't reach your laptop";
  }
  function connProblem(err, retry) {
    connRetryFn = retry;
    connDelay = Math.min(30, connDelay ? connDelay * 2 : 2);
    clearTimeout(connTimer); clearInterval(connTick);
    let left = connDelay;
    const paint = () => { connText.textContent = `${connReason(err)} · retrying in ${left}s`; };
    paint(); reveal(conn, true);
    connTick = setInterval(() => { left = Math.max(0, left - 1); paint(); }, 1000);
    connTimer = setTimeout(() => { clearInterval(connTick); connText.textContent = `${connReason(err)} · retrying…`; retry(); }, connDelay * 1000);
  }
  function connOk() { if (conn.hidden && !connDelay) return; clearTimeout(connTimer); clearInterval(connTick); connDelay = 0; connRetryFn = null; reveal(conn, false); }
  const retryConnection = () => {
    if (!connRetryFn || connRetry.disabled) return;
    clearTimeout(connTimer); clearInterval(connTick); connText.textContent = "Reconnecting…";
    connRetryFn();
  };
  connRetry.onclick = () => { uxEvent("a", "retry"); retryConnection(); };
  function resumeConnection(reason) {
    // Back in the app after a quick glance away with the reply still flowing: keep the live stream (no "Reconnecting…").
    // Away ≥3s (phones may freeze a backgrounded stream) or silent ≥12s: re-attach and follow the run from the laptop.
    if (running?.recover && reason === "foreground" && awayMs < 3e3 && Date.now() - (running.lastEventAt ?? 0) < 12e3) return;
    if (running?.recover) running.recover(reason);
    else if (connRetryFn) retryConnection();
    else if (active && sessionId && !running) loadHistory(sessionId);
  }
  addEventListener("online", () => resumeConnection("online"));
  let wasHidden = document.hidden, hiddenAt = document.hidden ? Date.now() : 0, awayMs = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { wasHidden = true; hiddenAt = Date.now(); }
    else if (wasHidden) { wasHidden = false; awayMs = Date.now() - hiddenAt; resumeConnection("foreground"); }
  });

  // ----- exchanges ("turns") -----
  let turns = [], view = -1;
  function makeTurn(userText) {
    const t = { el: el("section", "ct-turn"), steps: 0, notes: "", status: "" };
    if (userText != null) {
      // Attachments arrive as a list of laptop paths; show them as small chips instead.
      const m = userText.match(/\n*Attached files \(on this laptop\):\n((?:- .+\n?)+)\s*$/);
      const text = m ? userText.slice(0, m.index).trim() : userText;
      const files = m ? m[1].trim().split("\n").map((l) => l.replace(/^- /, "").trim()) : [];
      const u = el("div", "ct-msg ct-user"), body = el("div", "ct-text", text);
      t.receipt = el("span", "ct-receipt"); t.receipt.hidden = true;
      u.append(body);
      // Longer than about two lines: show a two-line rewrite; tapping scrambles to the original and back.
      if (chat !== "local" && (text.length > 64 || text.includes("\n"))) {
        u.classList.add("ct-brief"); u.dataset.full = text;
        briefFor(text).then((b) => { if (b && b.length < text.length && !u.classList.contains("ct-full")) { u.dataset.brief = b; scrambleTo(body, b); } });
      }
      if (files.length) {
        const row = el("div", "ct-user-files");
        for (const f of files) { const chip = el("span", "ct-user-file", f.split("/").pop().replace(/^[0-9a-f]{8}-/, "")); chip.title = f; row.append(chip); }
        u.append(row);
      }
      t.el.append(u, t.receipt);
    }
    t.work = el("details", "ct-work"); t.workSum = el("summary"); t.workBody = el("div", "ct-work-body");
    t.work.append(t.workSum, t.workBody); t.work.hidden = true;
    t.answer = el("div", "ct-msg ct-assistant"); t.answerText = el("div", "ct-text"); t.answer.append(t.answerText); t.answer.hidden = true;
    t.actions = el("div", "ct-actions"); t.actions.hidden = true;
    const copyBtn = el("button", "ct-action");
    const copyLabel = el("span", "ct-visually-hidden", "Copy"); copyBtn.title = "Copy answer"; copyBtn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3.5 10.5h-.5A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'; copyBtn.append(copyLabel); copyBtn.type = "button"; copyBtn.setAttribute("aria-label", "Copy this answer");
    copyBtn.onclick = async () => { try { await navigator.clipboard.writeText(t.answerText.dataset.raw || t.answerText.textContent); copyBtn.classList.add("ct-copied"); toast?.("Copied the answer"); } catch { toast?.("Couldn't copy here."); } setTimeout(() => copyBtn.classList.remove("ct-copied"), 1500); };
    t.actions.append(copyBtn);
    // The Worked row and a small Copy icon share one line, so Copy takes no extra space.
    t.bar = el("div", "ct-turn-bar"); t.bar.append(t.work, t.actions);
    t.el.append(t.bar, t.answer);
    t.el.hidden = true;
    turns.push(t); log.append(t.el);
    return t;
  }
  // What this message used: model (or effort), context read, and notional cost. Tokens are what limits count.
  const kTok = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.max(1, Math.round(n / 1000))}k`;
  function costLine(ev) {
    const u = ev.usage; if (!u) return "";
    const ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    const model = Object.keys(ev.modelUsage ?? {})[0]?.match(/opus|sonnet|haiku|fable/i)?.[0];
    const name = model ? model[0].toUpperCase() + model.slice(1).toLowerCase() : ev.local_plan?.replace(/^effort /, "") || "";
    const usd = Number.isFinite(ev.turn_cost_usd) ? ev.turn_cost_usd : Number.isFinite(ev.total_cost_usd) ? ev.total_cost_usd : null;
    const cents = usd == null ? null : Math.round(usd * 100);
    return [name, ctx ? `${kTok(ctx)} read` : "", cents != null ? (cents >= 100 ? `≈$${(cents / 100).toFixed(2)}` : `≈${cents}¢`) : ""].filter(Boolean).join(" · ");
  }
  const dur = (ms) => ms >= 60000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${Math.max(1, Math.round(ms / 1000))}s`;
  function paintWork(t, live) {
    t.work.hidden = !t.steps && !t.workBody.children.length && !live && !t.cost;
    t.work.classList.toggle("ct-live", !!live);
    const bits = [];
    if (t.steps) bits.push(`${t.steps} step${t.steps === 1 ? "" : "s"}`);
    if (!live && t.ms) bits.push(dur(t.ms));
    if (!live && t.cost) bits.push(t.cost);
    if (live && t.startedAt) { const sec = Math.floor((performance.now() - t.startedAt) / 1000); bits.push(`${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`); }
    t.workSum.replaceChildren(el("span", "ct-work-label", live ? (t.status || "Thinking…") : "Worked"), el("span", "ct-work-count", bits.join(" · ")));
  }
  // Each step is one timeline row: icon, plain label, the file/command, and (live) how long it took.
  function addTool(t, name, inputObj, live = false) {
    closeStep(t);
    const [label, icon, hue] = STEP_KIND[name] ?? [name.replace(/^mcp__\w+?__/, ""), "tool", 200];
    const row = el("details", "ct-step"), sum = el("summary");
    const ico = el("span", "ct-step-ico"); ico.style.setProperty("--h", hue);
    ico.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${STEP_ICON[icon]}</svg>`;
    const detail = stepDetail(name, inputObj ?? {});
    sum.append(ico, el("span", "ct-step-label", label), el("span", "ct-step-detail", String(detail).slice(0, 140)), el("span", "ct-step-dur"));
    sum.title = String(detail);
    row.append(sum, el("pre", "", JSON.stringify(inputObj ?? {}, null, 2).slice(0, 4000)));
    t.workBody.append(row);
    if (live) t.lastStep = { row, start: performance.now() };
    t.steps++;
  }
  function closeStep(t) {
    if (!t?.lastStep) return;
    const ms = performance.now() - t.lastStep.start;
    t.lastStep.row.querySelector(".ct-step-dur").textContent = ms < 950 ? `${Math.round(ms / 100) / 10}s` : dur(ms);
    t.lastStep = null;
  }
  function addNote(t, text) {
    if (!text.trim()) return;
    const n = el("div", "ct-note"); n.innerHTML = blocks(text); t.workBody.append(n);
  }
  // Narration while working is sent as its own message; the typing dots stay below it.
  function sendNow(t, text, quiet) {
    if (!text.trim()) return;
    const m = el("div", quiet ? "ct-msg ct-assistant" : "ct-msg ct-assistant ct-sent"), x = el("div", "ct-text"); x.innerHTML = blocks(text); m.append(x);
    t.el.insertBefore(m, livePond?.dots?.isConnected ? livePond.dots : t.answer);
  }
  function setAnswer(t, text) {
    t.answer.hidden = !text.trim() && !t.answer.classList.contains("ct-pending");
    if (text.trim()) t.answer.classList.remove("ct-pending");
    renderInto(t.answerText, text);
    if (chat === "together") groupVoices(t.answerText);
    prose(t.answerText, !running || t !== turns.at(-1));
    t.answerText.querySelectorAll(".ct-calc").forEach(calcRows);
    if (!running || t !== turns.at(-1)) mountViews(t.answerText);
    t.actions.hidden = !text.trim();
  }
  function pending(t, label) { t.answer.hidden = false; t.answer.classList.add("ct-pending"); t.answerText.replaceChildren(); t.answerText.dataset.label = label; }
  // The pond survives history refreshes (every 3s while a run is going) so the frog keeps hopping.
  let livePond = null;
  function attachPond(t, steps) {
    if (!livePond || livePond.session !== sessionId) livePond = { session: sessionId, pond: chat === "together" ? createStage() : createPond(steps) };
    t.pond = livePond.pond; t.el.insertBefore(t.pond.el, t.answer); t.pond.hopTo(steps);
    // Working shows as a typing bubble; tap the dots to open the pond (hidden by default).
    if (!livePond.dots) {
      const d = el("button", "ct-dots"); d.type = "button"; d.setAttribute("aria-label", "Show progress"); d.append(el("i"), el("i"), el("i"));
      d.addEventListener("click", () => { const off = t.pond.el.classList.toggle("ct-pond-off"); d.classList.toggle("on", !off); });
      livePond.dots = d; t.pond.el.classList.add("ct-pond-off");
    }
    t.el.insertBefore(livePond.dots, t.pond.el);
  }
  function endPond(t) { livePond?.dots?.remove(); t.pond?.el.classList.remove("ct-pond-off"); if (t.pond) { t.pond.finish(); t.pond = null; } livePond = null; }
  function addError(t, text) { const b = el("div", "ct-msg ct-error"); b.append(el("div", "ct-text", text)); t.el.append(b); }
  const lastTurn = () => turns.at(-1) ?? (showTurn(0), makeTurn(null));

  function paintPager() {
    const n = turns.length;
    pager.hidden = n < 2 || tab === "terminal";
    prevBtn.disabled = view <= 0; nextBtn.disabled = view >= n - 1;
    pageLabel.textContent = `${view + 1}/${n}`; pageLabel.title = view >= n - 1 ? "Latest exchange" : `Exchange ${view + 1} of ${n}`;
  }
  // ----- fit one exchange to the screen -----
  // Keeps the opening of the answer in view; extra blocks move into a "More detail" card and long
  // lists show their first items + "N more". Re-runs on swipe, resize and when the pond tucks away.
  const overflows = () => log.scrollHeight - log.clientHeight > 2;
  function unfit(t) {
    t.el.classList.remove("ct-tight", "ct-choices-row");
    t.answerText.querySelectorAll(".ct-lead-clamp").forEach((n) => n.classList.remove("ct-lead-clamp"));
    const ans = t.answerText, card = ans.querySelector(":scope > .ct-auto-more");
    if (card) { const body = card.querySelector(".ct-tier-body"); while (body.firstChild) card.before(body.firstChild); card.remove(); }
    ans.querySelectorAll(".ct-li-hide").forEach((n) => n.classList.remove("ct-li-hide"));
    ans.querySelectorAll(".ct-more-items").forEach((n) => n.remove());
  }
  function fitTurn(t = turns[view]) {
    if (!t || t.el.hidden || running && t === turns.at(-1) || !t.answerText.children.length) return;
    if (t.answerText.querySelector("details.ct-tier[open]") || t.userOpened) return;
    unfit(t);
    const ans = t.answerText;
    // First glance on a phone: the answer plus one widget. Later widgets (and what follows them) wait under "More".
    const extra = log.clientWidth < 760 ? [...ans.children].filter((n) => n.matches(".ct-w:not(.ct-checks):not(.ct-view)")).slice(1) : [];
    const pending = () => extra.some((w) => w.parentNode === ans);
    if (!overflows() && !extra.length) return;
    if (overflows()) { t.el.classList.add("ct-tight"); if (!overflows() && !extra.length) return; }
    const blocks = [...ans.children].filter((n) => !n.matches(".ct-tier, .ct-choices"));
    if (blocks.length > 1) {
      const card = el("details", "ct-tier ct-tier-can ct-auto-more"), sum = el("summary"), body = el("div", "ct-tier-body");
      const name = el("span", "ct-visually-hidden", "More: "), peek = el("span", "ct-tier-peek"), cnt = el("span", "ct-tier-count");
      sum.append(name, peek, cnt); card.append(sum, body);
      blocks.at(-1).after(card);
      for (let k = blocks.length - 1; k >= 1 && (overflows() || pending()); k--) {
        if (blocks[k].matches(".ct-view, .ct-voice")) continue; // live views and each agent's card stay up front
        const b = blocks[k], lis = b.matches("ul, ol") ? [...b.children].filter((n) => n.tagName === "LI") : [];
        if (lis.length > 2 && !pending()) {
          // Split a long list: keep what fits on screen, fold the rest (as a continuation of the same list).
          const rest = document.createElement(b.tagName); rest.className = b.className;
          if (b.tagName === "OL") rest.start = lis.length;
          body.prepend(rest);
          for (let j = lis.length - 1; j >= 1 && overflows(); j--) { rest.prepend(lis[j]); if (b.tagName === "OL") rest.start = j + 1; }
          if (overflows()) { rest.prepend(lis[0]); b.remove(); }
          else continue;
        } else body.prepend(b);
      }
      // Don't leave a heading stranded right above the card.
      let last = card.previousElementSibling;
      while (last && last.matches(".ct-h") && last !== ans.firstElementChild) { const prev = last.previousElementSibling; body.prepend(last); last = prev; }
      if (!body.children.length) card.remove();
      else {
        const items = body.querySelectorAll("li").length;
        const bits = [...body.querySelectorAll(":scope > p, :scope > ul > li, :scope > ol > li, :scope > .ct-tabsw .ct-tab-btn, :scope > .ct-compare .ct-cmp-b, :scope > .ct-progress .ct-prog-label, :scope > .ct-wstatus .ct-st-label, :scope > .ct-stats .ct-front > span")].slice(0, 3)
          .map((n) => (n.querySelector(".ct-k")?.textContent ?? n.textContent).trim().replace(/\s+/g, " ")).filter(Boolean);
        peek.textContent = bits.join(" · ").slice(0, 80) || "More";
        if (items > 1) cnt.textContent = String(items); else cnt.remove();
      }
    }
    // Backfill: if folding freed more room than needed, bring things back while they still fit.
    if (!overflows()) {
      const card = ans.querySelector(":scope > .ct-auto-more"), body = card?.querySelector(".ct-tier-body");
      while (body?.firstElementChild) {
        const first = body.firstElementChild, prev = card.previousElementSibling;
        if (extra.includes(first)) break;
        // Folded list items return to the list they came from, one at a time.
        if (first.matches("ul, ol") && prev?.matches("ul, ol") && prev.className === first.className && first.firstElementChild) {
          const li = first.firstElementChild; prev.append(li);
          if (overflows()) { first.prepend(li); break; }
          if (!first.children.length) first.remove();
          if (first.tagName === "OL") first.start = prev.children.length + 1;
          continue;
        }
        card.before(first);
        if (overflows()) { body.prepend(first); break; }
      }
      if (body && !body.children.length) card.remove();
    }
    // Last resort for choices: a single swipeable row.
    if (overflows() && ans.querySelector(".ct-choices")) t.el.classList.add("ct-choices-row");
    // Still too tall: shorten the longest visible list.
    for (const list of ans.querySelectorAll(":scope > ul, :scope > ol")) {
      const items = [...list.children].filter((li) => li.tagName === "LI");
      let hidden = 0;
      for (let k = items.length - 1; k >= 2 && overflows(); k--) { items[k].classList.add("ct-li-hide"); hidden++; }
      if (hidden) {
        const more = el("li", "ct-more-items"), btn = el("button", "", `+ ${hidden} more`); btn.type = "button";
        btn.onclick = () => { list.querySelectorAll(".ct-li-hide").forEach((n) => n.classList.remove("ct-li-hide")); more.classList.add("ct-open"); more.remove(); t.userOpened = true; };
        more.append(btn); list.append(more);
      }
      if (!overflows()) break;
    }
    // Only if nothing else is left to fold: clamp a very long opening paragraph.
    const lead = ans.firstElementChild;
    if (overflows() && lead?.matches("p") && lead.offsetHeight > parseFloat(getComputedStyle(lead).lineHeight) * 4.5) lead.classList.add("ct-lead-clamp");
  }
  let fitTimer;
  const refit = (delay = 60) => { clearTimeout(fitTimer); fitTimer = setTimeout(() => fitTurn(), delay); };
  new ResizeObserver(() => refit(150)).observe(log);
  log.addEventListener("toggle", (e) => { if (e.target.matches?.(".ct-auto-more") && !e.target.open) refit(); }, true);

  function showTurn(i, dir = 0) {
    if (dir < 0 && i >= 0) pagerUse.bump();
    if (!turns.length) { view = -1; paintPager(); return; }
    i = Math.max(0, Math.min(turns.length - 1, i));
    turns.forEach((t, k) => { t.el.hidden = k !== i; });
    // An exchange plays its entrance animations once; after that, swiping only slides the page.
    const tt = turns[i], live = running && tt === turns.at(-1);
    tt.el.classList.toggle("ct-seen", !!tt.seenOnce && !live);
    tt.seenOnce = true;
    // Answered exchanges hide your message to save room; pull down past the top to see it again.
    turns.forEach((t) => { t.el.classList.toggle("ct-folded", !(running && t === turns.at(-1)) && !!t.answerText?.textContent.trim()); });
    const shown = tt.el;
    shown.classList.remove("ct-in-left", "ct-in-right");
    if (dir && !reduceMotion()) { void shown.offsetWidth; shown.classList.add(dir > 0 ? "ct-in-right" : "ct-in-left"); }
    view = i; paintPager(); paintQuick?.();
    if (sessionId) pref("pos." + sessionId, i >= turns.length - 1 ? "latest" : String(i));
    // Default to the top of the exchange (your question, then the answer) unless it's the live one.
    log.scrollTop = 0;
    fitTurn(turns[i]); jump.hidden = nearBottom();
    mountViews(tt.answerText);
    if (!tt.decoded && !live && tt.answerText.textContent.trim()) { tt.decoded = true; decodeIn(tt.answerText); }
    if (!live) present(tt); else presenter++;
    // Measure again once the slide-in has settled.
    if (dir) setTimeout(() => { if (view === i) { fitTurn(turns[i]); log.scrollTop = 0; jump.hidden = nearBottom(); } }, 380);
  }
  prevBtn.onclick = () => showTurn(view - 1, -1);
  // Paging back (button or swipe) teaches the dock that you use the pager.
  nextBtn.onclick = () => showTurn(view + 1, 1);
  // Swipe left/right through exchanges (vertical scrolling inside one still works normally).
  // Swipe follows the finger, resists at the ends, and springs back if it doesn't go far enough.
  let touch = null;
  log.addEventListener("touchstart", (e) => {
    const tw = e.target.closest(".ct-tabsw");
    if (tw && e.touches.length === 1) { const p = e.touches[0]; touch = { x: p.clientX, y: p.clientY, t: performance.now(), mode: "tabs", dx: 0, tw }; return; }
    if (e.touches.length !== 1 || e.target.closest(".ct-code pre,.ct-table,.ct-choices")) { touch = null; return; }
    const p = e.touches[0]; touch = { x: p.clientX, y: p.clientY, t: performance.now(), mode: null, dx: 0 };
  }, { passive: true });
  log.addEventListener("touchmove", (e) => {
    if (!touch || touch.mode === "tabs" || turns.length < 2) return;
    const p = e.touches[0], dx = p.clientX - touch.x, dy = p.clientY - touch.y;
    if (!touch.mode) { if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return; touch.mode = Math.abs(dx) > Math.abs(dy) * 1.3 ? "x" : "y"; }
    if (touch.mode !== "x") return;
    const atEnd = (dx > 0 && view <= 0) || (dx < 0 && view >= turns.length - 1);
    touch.dx = atEnd ? dx * 0.25 : dx * 0.9;
    const shown = turns[view]?.el; if (!shown) return;
    shown.style.transition = "none"; shown.style.transform = `translateX(${touch.dx}px)`; shown.style.opacity = String(1 - Math.min(0.35, Math.abs(touch.dx) / 900));
  }, { passive: true });
  log.addEventListener("touchmove", (e) => {
    if (touch?.mode !== "tabs") return;
    const p = e.touches[0], dx = p.clientX - touch.x, dy = p.clientY - touch.y;
    if (!touch.dir) { if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return; touch.dir = Math.abs(dx) > Math.abs(dy) ? "x" : "y"; }
    if (touch.dir !== "x") return;
    const btns = [...touch.tw.querySelectorAll(".ct-tab-btn")], cur = btns.findIndex((b) => b.classList.contains("on"));
    const edge = (dx > 0 && cur <= 0) || (dx < 0 && cur >= btns.length - 1);
    const panel = touch.tw.querySelector(".ct-tabpanel:not([hidden])");
    if (panel) { panel.style.transition = "none"; panel.style.transform = `translateX(${edge ? dx * 0.25 : dx * 0.8}px)`; panel.style.opacity = String(1 - Math.min(0.4, Math.abs(dx) / 500)); }
  }, { passive: true });
  log.addEventListener("touchend", (e) => {
    if (touch?.mode === "tabs") {
      const p = e.changedTouches[0], dx = p.clientX - touch.x, dy = p.clientY - touch.y, tw = touch.tw; touch = null;
      const panel = tw.querySelector(".ct-tabpanel:not([hidden])");
      const btns = [...tw.querySelectorAll(".ct-tab-btn")], cur = btns.findIndex((b) => b.classList.contains("on")), nxt = btns[cur + (dx < 0 ? 1 : -1)];
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4 && nxt) { if (panel) { panel.style.cssText = ""; } selectTab(nxt); }
      else if (panel) { panel.style.transition = "transform .4s cubic-bezier(.34,1.56,.64,1), opacity .3s"; panel.style.transform = ""; panel.style.opacity = ""; setTimeout(() => (panel.style.transition = ""), 420); }
      return;
    }
    if (!touch) return;
    const { mode, dx, t: t0 } = touch; touch = null;
    const shown = turns[view]?.el; if (!shown || mode !== "x") return;
    const fast = Math.abs(dx) > 30 && performance.now() - t0 < 250, dir = dx > 0 ? -1 : 1;
    const can = dir < 0 ? view > 0 : view < turns.length - 1;
    if (can && (Math.abs(dx) > 70 || fast) && !reduceMotion()) {
      shown.style.transition = "transform .18s ease-in, opacity .18s ease-in";
      shown.style.transform = `translateX(${dx > 0 ? 60 : -60}%)`; shown.style.opacity = "0";
      setTimeout(() => { shown.style.cssText = ""; showTurn(view + dir, dir); }, 170);
    } else if (can && (Math.abs(dx) > 70 || fast)) { shown.style.cssText = ""; showTurn(view + dir, dir); }
    else { shown.style.transition = "transform .35s cubic-bezier(.34,1.56,.64,1), opacity .25s"; shown.style.transform = ""; shown.style.opacity = ""; setTimeout(() => (shown.style.transition = ""), 360); }
  }, { passive: true });

  // ----- widget gestures -----
  let handActing = false; // the hand's own actions don't buzz the phone
  const tick = () => { if (handActing) return; try { navigator.vibrate?.(5); } catch {} };
  function selectTab(btn, dir) {
    const w = btn.closest(".ct-tabsw"), i = btn.dataset.tab, panels = w.querySelector(".ct-tabpanels");
    const prev = Number(w.querySelector(".ct-tabpanel:not([hidden])")?.dataset.tab ?? 0);
    if (String(prev) === i) return;
    w.querySelectorAll(".ct-tab-btn").forEach((b) => { const on = b.dataset.tab === i; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); });
    placeTabIndicators(w);
    springHeight(panels, () => w.querySelectorAll(".ct-tabpanel").forEach((p) => { p.hidden = p.dataset.tab !== i; p.style.transform = ""; p.classList.remove("ct-from-l", "ct-from-r"); if (!p.hidden) p.classList.add(Number(i) > prev ? "ct-from-r" : "ct-from-l"); }));
    btn.scrollIntoView?.({ block: "nearest", inline: "nearest" }); tick();
    const shownPanel = w.querySelector(".ct-tabpanel:not([hidden])"); if (shownPanel) decodeIn(shownPanel, false);
  }
  function setSide(w, sideName) {
    w.classList.toggle("ct-side-a", sideName === "a"); w.classList.toggle("ct-side-b", sideName !== "a");
    w.querySelectorAll(".ct-cmp-switch button").forEach((b) => b.classList.toggle("on", b.dataset.side === sideName));
    w.querySelectorAll(sideName === "a" ? ".ct-cmp-a" : ".ct-cmp-b").forEach((n) => decodeIn(n, false));
  }
  // ----- The assistant's hand, with a brain -----
  // The surface stays clean. If you just wait and watch, the fingertip presents what's tucked away — most
  // important first (problems, then warnings, other tabs, tile backs, people's notes, before/after, "More") —
  // opening each thing long enough to read it, making room for it, then putting it back. Touch anything and it
  // steps aside; it picks up where it left off once you've been idle a few seconds. When it's shown everything, it rests.
  let lastUserTouch = 0;
  log.addEventListener("pointerdown", () => { lastUserTouch = performance.now(); }, { passive: true });
  log.addEventListener("wheel", () => { lastUserTouch = performance.now(); }, { passive: true });
  const handHost = (w) => w.closest(".ct-assistant") ?? w;
  function handFor(w) {
    const host = handHost(w);
    let h = host.querySelector(":scope > .ct-hand");
    if (!h) { h = el("span", "ct-hand"); h.setAttribute("aria-hidden", "true"); host.append(h); }
    return h;
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Fingertip and card feel each other: the card lights up under the finger, its rim swings round to meet it,
  // it leans and dents where pressed; the fingertip takes the colour of what it touches and stretches as it travels.
  function feel(card, cx, cy) {
    if (!card) return;
    const r = card.getBoundingClientRect(), x = cx - r.left, y = cy - r.top;
    const ang = (Math.atan2(y - r.height / 2, x - r.width / 2) * 180) / Math.PI + 90;
    card.style.setProperty("--hx", `${x}px`); card.style.setProperty("--hy", `${y}px`); card.style.setProperty("--rimt", `${ang}deg`);
    card.style.setProperty("--ry", `${(((x / r.width) - 0.5) * -4).toFixed(2)}deg`); card.style.setProperty("--rx", `${(((y / r.height) - 0.5) * 4).toFixed(2)}deg`);
    card.style.transformOrigin = `${x}px ${y}px`;
    card.classList.add("ct-touched");
  }
  function unfeel(card) {
    if (!card) return;
    card.classList.remove("ct-touched", "ct-dent");
    setTimeout(() => { if (!card.classList.contains("ct-touched")) card.style.transformOrigin = ""; }, 600);
  }
  const cardOf = (n) => n.closest(".ct-w, details.ct-tier") ?? n;
  async function handPress(w, item) {
    if (reduceMotion() || !w.isConnected || !item.isConnected) return;
    const h = handFor(w), host = handHost(w), wr = host.getBoundingClientRect(), ir = item.getBoundingClientRect();
    const x = ir.left - wr.left + Math.min(ir.width * 0.3, 40), y = ir.top - wr.top + Math.min(ir.height / 2, 24);
    // travel: stretch along the direction of motion
    const px = parseFloat(h.style.getPropertyValue("--x")) || x, py = parseFloat(h.style.getPropertyValue("--y")) || y;
    h.style.setProperty("--ang", `${(Math.atan2(y - py, x - px) * 180) / Math.PI}deg`);
    if (Math.hypot(x - px, y - py) > 30 && h.classList.contains("ct-hand-on")) { h.classList.add("ct-hand-move"); setTimeout(() => h.classList.remove("ct-hand-move"), 300); }
    h.dataset.tone = item.dataset.s || item.dataset.tone || item.closest("[data-s],[data-tone]")?.dataset.s || item.closest("[data-tone]")?.dataset.tone || "";
    h.style.setProperty("--x", `${x}px`); h.style.setProperty("--y", `${y}px`); h.classList.add("ct-hand-on");
    const card = cardOf(item);
    host.querySelectorAll(".ct-touched").forEach((c) => { if (c !== card) unfeel(c); });
    setTimeout(() => feel(card, wr.left + x, wr.top + y), 180); // the card notices the finger as it arrives
    await wait(480);
    item.animate([{ scale: "1" }, { scale: "0.965" }, { scale: "1.02" }, { scale: "1" }], { duration: 520, easing: "cubic-bezier(.34,1.56,.64,1)" });
    const r = el("span", "ct-ripple"); r.style.left = `${x}px`; r.style.top = `${y}px`; host.append(r); setTimeout(() => r.remove(), 700);
    card.classList.add("ct-dent"); h.classList.add("ct-hand-press"); await wait(200); h.classList.remove("ct-hand-press"); card.classList.remove("ct-dent");
  }
  const visible = (n) => !!n.offsetParent && !n.closest("[hidden], details:not([open]) > .ct-tier-body");
  const truncated = (n) => n && (n.scrollWidth > n.clientWidth + 2 || n.scrollHeight > n.clientHeight + 2 || getComputedStyle(n).display === "none");
  const readMs = (txt) => Math.max(1800, Math.min(6500, 900 + (txt || "").trim().length * 55));
  const RANK = { bad: 0, warn: 1, info: 3, wait: 3, ok: 5 };
  // Build the plan for one reply: what's hidden, in order of importance.
  function agendaFor(root) {
    const steps = [], add = (rank, w, el, open, close, text) => steps.push({ rank, w, el, open, close, text, order: steps.length });
    for (const row of root.querySelectorAll(".ct-st")) {
      const det = row.querySelector(".ct-st-detail"); if (!visible(row) || !det || !truncated(det)) continue;
      add(RANK[row.dataset.s] ?? 4, row.closest(".ct-w"), row,
        () => { springHeight(row, () => row.classList.add("ct-expanded")); decodeIn(det, false); },
        () => springHeight(row, () => row.classList.remove("ct-expanded")), det.textContent);
    }
    for (const tw of root.querySelectorAll(".ct-tabsw")) {
      if (!visible(tw.querySelector(".ct-tabbar") ?? tw)) continue;
      const btns = [...tw.querySelectorAll(".ct-tab-btn")], first = btns.find((b) => b.classList.contains("on")) ?? btns[0];
      btns.filter((b) => b !== first).forEach((b, k, arr) => add(2, tw, b, () => selectTab(b), k === arr.length - 1 ? () => selectTab(first) : null,
        tw.querySelector(`.ct-tabpanel[data-tab="${b.dataset.tab}"]`)?.textContent));
    }
    for (const st of root.querySelectorAll(".ct-stat.ct-flippable")) {
      if (!visible(st)) continue;
      add(st.dataset.tone === "bad" ? 0 : st.dataset.tone === "warn" ? 1 : 3, st.closest(".ct-w"), st, () => st.classList.add("ct-flipped"), () => st.classList.remove("ct-flipped"), st.querySelector(".ct-back")?.textContent);
    }
    for (const p of root.querySelectorAll(".ct-person")) {
      const note = p.querySelector(".ct-person-note"); if (!visible(p) || !note || visible(note) && !truncated(note)) continue;
      add(p.dataset.tone === "warn" ? 1 : 4, p.closest(".ct-w"), p, () => { p.closest(".ct-people").querySelectorAll(".ct-person.ct-open").forEach((o) => o.classList.remove("ct-open")); p.classList.add("ct-open"); decodeIn(note, false); }, () => p.classList.remove("ct-open"), note.textContent);
    }
    for (const c of root.querySelectorAll(".ct-compare")) {
      if (!visible(c)) continue;
      add(4, c, c.querySelector(".ct-cmp-switch") ?? c, () => setSide(c, "a"), () => setSide(c, "b"), [...c.querySelectorAll(".ct-cmp-a")].map((n) => n.textContent).join(" "));
    }
    for (const d of root.querySelectorAll(":scope > details.ct-tier:not([open])")) {
      if (d.matches(".ct-tier-can:not(.ct-auto-more)")) continue; // deep detail stays a tap away
      add(6, d, d.querySelector("summary") ?? d, () => { d.open = true; }, () => { d.open = false; }, d.querySelector(".ct-tier-body")?.textContent?.slice(0, 160));
    }
    return steps.sort((a, b) => a.rank - b.rank || a.order - b.order);
  }
  // Keep what's being shown in view, and quietly step everything else back.
  function spotlight(t, focus) {
    t.el.classList.toggle("ct-presenting", !!focus);
    t.answerText.querySelectorAll(".ct-focus").forEach((n) => n.classList.remove("ct-focus"));
    if (!focus) return;
    focus = focus.closest(".ct-assistant>.ct-text>*") ?? focus;
    focus.classList.add("ct-focus");
    requestAnimationFrame(() => setTimeout(() => {
      const lr = log.getBoundingClientRect(), r = focus.getBoundingClientRect();
      if (r.bottom > lr.bottom - 8) log.scrollBy({ top: Math.min(r.bottom - lr.bottom + 16, r.top - lr.top - 8), behavior: "smooth" });
      else if (r.top < lr.top) log.scrollBy({ top: r.top - lr.top - 8, behavior: "smooth" });
    }, 260));
  }
  let presenter = 0;
  const handOn = () => pref("hand") === "on";
  async function present(t) {
    if (!handOn()) return;
    const me = ++presenter;
    const live = () => me === presenter && turns[view] === t && !t.el.hidden && t.answerText.isConnected;
    const calm = () => !document.hidden && !running && performance.now() - lastUserTouch > 5000;
    await wait(2600); // let the reply settle and be read first
    t.agenda ??= agendaFor(t.answerText); t.agendaAt ??= 0;
    if (reduceMotion()) return;
    while (live() && t.agendaAt < t.agenda.length) {
      if (!calm()) { await wait(600); continue; }
      const step = t.agenda[t.agendaAt];
      if (!step.el.isConnected || !visible(step.el) && !step.el.matches("summary")) { t.agendaAt++; continue; }
      await handPress(step.w, step.el); if (!live()) break;
      const touchedAt = lastUserTouch;
      handActing = true; try { step.open(); } finally { handActing = false; }
      spotlight(t, step.w);
      await wait(readMs(step.text));
      // If you reached in while it was showing, leave it as you have it.
      if (lastUserTouch === touchedAt && step.close) { handActing = true; try { step.close(); } finally { handActing = false; } }
      unfeel(cardOf(step.el));
      t.agendaAt++;
      await wait(700);
    }
    if (me !== presenter) return;
    spotlight(t, null);
    t.answer?.querySelectorAll?.(".ct-touched").forEach(unfeel);
    t.answerText.querySelectorAll(".ct-hand").forEach((h) => h.classList.remove("ct-hand-on"));
    t.answer?.querySelectorAll?.(".ct-hand").forEach((h) => h.classList.remove("ct-hand-on"));
    if (t.agendaAt >= (t.agenda?.length ?? 0) && live() && log.scrollTop > 0) log.scrollTo({ top: 0, behavior: "smooth" });
  }
  // Cards lean toward a mouse pointer like something you could pick up.
  log.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || reduceMotion()) return;
    const w = e.target.closest(".ct-w"); if (!w) return;
    const r = w.getBoundingClientRect(), dx = (e.clientX - r.left) / r.width - 0.5, dy = (e.clientY - r.top) / r.height - 0.5;
    w.style.setProperty("--ry", `${(dx * 5).toFixed(2)}deg`); w.style.setProperty("--rx", `${(-dy * 5).toFixed(2)}deg`); w.classList.add("ct-tilt");
  });
  log.addEventListener("pointerout", (e) => { const w = e.target.closest?.(".ct-w"); if (w && !w.contains(e.relatedTarget)) { w.classList.remove("ct-tilt"); w.style.removeProperty("--rx"); w.style.removeProperty("--ry"); } });

  // ----- this device: identity + presence, so views can show different things on phone and laptop -----
  const DEVICE = (() => {
    let id = pref("device"); if (!id) { id = Math.random().toString(36).slice(2, 12); pref("device", id); }
    const coarse = matchMedia("(pointer: coarse)").matches, kind = coarse && Math.min(screen.width, screen.height) < 760 ? "phone" : coarse ? "tablet" : "laptop";
    return { id: "owner-" + id, raw: id, kind, name: kind === "phone" ? "Phone" : kind === "tablet" ? "Tablet" : "Laptop" };
  })();
  const coopFetch = (path, opts = {}) => fetch("/coop/api/" + path, { cache: "no-store", ...opts, headers: { "content-type": "application/json", "x-coop-device": DEVICE.raw, ...(opts.headers || {}) } });
  const ping = () => { if (active) coopFetch("presence", { method: "POST", body: JSON.stringify({ kind: DEVICE.kind, visible: document.visibilityState === "visible", page: "chat" }) }).catch(() => {}); };
  ping(); setInterval(ping, 15000); document.addEventListener("visibilitychange", ping);
  // Is each live view actually on screen? (scrolled away / another exchange showing / tab hidden → not "here")
  const frameShown = new WeakMap();
  const tellFrame = (f) => f.contentWindow?.postMessage({ ctVisible: document.visibilityState === "visible" && frameShown.get(f) !== false }, "*");
  const frameIO = new IntersectionObserver((es) => es.forEach((e) => { frameShown.set(e.target, e.isIntersecting && e.intersectionRatio > 0.15); tellFrame(e.target); }), { threshold: [0, 0.15, 0.5] });
  document.addEventListener("visibilitychange", () => root.querySelectorAll(".ct-view-frame").forEach(tellFrame));
  const roomStreams = new Map(); // ns -> {es, frames:Set}
  function watchRoom(ns, f) {
    let r = roomStreams.get(ns);
    if (!r) { r = { frames: new Set(), es: new EventSource(`/coop/api/room/${encodeURIComponent(ns)}/events`) }; roomStreams.set(ns, r);
      r.es.onmessage = (e) => { const d = JSON.parse(e.data); for (const fr of r.frames) { if (!fr.isConnected) { r.frames.delete(fr); continue; } fr.contentWindow?.postMessage({ ctRoomEvent: ns, data: d }, "*"); } if (!r.frames.size) { r.es.close(); roomStreams.delete(ns); } }; }
    r.frames.add(f);
  }

  // ----- views: sandboxed live pages with the kit preloaded; they grow to fit what they show -----
  const VIEW_VARS = ["--text", "--muted", "--canvas", "--aur1", "--aur2", "--aur3", "--aur4", "--aur-glow", "--ct-tile", "--ct-soft", "--ct-line", "--s1", "--s2", "--s3", "--s4", "--s5", "--s6", "--s7", "--s8"];
  const viewFrames = new Map();
  function mountViews(root) {
    for (const v of root.querySelectorAll(".ct-view:not(.ct-mounted)")) {
      const src = v.querySelector(".ct-view-src")?.content.textContent ?? ""; if (!src.trim()) continue;
      if (!v.offsetParent) continue; // not on screen yet (another exchange is showing): mount when it's shown, so it can measure its room
      v.classList.add("ct-mounted");
      const cs = getComputedStyle(v), vars = VIEW_VARS.map((k) => `${k.replace("--ct-", "--")}:${cs.getPropertyValue(k).trim() || "initial"}`).join(";");
      // how much room the view has so a master board fits one screen: the chat's height below where the view starts
      const lr = log.getBoundingClientRect(), vr = v.getBoundingClientRect(), fr = form.getBoundingClientRect();
      const bottom = Math.min(lr.bottom, fr.top > lr.top ? fr.top : lr.bottom); // the message box floats over the log's bottom edge
      const maxH = Math.max(320, Math.round(bottom - Math.max(lr.top, vr.top) - 10));
      const id = "v" + Math.random().toString(36).slice(2), f = document.createElement("iframe");
      f.setAttribute("sandbox", "allow-scripts"); f.setAttribute("allow", "autoplay; fullscreen"); f.className = "ct-view-frame"; f.title = "Live view";
      f.style.colorScheme = document.documentElement.dataset.theme === "dark" ? "dark" : "light"; // matching schemes keep the frame see-through
      f.srcdoc = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{${vars};color-scheme:${document.documentElement.dataset.theme === "dark" ? "dark" : "light"}}</style><script>window.__VIEW_ID=${JSON.stringify(id)};window.__VIEW_MAX=${maxH};window.__VIEW_HAND=${pref("hand") === "on"};window.__VIEW_DEVICE=${JSON.stringify({ id: DEVICE.id, kind: DEVICE.kind, name: DEVICE.name })};(${kitMain.toString()})();(${vizMain.toString()})((${vizCore.toString()})())<\/script></head><body>${src}</body></html>`;
      viewFrames.set(id, f);
      f.addEventListener("load", () => v.classList.add("ct-view-ready"), { once: true });
      v.append(f); frameIO.observe(f);
    }
  }
  window.addEventListener("message", (e) => {
    const f = e.data && viewFrames.get(e.data.ctView); if (!f || e.source !== f.contentWindow) return;
    if (!f.isConnected) { viewFrames.delete(e.data.ctView); return; }
    if (e.data.ux) { viewEvent(e.data.ctView.slice(1, 7), e.data.ux); return; } // usage from the view: ids, counts, timings only
    if (e.data.sheet != null) { // a sheet inside the view needs room: grow the frame while it is open, then settle back
      f.classList.toggle("ct-sheet-frame", !!e.data.sheet); f.closest(".ct-assistant")?.classList.toggle("ct-sheet-on", !!e.data.sheet);
      if (e.data.sheet) { if (f._h0 == null) f._h0 = f.style.height; f.style.height = Math.round(Math.min(innerHeight * 0.8, 640)) + "px"; setTimeout(() => f.scrollIntoView({ block: "center", behavior: "smooth" }), 60); }
      else if (f._h0 != null) { f.style.height = f._h0; f._h0 = null; }
      return;
    }
    if (e.data.copy != null) { navigator.clipboard?.writeText(String(e.data.copy)).catch(() => {}); return; } // the sandbox can't reach the clipboard itself
    if (e.data.ask != null) { // a reply button inside a view: put the text in the box for you to send (never sends by itself)
      input.value = String(e.data.ask).slice(0, 500); input.oninput?.(); input.focus({ preventScroll: true });
      form.animate?.([{ scale: "1" }, { scale: "1.02" }, { scale: "1" }], { duration: 320, easing: "cubic-bezier(.34,1.56,.64,1)" }); return;
    }
    if (e.data.room) { // kit.room / kit.devices: live state shared by every device showing this view (via the co-op service)
      const { req, op, ns, state, v, reset } = e.data.room, reply = (m) => f.contentWindow?.postMessage({ ctRoom: req, ...m }, "*");
      const safe = String(ns || "").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40) || "room";
      if (op === "watch") { watchRoom(safe, f); return reply({ data: true }); }
      if (op === "presence") { // a view saying "I'm in this game" (heartbeat), with whether it's actually on screen
        const vis = document.visibilityState === "visible" && frameShown.get(f) !== false;
        return coopFetch("room/" + safe + "/presence", { method: "POST", body: JSON.stringify({ kind: DEVICE.kind, role: e.data.room.role, visible: vis, leave: e.data.room.leave }) })
          .then(async (x) => { const j = await x.json().catch(() => ({})); reply(x.ok ? { data: { ...j, visible: vis } } : { error: j.error || "Failed" }); }).catch(() => reply({ error: "Laptop unreachable" }));
      }
      const r = op === "devices" ? coopFetch("presence") : op === "get" ? coopFetch("room/" + safe) : coopFetch("room/" + safe, { method: "POST", body: JSON.stringify({ state, v, reset }) });
      r.then(async (x) => { const j = await x.json().catch(() => ({})); reply(x.ok ? { data: j } : { error: j.error || "Failed", status: x.status, data: j }); }).catch(() => reply({ error: "Laptop unreachable" }));
      return;
    }
    if (e.data.store) { // kit.store: the sealed view asks the page to read or save its small JSON namespace on this laptop
      const { req, op, ns, key, value } = e.data.store, reply = (m) => f.contentWindow?.postMessage({ ctStore: req, ...m }, "*");
      const r = op === "get" ? fetch(`/local/store?ns=${encodeURIComponent(ns)}`, { cache: "no-store" })
        : fetch("/local/store", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ns, op, key, value }) });
      r.then(async (x) => { const j = await x.json().catch(() => ({})); reply(x.ok ? { data: j.data ?? {} } : { error: j.error || "Save failed" }); }).catch(() => reply({ error: "Laptop unreachable" }));
      return;
    }
    if (!e.data.h) return;
    if (f._h0 != null) { f._h0 = `${Math.min(12000, Math.max(40, e.data.h))}px`; return; } // a sheet is open: keep its room, settle to the new height on close
    f.style.height = `${Math.min(12000, Math.max(40, e.data.h))}px`; f.closest(".ct-view")?.classList.add("ct-view-ready"); f.closest(".ct-view")?.classList.toggle("ct-view-slim", e.data.h <= 52); refit(120);
  });

  // ----- data widgets: live calculator, chart/diagram tooltips, sandboxed code runs -----
  log.addEventListener("input", (e) => { const w = e.target.closest?.(".ct-calc"); if (w) calcRows(w); });
  let tipTimer = 0;
  const showTip = (e) => {
    const mark = e.target.closest?.("[data-tip]"), w = mark?.closest(".ct-chart, .ct-diagram"); if (!mark || !w) return;
    let tip = w.querySelector(":scope > .ct-tip"); if (!tip) { tip = el("span", "ct-tip"); w.append(tip); }
    const wr = w.getBoundingClientRect();
    tip.textContent = mark.dataset.tip; tip.hidden = false;
    const tx = Math.min(Math.max(8, e.clientX - wr.left), wr.width - 8);
    tip.style.left = `${tx}px`; tip.style.top = `${Math.max(4, e.clientY - wr.top - 12)}px`;
    tip.style.setProperty("--shift", tx < wr.width * 0.25 ? "0%" : tx > wr.width * 0.75 ? "-100%" : "-50%");
    w.querySelectorAll(".ct-on").forEach((n) => n.classList.remove("ct-on")); mark.classList.add("ct-on");
    const cross = w.querySelector(".ct-cross");
    if (cross) { if (mark.dataset.x) { cross.setAttribute("x1", mark.dataset.x); cross.setAttribute("x2", mark.dataset.x); cross.hidden = false; } else cross.hidden = true; }
    clearTimeout(tipTimer); if (e.pointerType !== "mouse") tipTimer = setTimeout(() => hideTip(w), 2600);
  };
  const hideTip = (w) => { if (!w) return; const tip = w.querySelector(":scope > .ct-tip"); if (tip) tip.hidden = true; w.querySelectorAll(".ct-on").forEach((n) => n.classList.remove("ct-on")); const c = w.querySelector(".ct-cross"); if (c) c.hidden = true; };
  log.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") showTip(e); });
  log.addEventListener("pointerdown", showTip);
  log.addEventListener("pointerout", (e) => { const w = e.target.closest?.(".ct-chart, .ct-diagram"); if (w && e.pointerType === "mouse" && !w.contains(e.relatedTarget)) hideTip(w); });
  // Code runs in a sealed iframe: scripts only, no same-origin, so it can't touch the site, cookies or your data.
  const runs = new Map();
  window.addEventListener("message", (e) => {
    const r = e.data && runs.get(e.data.ctRun); if (!r || e.source !== r.frame.contentWindow) return;
    if (e.data.t === "done") { r.finish(); return; }
    const line = el("div", "ct-run-line" + (e.data.t === "err" ? " ct-run-err" : e.data.t === "ret" ? " ct-run-ret" : ""), e.data.a); r.out.append(line);
  });
  log.addEventListener("click", (e) => {
    const lbl = e.target.closest(".ct-run-bar > span"); if (lbl) { lbl.closest(".ct-run").classList.toggle("ct-live"); return; } // tap the label to show/hide the code
    const go = e.target.closest(".ct-run-go"); if (!go) return;
    const w = go.closest(".ct-run"), code = w.querySelector(".ct-run-code").textContent, out = w.querySelector(".ct-run-out"), kind = w.dataset.kind;
    w.querySelectorAll("iframe").forEach((f) => f.remove()); runs.forEach((r, k) => { if (r.w === w) { r.finish(true); runs.delete(k); } });
    out.hidden = false; out.replaceChildren(); w.classList.add("ct-running");
    if (kind === "html") w.classList.add("ct-live"); // the live view takes the room; the code folds away
    const id = "r" + Math.random().toString(36).slice(2), frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts"); frame.className = kind === "html" ? "ct-run-view" : "ct-run-hidden"; frame.title = "Sandboxed run";
    const hook = `<script>(()=>{const s=(t,a)=>parent.postMessage({ctRun:${JSON.stringify(id)},t,a:a.map(x=>{try{return typeof x==="string"?x:JSON.stringify(x,null,1)}catch{return String(x)}}).join(" ")},"*");console.log=(...a)=>s("log",a);console.info=console.log;console.warn=(...a)=>s("log",a);console.error=(...a)=>s("err",a);addEventListener("error",ev=>s("err",[ev.message]));window.__done=()=>s("done",[]);})()<\/script>`;
    const safe = code.replace(/<\/script/gi, "<\\/script");
    frame.srcdoc = kind === "html" ? hook + code + `<script>setTimeout(()=>__done(),1500)<\/script>` : `${hook}<script type="module">try{const __r=await (async()=>{${safe}\n})();if(__r!==undefined)parent.postMessage({ctRun:${JSON.stringify(id)},t:"ret",a:"→ "+(typeof __r==="string"?__r:JSON.stringify(__r))},"*")}catch(e){console.error(String(e))}finally{__done()}<\/script>`;
    const started = performance.now();
    const r = { w, out, frame, finish: (silent) => { if (r.done) return; r.done = true; clearTimeout(r.timer); w.classList.remove("ct-running"); if (kind !== "html") frame.remove(); runs.delete(id);
      if (!silent) { if (!out.children.length && kind !== "html") out.append(el("div", "ct-run-line ct-run-dim", "(no output)")); if (kind !== "html") out.append(el("div", "ct-run-line ct-run-dim", `${Math.round(performance.now() - started)} ms`)); } } };
    r.timer = setTimeout(() => { out.append(el("div", "ct-run-line ct-run-err", "Stopped after 5 s.")); frame.remove(); r.finish(true); }, 5000);
    runs.set(id, r); (kind === "html" ? out : w).append(frame);
  });

  // ----- your message, tucked away: pull down past the top (or scroll up past it) to bring it back -----
  const unfold = (t) => { if (!t?.el.classList.contains("ct-folded")) return; t.el.classList.remove("ct-folded"); t.el.style.transform = ""; try { navigator.vibrate?.(6); } catch {} refit(450); };
  let pull = null;
  // Copy stays out of sight until you tap the reply.
  log.addEventListener("click", (e) => { if (e.target.closest("a,button,summary,input,textarea,select,[role=button]")) return; const t = e.target.closest(".ct-turn"), bub = e.target.closest(".ct-assistant"); log.querySelectorAll(".ct-turn.ct-show-copy").forEach((n) => { if (n !== t || !bub) n.classList.remove("ct-show-copy"); }); if (t && bub) t.classList.toggle("ct-show-copy"); });
  log.addEventListener("touchstart", (e) => { const t = turns[view]; pull = t?.el.classList.contains("ct-folded") && log.scrollTop <= 0 && e.touches.length === 1 ? { y: e.touches[0].clientY, x: e.touches[0].clientX, t, d: 0 } : null; }, { passive: true });
  log.addEventListener("touchmove", (e) => {
    if (!pull) return; const p = e.touches[0], dy = p.clientY - pull.y, dx = Math.abs(p.clientX - pull.x);
    if (dx > Math.abs(dy) || dy <= 0 || log.scrollTop > 0) { pull.t.el.style.transform = ""; pull.d = 0; return; }
    pull.d = dy; pull.t.el.style.transition = "none"; pull.t.el.style.transform = `translateY(${Math.min(70, dy * 0.35)}px)`; pull.t.el.classList.toggle("ct-pull-ready", dy > 90);
  }, { passive: true });
  log.addEventListener("touchend", () => {
    if (!pull) return; const t = pull.t; t.el.style.transition = ""; t.el.style.transform = ""; t.el.classList.remove("ct-pull-ready");
    if (pull.d > 90) unfold(t); pull = null;
  });
  let wheelUp = 0, wheelT = 0;
  log.addEventListener("wheel", (e) => { const t = turns[view]; if (!t?.el.classList.contains("ct-folded") || log.scrollTop > 0 || e.deltaY >= 0) { wheelUp = 0; return; } wheelUp -= e.deltaY; clearTimeout(wheelT); wheelT = setTimeout(() => (wheelUp = 0), 400); if (wheelUp > 160) { wheelUp = 0; unfold(t); } }, { passive: true });

  // A small burst of dots when a progress ring completes.
  function burst(anchor) {
    if (reduceMotion()) return;
    for (let k = 0; k < 12; k++) { const d = el("span", "ct-burst"); d.style.setProperty("--a", `${k * 30}deg`); d.style.setProperty("--d", `${26 + (k % 3) * 8}px`); anchor.append(d); setTimeout(() => d.remove(), 800); }
    anchor.animate([{ transform: "scale(1)" }, { transform: "scale(1.15)" }, { transform: "scale(1)" }], { duration: 500, easing: "cubic-bezier(.34,1.56,.64,1)" });
  }
  // Compare: press and hold anywhere on it to peek at "before" (like Photos), release to return.
  let peekTimer = null, peekW = null;
  log.addEventListener("pointerdown", (e) => {
    const w = e.target.closest(".ct-compare"); if (!w || e.target.closest(".ct-cmp-switch")) return;
    peekTimer = setTimeout(() => { peekW = w; w.classList.add("ct-peek"); tick(); }, 220);
  });
  const endPeek = () => { clearTimeout(peekTimer); if (peekW) { peekW.classList.remove("ct-peek"); peekW = null; } };
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) log.addEventListener(ev, endPeek);
  addEventListener("resize", () => placeTabIndicators(log));

  // Taps inside replies: choices send, Copy copies, long items/code/your long messages expand.
  log.addEventListener("click", async (e) => {
    const choice = e.target.closest(".ct-choice");
    if (choice) { const row = [...choice.parentNode.querySelectorAll(":scope > .ct-choice")]; uxEvent("a", "choice", row.indexOf(choice), row.length); }
    // This explicit owner action authorizes bounded queued work, using the current shared plan.
    if (choice && chat === "together" && choice.dataset.send === "Send to Development") {
      sendToDevelopment(choice);
      return;
    }
    const handoff = choice && chat === "together" && /^Hand off to (Claude|Codex)$/.exec(choice.dataset.send);
    if (handoff) {
      if (running || following) return toast?.("Wait for this round to finish first.");
      return sendToDevelopment(choice, handoff[1].toLowerCase());
    }
    if (choice) { if (running || following) return toast?.(`${who()} is still working.`); input.value = choice.dataset.send; input.oninput(); form.requestSubmit(); return; }
    const copy = e.target.closest(".ct-copy");
    if (copy) { try { await navigator.clipboard.writeText(copy.closest(".ct-code").querySelector("pre").textContent); copy.textContent = "Copied"; } catch { copy.textContent = "Can't copy"; } setTimeout(() => (copy.textContent = "Copy"), 1500); return; }
    const more = e.target.closest(".ct-code-more");
    if (more) { const c = more.closest(".ct-code"); c.classList.toggle("ct-expanded"); more.textContent = c.classList.contains("ct-expanded") ? "Show less" : `Show all ${c.querySelector("pre").textContent.split("\n").length} lines`; return; }
    const tabBtn = e.target.closest(".ct-tab-btn");
    if (tabBtn) { selectTab(tabBtn); return; }
    // Stats: flip a tile over (or give it a squish if it has nothing on the back).
    const stat = e.target.closest(".ct-stat");
    if (stat) { if (stat.classList.contains("ct-flippable")) stat.classList.toggle("ct-flipped"); else if (!reduceMotion()) stat.animate([{ transform: "scale(1)" }, { transform: "scale(.94)" }, { transform: "scale(1.03)" }, { transform: "scale(1)" }], { duration: 420, easing: "ease-out" }); tick(); return; }
    // Compare: the switch flips every row between before and now.
    const side = e.target.closest(".ct-cmp-switch button");
    if (side) { setSide(side.closest(".ct-compare"), side.dataset.side); tick(); return; }
    // Progress: the summary springs the list open/closed instead of snapping.
    const progSum = e.target.closest(".ct-progress > summary");
    if (progSum) { e.preventDefault(); const d = progSum.parentElement; springHeight(d, () => { d.open = !d.open; }); tick(); return; }
    const progItem = e.target.closest(".ct-prog-list li");
    if (progItem) {
      progItem.classList.toggle("ct-done"); tick();
      const w = progItem.closest(".ct-progress"), items = [...w.querySelectorAll(".ct-prog-list li")], done = items.filter((x) => x.classList.contains("ct-done"));
      const all = done.length === items.length, next = items.find((x) => !x.classList.contains("ct-done"));
      w.querySelector(".ct-prog-label").textContent = all ? "All done" : `${done.length} of ${items.length} done`;
      w.querySelector(".ct-prog-next").textContent = next ? `next: ${next.textContent.trim()}` : "nothing left";
      const ring = w.querySelector(".ct-ring"); ring.style.setProperty("--p", (done.length / items.length).toFixed(3)); ring.querySelector("b").textContent = `${done.length}/${items.length}`;
      if (all && !w.hasAttribute("data-complete")) { w.setAttribute("data-complete", ""); burst(ring); } else if (!all) w.removeAttribute("data-complete");
      return;
    }
    const person = e.target.closest(".ct-person");
    if (person) { const w = person.closest(".ct-people"); const was = person.classList.contains("ct-open"); w.querySelectorAll(".ct-person.ct-open").forEach((p) => p.classList.remove("ct-open")); if (!was) { person.classList.add("ct-open"); const note = person.querySelector(".ct-person-note"); if (note) decodeIn(note, false); } tick(); return; }
    const stRow = e.target.closest(".ct-st");
    if (stRow && !e.target.closest("a")) { springHeight(stRow, () => stRow.classList.toggle("ct-expanded")); const det = stRow.querySelector(".ct-st-detail"); if (det && stRow.classList.contains("ct-expanded")) decodeIn(det, false); tick(); return; }
    const leadEl = e.target.closest(".ct-lead-clamp");
    if (leadEl && !e.target.closest("a")) { leadEl.classList.toggle("ct-expanded"); const tt = turns[view]; if (tt) tt.userOpened = leadEl.classList.contains("ct-expanded"); return; }
    const bub = e.target.closest(".ct-user.ct-brief");
    if (bub && bub.dataset.brief && !e.target.closest("a, .ct-user-file") && !getSelection()?.toString()) {
      const body = bub.querySelector(".ct-text"), open = !bub.classList.contains("ct-full");
      bub.classList.toggle("ct-full", open);
      scrambleTo(body, open ? bub.dataset.full : bub.dataset.brief);
      const tt = turns[view]; if (tt) tt.userOpened = open; tick(); return;
    }
    const clamp = e.target.closest(".ct-clamp, .ct-user.ct-long");
    if (clamp && !e.target.closest("a")) clamp.classList.toggle("ct-expanded");
  });

  async function sendToDevelopment(button, requestedAgent = null) {
    if (running || following) return toast?.("Wait for this round to finish first.");
    if (!sessionId) return toast?.("Run a planning round before sending to Development.");
    button.disabled = true; handoffUI?.setRoom(sessionId);
    try { await handoffUI?.send({ requestedAgent }); }
    catch (e) { toast?.(e.message); }
    finally { button.disabled = false; }
  }

  // Together's start screen: who's in the room, what they do, and a few ways to begin.
  function togetherWelcome() {
    const w = el("div", "ct-tw"), trio = el("div", "ct-tw-trio");
    for (const [id, label] of [["you", "You"], ["codex", "Codex"], ["claude", "Claude"]]) {
      const p = el("div", `ct-tw-who ct-v-${id}`), ico = el("span", "ct-tw-ico");
      ico.innerHTML = id === "you" ? '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c1.2-3.4 3.9-5 7-5s5.8 1.6 7 5"/></svg>' : dockIcon(id);
      p.append(ico, el("span", "", label)); trio.append(p);
      if (id !== "claude") trio.append(el("span", "ct-tw-link"));
    }
    const facts = el("div", "ct-tw-facts");
    for (const [k, v] of [["Research", "code, notes, connectors, web"], ["Challenge", "each reads and tests the other"], ["Plan", "one shared PLAN.md, then hand off"]]) { const f = el("div", "ct-tw-fact"); f.append(el("strong", "", k), el("span", "", v)); facts.append(f); }
    const starts = el("div", "ct-choices ct-tw-starts");
    for (const [label, text] of [["Plan a new feature", "Plan a new feature for Desktop: "], ["Challenge my idea", "Challenge this idea before I build it: "], ["What should I fix first?", "Look at my Desktop repo and notes. What should I fix or finish first, and why?"]]) {
      const b = el("button", "ct-choice", label); b.type = "button";
      b.onclick = (e) => { e.stopPropagation(); input.value = text; input.oninput(); input.focus(); if (!text.endsWith(": ")) form.requestSubmit(); };
      starts.append(b);
    }
    w.append(trio, el("p", "ct-tw-line", "Bring an idea. Codex and Claude research it, push back on each other, and build a plan you can hand off."), facts, starts);
    return w;
  }
  // Start screen for a single agent: its mark, one line, and a few ways to begin.
  function soloWelcome() {
    const id = chat === "local" ? "local" : chat === "codex" ? "codex" : "claude", w = el("div", `ct-tw ct-solo ct-v-${id}`), ico = el("span", "ct-tw-ico ct-solo-ico");
    ico.innerHTML = dockIcon(id);
    const starts = el("div", "ct-choices ct-tw-starts");
    const suggestions = chat === "local"
      ? [["Explore an idea", "Help me think through this idea: "], ["Draft a message", "Help me draft a message: "], ["Explain something", "Explain: "]]
      : [["What's next?", "Look at my Desktop notes and repo. What should I work on next?"], ["Review my changes", "Review my latest uncommitted changes for bugs."], ["Explain something", "Explain: "]];
    for (const [label, text] of suggestions) {
      const b = el("button", "ct-choice", label); b.type = "button";
      b.onclick = (e) => { e.stopPropagation(); input.value = text; input.oninput(); input.focus(); if (!text.endsWith(": ")) form.requestSubmit(); };
      starts.append(b);
    }
    w.append(ico, el("h2", "ct-solo-name", who()), el("p", "ct-tw-line", chat === "local" ? "Think through an idea, draft something, or ask a question. Local AI works with the text you share here." : "Ask anything about your Desktop, code or notes."), starts);
    return w;
  }
  const empty = () => { turns = []; view = -1; paintPager(); log.replaceChildren(chat === "together" ? togetherWelcome() : soloWelcome()); };

  function setBusy(on) {
    form.classList.toggle("ct-working", on); setTimeout(() => paintQuick(), 0);
    showHint(on ? "" : HINTS[0]);
    send.classList.toggle("ct-busy", on); send.setAttribute("aria-label", on ? "Stop" : "Send"); send.title = on ? "Stop" : "Send";
    send.innerHTML = on ? STOP_ICON : SEND_ICON;
  }

  // The TV (tv-mode.mjs) is never typed on, so it must notice turns started on other devices by itself:
  // recheck the open conversation every 1.5s while idle (an unchanged transcript is a cheap no-op).
  const tvOn = () => !!document.documentElement.dataset.tv;
  setInterval(() => { if (tvOn() && active && !running && !following && sessionId && !document.hidden) loadHistory(sessionId); }, 1500);
  // Rebuild the conversation from the laptop's transcript (survives refreshes and works across devices).
  function loadHistory(id) {
    if (historyFlight) return historyFlight;
    const epoch = generation;
    historyController = new AbortController();
    connRetry.disabled = true;
    historyFlight = loadHistoryNow(id, epoch, historyController.signal).finally(() => {
      historyFlight = null; historyController = null;
      if (epoch === generation) connRetry.disabled = false;
    });
    return historyFlight;
  }
  async function loadHistoryNow(id, epoch, signal) {
    clearTimeout(poll); poll = null;
    handoffUI?.setRoom(id);
    if (active) handoffUI?.refresh();
    if (!id) { lastSig = ""; following = false; return empty(); }
    if (!turns.length && !log.children.length) log.replaceChildren(el("p", "ct-hint ct-hint-dots"));   // calm dots, never a blank pane
    try {
      const { messages = [], running: stillRunning, steps: roundSteps, planPath: savedPlan } = await readChatHistory(`${api()}/history?id=${encodeURIComponent(id)}`, { signal });
      if (epoch !== generation || id !== sessionId || running) return;
      if (savedPlan) planPath = savedPlan;
      connOk();
      following = !!stillRunning;
      if (!following) followRunId = null;
      setBusy(following);
      if (recoveryPreview) {
        const lastUser = messages.map(m => m.role).lastIndexOf('user');
        const savedText = messages.slice(lastUser + 1).filter(m => m.role === 'assistant').map(m => m.text || '').join('\n\n');
        const savedPrompt = messages.filter(m => m.role === 'user').length > recoveryPreview.priorUsers && messages[lastUser]?.text === recoveryPreview.prompt;
        // The transcript may lag the stream. Keep the partial answer until it catches up.
        if (!savedPrompt || savedText.length < recoveryPreview.text.length) {
          if (stillRunning) {
            paintWork(recoveryPreview.turn, true);
            poll = setTimeout(() => loadHistory(id), tvOn() ? 1500 : 3000);
          } else {
            recoveryPreview.turn.connectionNote?.remove();
            if (!savedPrompt && !input.value) { input.value = recoveryPreview.prompt; input.oninput(); }
            addError(recoveryPreview.turn, savedPrompt ? 'The reply was interrupted. Received output is kept here.' : "Delivery couldn't be confirmed. Your message is still in the box.");
            paintWork(recoveryPreview.turn, false); endPond(recoveryPreview.turn);
            recoveryPreview = null;
          }
          return;
        }
      }
      recoveryPreview = null;
      const sig = `${id}:${messages.length}:${messages.at(-1)?.text?.length ?? 0}:${stillRunning}`;
      if (sig === lastSig && log.children.length) { if (stillRunning && !poll) poll = setTimeout(() => loadHistory(id), tvOn() ? 1500 : 3000); return; }
      const firstLoad = !turns.length, savedPos = pref("pos." + id);
      const wasLatest = view < 0 || view >= turns.length - 1, keep = view, follow = nearBottom();
      lastSig = sig;
      log.classList.add("ct-instant");
      if (firstLoad) { log.classList.remove("ct-settle"); void log.offsetWidth; log.classList.add("ct-settle"); }   // ease the loaded chat in
      log.replaceChildren(); turns = [];
      let t = null;
      const finish = () => { if (t) { setAnswer(t, t.notes); t.notes = ""; paintWork(t, false); } };
      for (const m of messages) {
        if (m.role === "user") { finish(); t = makeTurn(m.text); continue; }
        if (!t) t = makeTurn(null);
        if (m.role === "tool") { sendNow(t, t.notes, true); t.notes = ""; addTool(t, m.name, m.input); }
        else t.notes = t.notes ? `${t.notes}\n\n${m.text}` : m.text;
      }
      finish();
      turns.forEach((x) => { x.seenOnce = true; });
      if (!messages.length) log.append(el("p", "ct-hint", "Continuing this conversation."));
      const restoreTo = firstLoad && savedPos && savedPos !== "latest" && Number(savedPos) < turns.length ? Number(savedPos) : null;
      if (turns.length) showTurn(restoreTo ?? (wasLatest ? turns.length - 1 : keep));
      if (stillRunning) {
        const lt = lastTurn();
        lt.status = `${who()} is still working…`; paintWork(lt, true);
        attachPond(lt, lt.steps); if (roundSteps) lt.pond?.setSteps?.(roundSteps);
        const lastUser = messages.map((m) => m.role).lastIndexOf("user");
        const todo = messages.slice(lastUser + 1).filter((m) => m.role === "tool" && m.name === "TodoWrite").at(-1);
        if (todo) lt.pond?.setTodos(todo.input?.todos, true);
        setBusy(true);
        poll = setTimeout(() => loadHistory(id), tvOn() ? 1500 : 3000);
        if (wasLatest) scroll(follow);
      } else { setBusy(false); paintQuick(); if (livePond) { const lt = turns.at(-1); if (lt) { lt.pond = livePond.pond; lt.el.insertBefore(lt.pond.el, lt.answer); endPond(lt); } else livePond = null; } }
      requestAnimationFrame(() => requestAnimationFrame(() => log.classList.remove("ct-instant")));
    } catch (err) {
      if (epoch !== generation || id !== sessionId || running || signal.aborted) return;
      // Keep whatever is already on screen; explain the problem and try again on our own.
      if (!turns.length) log.replaceChildren(el("p", "ct-hint ct-hint-dots"));
      connProblem(err, () => loadHistory(id));
    }
  }

  async function loadSessions() {
    const epoch = generation;
    try {
      const r = await fetch(`${api()}/sessions`, { cache: "no-store" });
      const { sessions = [] } = await r.json();
      if (epoch !== generation) return;
      knownSessions = sessions;
      const sig = JSON.stringify([sessionId, sessions.map((x) => [x.id, x.title, x.running, x.updatedAt])]);
      if (sig === convoSig && convoList.children.length) { paintTitle(); return; }
      convoSig = sig;
      convoList.replaceChildren();
      const when = (d) => { const t = new Date(d); return t.toDateString() === new Date().toDateString() ? t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : t.toLocaleDateString([], { month: "short", day: "numeric" }); };
      const item = (s) => {
        const rowEl = el("div", "ct-convo-row"); rowEl.setAttribute("role", "listitem"); rowEl.dataset.title = s.title;
        const b = el("button", "ct-convo"); b.type = "button";
        if (s.id === sessionId) b.setAttribute("aria-current", "true");
        const titleEl = el("span", "ct-convo-title", s.title);
        b.append(titleEl, el("span", "ct-convo-meta", `${s.running ? "● working · " : ""}${when(s.updatedAt)}`));
        b.onclick = () => { openPanel(false); if (s.id !== sessionId) onSession(s.id); else { setTab(chat); if (!running) loadHistory(sessionId); } };
        const edit = el("button", "ct-convo-edit", "✎"); edit.type = "button"; edit.setAttribute("aria-label", `Rename “${s.title}”`); edit.title = "Rename";
        edit.onclick = (e) => {
          e.stopPropagation();
          const field = el("input", "ct-convo-rename"); field.value = s.title; field.maxLength = 80; field.setAttribute("aria-label", "New name");
          rowEl.classList.add("ct-renaming"); b.replaceChild(field, titleEl); field.focus(); field.select();
          let done = false;
          const finish = async (save) => {
            if (done) return; done = true; rowEl.classList.remove("ct-renaming");
            const name = field.value.trim();
            if (!save || !name || name === s.title) { b.replaceChild(titleEl, field); return; }
            titleEl.textContent = name; b.replaceChild(titleEl, field); rowEl.dataset.title = name;
            const r = await post(`${api()}/rename`, { id: s.id, title: name }).catch(() => null);
            if (!r?.ok) { titleEl.textContent = s.title; rowEl.dataset.title = s.title; toast?.("Couldn't rename that one."); return; }
            s.title = name; if (s.id === sessionId) paintTitle(); loadSessions();
          };
          field.onkeydown = (ev) => { ev.stopPropagation(); if (ev.key === "Enter") { ev.preventDefault(); finish(true); } else if (ev.key === "Escape") { ev.preventDefault(); finish(false); } };
          field.onclick = (ev) => ev.stopPropagation();
          field.onblur = () => finish(true);
        };
        rowEl.append(b, edit);
        return rowEl;
      };
      const mine = sessions.filter((s) => !s.external), older = sessions.filter((s) => s.external);
      // Grouped: working now, today, yesterday, earlier.
      const day = (d) => { const t = new Date(d), n = new Date(); const diff = Math.floor((new Date(n.toDateString()) - new Date(t.toDateString())) / 864e5); return diff <= 0 ? "Today" : diff === 1 ? "Yesterday" : "Earlier"; };
      let lastGroup = "";
      for (const s of [...mine.filter((x) => x.running), ...mine.filter((x) => !x.running)]) {
        const g = s.running ? "Working now" : day(s.updatedAt);
        if (g !== lastGroup) { convoList.append(el("p", "ct-convo-group", g)); lastGroup = g; }
        convoList.append(item(s));
      }
      if (older.length) {
        const box = el("details", "ct-convo-others"), sum = el("summary", "", `Other chats (${older.length})`);
        box.append(sum); for (const s of older) box.append(item(s));
        if (older.some((s) => s.id === sessionId)) box.open = true;
        convoList.append(box);
      }
      convoSearch.hidden = sessions.length <= 6; panel.classList.toggle("ct-has-search", !convoSearch.hidden);
      if (!sessions.length) convoList.append(el("p", "ct-convo-group", "No conversations yet."));
      filterConvos();
      const selected = sessions.find((s) => s.id === sessionId);
      if (selected?.cwd && !running) { cwdInput.value = selected.cwd; chatPref('cwd', selected.cwd); paintSettings(); }
      paintTitle();
    } catch {}
  }
  newChat.onclick = () => { openPanel(false); onNew(); };

  // A short hash of the last message sent, only to tell a resend from a new message (the text itself is never kept).
  let lastPromptKey = "";
  const promptKey = (p) => { let h = 2166136261; for (const ch of String(p ?? "")) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return String(h >>> 0); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const keepKeyboard = document.activeElement === input || Date.now() < focusHeldUntil;
    const turnGeneration = generation;
    if (following) { uxEvent("a", "stop"); post(`${api()}/stop`, sessionId ? { sessionId } : { runId: followRunId }); return; }
    if (running) { uxEvent("a", "stop"); if (running.runId || sessionId) post(`${api()}/stop`, running.runId ? { runId: running.runId } : { sessionId }); controller?.abort(); return; }
    const typed = input.value.trim();
    if (!typed && !attachments.length) { if (!reduceMotion()) { form.classList.remove("ct-shake"); void form.offsetWidth; form.classList.add("ct-shake"); } input.focus(); return; }
    if (typed && !reduceMotion()) {
      const ghost = el("div", "ct-ghost", typed.length > 140 ? typed.slice(0, 140) + "…" : typed);
      field.append(ghost); setTimeout(() => ghost.remove(), 600);
      send.classList.remove("ct-pulse"); void send.offsetWidth; send.classList.add("ct-pulse");
    }
    let prompt = typed; const attachCount = attachments.length;
    if (attachments.length) {
      let paths;
      send.disabled = true;
      try { paths = await uploadAll(); } catch (err) { if (turnGeneration === generation) toast?.(err.message); return; } finally { send.disabled = false; }
      if (turnGeneration !== generation) return;
      prompt = `${typed || "Take a look at the attached file(s)."}\n\nAttached files (on this laptop):\n${paths.map((p) => "- " + p).join("\n")}`;
      attachments.forEach((a) => a.url && URL.revokeObjectURL(a.url)); attachments = []; paintTray();
    }
    log.querySelector(".ct-empty, .ct-hint, .ct-tw")?.remove();
    pagerUse.decay();
    const priorUsers = log.querySelectorAll('.ct-user').length;
    const t = makeTurn(prompt);
    showTurn(turns.length - 1, turns.length > 1 ? 1 : 0);
    input.value = ""; input.oninput(); openPanel(false); form.classList.remove("ct-tools-open");
    if (keepKeyboard) input.focus({ preventScroll: true });   // sending keeps the keyboard up
    attachPond(t, 0); paintWork(t, true);
    const buzz = (p) => { try { navigator.vibrate?.(p); } catch {} };
    const receipt = (txt, cls) => { if (!t.receipt) return; t.receipt.hidden = false; t.receipt.textContent = txt; t.receipt.className = "ct-receipt " + (cls || ""); };
    receipt("", "ct-r-sending"); buzz(8);
    t.startedAt = performance.now();
    // Usage: one record per turn (timings, how it ended, files, whether it resends the last message). Never the text.
    const ux = { first: -1, end: "done", files: attachCount, again: lastPromptKey === promptKey(prompt) ? 1 : 0 }; lastPromptKey = promptKey(prompt);
    const clock = setInterval(() => paintWork(t, true), 1000);
    let current = "", frame = 0, reconnectAfter = false, shown = 0, seen = false;
    const toolIds = new Map();
    const markSeen = () => { if (!seen) { seen = true; ux.first = performance.now() - t.startedAt; receipt("", "ct-r-seen"); } };
    running = {}; setBusy(true);
    const runController = new AbortController(); controller = runController;
    let recovering = false, receivedFinal = false, recoveryTask = null;
    const detach = (reason) => {
      if (receivedFinal || runController.signal.aborted) return;
      recovering = true;
      uxEvent("a", "reconnect", chat, matchMedia("(max-width:650px)").matches ? "phone" : "wide", document.hidden ? "hidden" : "visible", reason);
      runController.abort(); // detach this viewer; the laptop's assistant continues
    };
    running.recover = detach; running.lastEventAt = Date.now();
    const headerTimer = setTimeout(() => detach("headers"), 45000);
    // Text flows in at an even pace (faster when there's a backlog) instead of arriving in jumps.
    // Scrambled letters type in at a steady pace; the descramble runs once the whole reply is in.
    let lastPaint = 0, cleared = 0; const typedWaiters = [];
    const paint = () => {
      frame = 0; const follow = nearBottom(), now = performance.now();
      const dt = lastPaint ? Math.min(100, now - lastPaint) : 16; lastPaint = now;
      shown = reduceMotion() ? current.length : Math.min(current.length, shown + (dt / 1000) * SCRAMBLE_CPS);
      setAnswer(t, current.slice(0, Math.floor(shown)));
      // The descramble trails the newest letters; markdown makes the rendered text a bit shorter, so stay well behind.
      if (shown > TRAIL) cleared = Math.min(cleared + (dt / 1000) * DESCRAMBLE_CPS, t.answerText.textContent.length - TRAIL / 2);
      if (!reduceMotion()) scrambleRendered(t.answerText, cleared);
      scroll(follow);
      if (shown < current.length) frame = requestAnimationFrame(paint);
      else { lastPaint = 0; typedWaiters.splice(0).forEach((f) => f()); }
    };
    const typedOut = () => new Promise((done) => {
      if (reduceMotion() || shown >= current.length) return done();
      typedWaiters.push(done); if (!frame) frame = requestAnimationFrame(paint);
      setTimeout(done, 30000);
    });
    const flush = () => { const was = frame; if (frame) cancelAnimationFrame(frame); frame = 0; if (current && (shown < current.length || was)) { shown = current.length; setAnswer(t, current); } };
    try {
      const r = await fetch(api(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt, sessionId, ...(chat === 'local' ? {} : { mode: modeSelect.value, cwd: cwdInput.value.trim() }), ...(chat === 'together' ? { requestId: crypto.randomUUID() } : {}) }), signal: runController.signal });
      if (turnGeneration !== generation) return;
      if (r.status === 409) {
        ux.end = "busy"; uxEvent("t", ux.first, performance.now() - t.startedAt, ux.end, ux.files, ux.again);
        input.value = prompt; input.oninput();
        reconnectAfter = true;
        toast?.(`${who()} is still working on this conversation. Your message is still in the box.`);
        return;
      }
      if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error ?? `${who()} is unavailable.`), { status: r.status });
      clearTimeout(headerTimer);
      connOk();
      await consumeChatStream(r, { signal: runController.signal, onEvent(ev) {
          running.lastEventAt = Date.now();
          if (turnGeneration !== generation) return;
          if (ev.type === "local_run") {
            running.runId = ev.runId; recoveryTask = ev.taskId || ev.runId; receipt("", "ct-r-delivered");
            if (chat === 'codex' && MODES.some(mode => mode[0] === ev.mode)) { modeSelect.value = ev.mode; chatPref('mode', ev.mode); pref(chat + '.mode', ev.mode); paintSettings(); }
            if (ev.cwd) { cwdInput.value = ev.cwd; chatPref('cwd', ev.cwd); paintSettings(); }
            if (ev.taskId) root.dataset.taskId = ev.taskId;
          }
          else if (ev.type === "system" && ev.session_id) { if (sessionId !== ev.session_id) { sessionId = ev.session_id; handoffUI?.setRoom(sessionId); onIdentity(sessionId); loadSessions(); } }
          else if (ev.type === "stream_event" && ev.event?.type === "content_block_delta" && ev.event.delta?.type === "text_delta") {
            markSeen(); closeStep(t); current += ev.event.delta.text; t.answer.classList.add("ct-streaming");
            if (!frame) frame = requestAnimationFrame(paint);
          } else if (ev.type === "assistant") {
            for (const block of ev.message?.content ?? []) if (block.type === "tool_use") {
              // Text before a tool call is narration: it moves into the collapsed "work" row.
              markSeen(); flush(); sendNow(t, current); current = ""; shown = 0; cleared = 0; t.answer.classList.remove("ct-streaming"); setAnswer(t, "");
              addTool(t, block.name, block.input, true); t.status = STEP_STATUS[block.name] ?? `Running ${block.name}…`; paintWork(t, true);
              t.pond?.hopTo(t.steps, block.name);
              toolIds.set(block.id, { name: block.name, input: block.input });
              if (block.name === "TodoWrite") t.pond?.setTodos(block.input?.todos);
              else {
                const what = stepDetail(block.name, block.input ?? {});
                const label = block.name === "Bash" && block.input?.description ? block.input.description : `${(STEP_KIND[block.name] ?? [block.name])[0]}${what ? " " + what : ""}`;
                t.pond?.stepStart(block.id, label);
              }
            }
          } else if (ev.type === "user") {
            // Step results: a failure becomes a red bug; the next success of that kind of step eats it.
            for (const b of ev.message?.content ?? []) if (b.type === "tool_result") {
              const tool = toolIds.get(b.tool_use_id); if (!tool) continue;
              if (b.is_error) t.pond?.stepEnd(b.tool_use_id, false, tool.name);
              else { t.pond?.stepEnd(b.tool_use_id, true, tool.name); t.pond?.fixBugs(tool.name); }
            }
          } else if (ev.type === "result") {
            receivedFinal = true;
            flush();
            if (!current.trim() && ev.result) setAnswer(t, ev.result);
            t.ms = ev.duration_ms;
            t.cost = costLine(ev);
            if (ev.is_error) { ux.end = "error"; addError(t, ev.result || `${who()} stopped with an error.`); }
          } else if (ev.type === "local_error") { receivedFinal = true; ux.end = "error"; addError(t, ev.error); }
          else if (ev.type === "together_plan") planPath = ev.path;
          else if (ev.type === "together_handoff") { markSeen(); handoffUI?.acceptReceipt(ev); t.status = 'Submitted to Development'; paintWork(t, true); }
          else if (ev.type === "together_activity") { t.pond?.setActivity?.(ev.speaker, ev.label); t.status = `${VOICES[ev.speaker] ?? ""} ${ev.label}`.trim(); paintWork(t, true); }
          else if (ev.type === "together_steps") { t.pond?.setSteps?.(ev.steps); const live = ev.steps?.find((x) => x.status === "thinking"); t.status = live ? `${VOICES[live.speaker]} is thinking…` : "Discussing…"; }
      } });
    } catch (err) {
      if (turnGeneration !== generation) return;
      ux.end = err.name === "AbortError" && !recovering ? "stop" : recovering || err instanceof TypeError || !navigator.onLine ? "lost" : "error";
      if (err.name === "AbortError" && !recovering) t.el.append(el("p", "ct-meta", "Stopped."));
      else if (ux.end === "lost" || [502, 503, 504].includes(err.status)) {
        // Network dropped: Claude keeps working on the laptop; reconnect and follow it from there.
        t.connectionNote = el("p", "ct-meta", "Reconnecting…"); t.el.append(t.connectionNote);
        reconnectAfter = true;
        if (!recovering) uxEvent("a", "reconnect", chat, matchMedia("(max-width:650px)").matches ? "phone" : "wide", document.hidden ? "hidden" : "visible", err.code || "network");
      } else {
        if (!recoveryTask && !input.value) { input.value = prompt; input.oninput(); }
        addError(t, err.message);
      }
    } finally {
      clearTimeout(headerTimer);
      if (turnGeneration !== generation) { clearInterval(clock); if (frame) cancelAnimationFrame(frame); return; }
      if (ux.end !== "busy") uxEvent("t", ux.first, performance.now() - t.startedAt, runController.signal.aborted && !recovering ? "stop" : ux.end, ux.files, ux.again);
      if (reconnectAfter) {
        flush(); closeStep(t); clearInterval(clock);
        t.answer.classList.remove("ct-streaming");
        recoveryPreview = ux.end === 'busy' ? null : { turn: t, prompt, text: current, priorUsers };
        followRunId = running?.runId ?? null;
        running = null; controller = null; lastSig = ""; following = true; setBusy(true);
        let recoveryFlight = null;
        const recover = () => {
          if (recoveryFlight) return recoveryFlight;
          recoveryFlight = reconcile().finally(() => { recoveryFlight = null; });
          return recoveryFlight;
        };
        const reconcile = async () => {
          if (turnGeneration !== generation) return;
          if (!sessionId && recoveryTask) {
            try {
              const { tasks = [] } = await readChatHistory("/local/agents/tasks");
              if (turnGeneration !== generation) return;
              const exact = tasks.find((task) => task.provider === chat && (task.id === recoveryTask || task.runId === recoveryTask));
              if (!exact?.sessionId) throw new ChatConnectionError("Conversation is still starting.", "identity");
              sessionId = exact.sessionId; handoffUI?.setRoom(sessionId); onIdentity(sessionId);
            } catch (err) { if (turnGeneration === generation) connProblem(err, recover); return; }
          }
          if (sessionId) return loadHistory(sessionId);
          // No server identity was received. Keep the draft rather than guessing another conversation or sending twice.
          following = false; setBusy(false); connOk();
          t.connectionNote?.remove();
          if (!input.value) { input.value = prompt; input.oninput(); }
          addError(t, "Delivery couldn't be confirmed. Check conversations before sending again.");
          paintWork(t, false); endPond(t); recoveryPreview = null;
        };
        await recover();
        return;
      }
      const streamed = !!current.trim() && !reduceMotion() && !runController.signal.aborted;
      if (streamed) { await typedOut(); if (frame) cancelAnimationFrame(frame); frame = 0; shown = current.length; setAnswer(t, current); }
      else flush();
      if (turnGeneration !== generation) { clearInterval(clock); return; }
      closeStep(t); clearInterval(clock);
      if (t.receipt) { t.receipt.classList.add("ct-r-done"); setTimeout(() => { if (t.receipt) t.receipt.hidden = true; }, 2600); }
        countUp(t.answerText); buzz([6, 40, 6]);
      t.answer.classList.remove("ct-streaming");
      const folding = !!t.answerText.textContent.trim() && !t.el.classList.contains("ct-folded");
      if (folding) t.el.classList.add("ct-folded"); // your message tucks away once the answer is in
      prose(t.answerText, true); t.decoded = true;
      if (folding) setTimeout(() => mountViews(t.answerText), 540); else mountViews(t.answerText); // measure the room after the fold settles
      if (streamed) decodeIn(t.answerText, false, Math.max(0, cleared - 4));
      present(t);
      if (t.answer.classList.contains("ct-pending")) { t.answer.classList.remove("ct-pending"); t.answer.hidden = !t.answerText.textContent.trim(); }
      paintWork(t, false); endPond(t); setTimeout(() => paintQuick(), 0);
      // Fit the finished answer now, and again once the pond has tucked away.
      requestAnimationFrame(() => { fitTurn(t); log.scrollTop = 0; }); setTimeout(() => { fitTurn(t); log.scrollTop = 0; jump.hidden = nearBottom(); }, 2400);
      running = null; controller = null; lastSig = ""; setBusy(false);
      loadSessions();
    }
  };

  // ---------- Terminal ----------
  let term = null, fit = null, termId = pref("term") || null, source = null, opening = false;
  const termTools = el("div", "ct-bar");
  const termStatus = el("span", "ct-term-status", "Not connected");
  const newTerm = el("button", "button subtle", "New shell"); newTerm.type = "button";
  termTools.append(termStatus, newTerm);
  const termBox = el("div", "ct-term");
  const keys = el("div", "ct-keys");
  let ctrl = false;
  const KEYS = [["Paste", "paste"], ["Copy", "copy"], ["⏎", "\r"], ["Esc", "\x1b"], ["Tab", "\t"], ["Ctrl", null], ["↑", "\x1b[A"], ["↓", "\x1b[B"], ["←", "\x1b[D"], ["→", "\x1b[C"], ["^C", "\x03"], ["|", "|"], ["~", "~"], ["/", "/"], ["-", "-"]];
  for (const [label, seq] of KEYS) {
    const k = el("button", "ct-key" + (seq === "paste" || seq === "copy" ? " ct-key-wide" : ""), label); k.type = "button";
    k.onpointerdown = (e) => e.preventDefault();
    k.onclick = () => {
      if (seq === null) { ctrl = !ctrl; k.classList.toggle("on", ctrl); return; }
      if (seq === "paste") return pasteClipboard();
      if (seq === "copy") return openTextView();
      sendInput(seq); if (matchMedia("(pointer:fine)").matches) term?.focus();
    };
    keys.append(k);
  }
  // A normal text box under the terminal: native paste, phone keyboard, ↵ runs it.
  const cmdBar = el("form", "ct-cmd");
  const cmd = el("input", "ct-cmd-input"); cmd.type = "text"; cmd.placeholder = "Type or paste a command…"; cmd.setAttribute("aria-label", "Command to send to the terminal");
  cmd.autocapitalize = "off"; cmd.autocomplete = "off"; cmd.spellcheck = false; cmd.setAttribute("autocorrect", "off"); cmd.enterKeyHint = "send";
  const cmdSend = el("button", "ct-cmd-send", "↵"); cmdSend.type = "submit"; cmdSend.setAttribute("aria-label", "Run");
  cmdBar.append(cmd, cmdSend);
  const cmdHistory = []; let histAt = -1;
  cmdBar.onsubmit = (e) => {
    e.preventDefault();
    const v = cmd.value;
    if (!termId) { toast?.("Open a shell first."); return; }
    sendInput(v + "\r");
    if (v.trim()) { cmdHistory.unshift(v); cmdHistory.length = Math.min(cmdHistory.length, 50); }
    histAt = -1; cmd.value = "";
  };
  cmd.onkeydown = (e) => {
    if (e.key === "ArrowUp" && cmdHistory.length) { e.preventDefault(); histAt = Math.min(histAt + 1, cmdHistory.length - 1); cmd.value = cmdHistory[histAt]; }
    else if (e.key === "ArrowDown") { e.preventDefault(); histAt = Math.max(histAt - 1, -1); cmd.value = histAt < 0 ? "" : cmdHistory[histAt]; }
  };
  // Other screens can open the terminal with a command ready to run (e.g. Connections → GitHub → Sign in).
  addEventListener("desktop:terminal", (e) => { setTab("terminal"); cmd.value = e.detail?.command ?? ""; setTimeout(() => cmd.focus(), 200); });
  // Smart chips: links and one-time codes that appear in the output, one tap to open or copy.
  const smart = el("div", "ct-smart"); smart.hidden = true;
  termPane.append(termTools, termBox, smart, cmdBar, keys);

  async function copyText(text, label) {
    try { await navigator.clipboard.writeText(text); toast?.(`Copied ${label}`); return true; }
    catch { toast?.("Couldn't copy here. Use Copy to select it."); return false; }
  }
  async function pasteClipboard() {
    if (!termId) return toast?.("Open a shell first.");
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return toast?.("The clipboard is empty.");
      sendInput(text.replace(/\r?\n/g, "\r"));
    } catch {
      // Some phones only allow pasting into a text box: put the cursor in the command box instead.
      cmd.focus(); toast?.("Long-press the box below and choose Paste.");
    }
  }
  function bufferLines(limit = 400) {
    if (!term) return [];
    const b = term.buffer.active, out = [];
    // Rejoin lines the terminal wrapped, so long links and commands stay whole.
    for (let i = Math.max(0, b.length - limit); i < b.length; i++) {
      const line = b.getLine(i); if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && out.length) out[out.length - 1] += text; else out.push(text);
    }
    while (out.length && !out.at(-1).trim()) out.pop();
    return out;
  }
  // Copy view: recent output as plain, selectable text.
  const textView = el("div", "ct-textview"); textView.hidden = true;
  const tvHead = el("div", "ct-textview-head"), tvPre = el("pre", "ct-textview-pre");
  const tvCopy = el("button", "ct-textview-btn", "Copy all"), tvClose = el("button", "ct-textview-btn", "Done");
  tvCopy.type = tvClose.type = "button";
  tvHead.append(el("span", "ct-textview-title", "Terminal text · select or copy"), tvCopy, tvClose);
  textView.append(tvHead, tvPre); termPane.append(textView);
  function openTextView() { tvPre.textContent = bufferLines().join("\n") || "(no output yet)"; reveal(textView, true); requestAnimationFrame(() => (tvPre.scrollTop = tvPre.scrollHeight)); }
  tvCopy.onclick = () => copyText(tvPre.textContent, "terminal text");
  tvClose.onclick = () => reveal(textView, false);

  let smartTimer, smartSeen = new Set();
  function scanSmart() {
    clearTimeout(smartTimer);
    smartTimer = setTimeout(() => {
      const recent = bufferLines(40).join("\n"), found = [];
      for (const m of recent.matchAll(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/g)) found.push({ kind: "code", value: m[0] });
      for (const m of recent.matchAll(/https?:\/\/[^\s'"<>)\]]+/g)) found.push({ kind: "link", value: m[0].replace(/[.,;:]+$/, "") });
      const uniq = []; for (const f of found.reverse()) if (!uniq.some((u) => u.value === f.value)) uniq.push(f);
      const items = uniq.slice(0, 3).reverse();
      const key = items.map((i) => i.value).join("|");
      if (key === smart.dataset.key) return;
      smart.dataset.key = key; smart.replaceChildren();
      for (const it of items) {
        const b = el("button", `ct-chip ct-chip-${it.kind}`); b.type = "button";
        b.append(el("span", "ct-chip-kind", it.kind === "code" ? "Copy code" : "Open"), el("span", "ct-chip-val", it.kind === "code" ? it.value : it.value.replace(/^https?:\/\//, "")));
        if (!smartSeen.has(it.value)) { b.classList.add("ct-chip-new"); smartSeen.add(it.value); }
        b.onclick = () => it.kind === "code" ? copyText(it.value, it.value) : window.open(it.value, "_blank", "noopener");
        smart.append(b);
      }
      smart.hidden = !items.length;
    }, 250);
  }

  let inputQueue = "", flushing = false;
  async function sendInput(data) {
    if (!termId) return;
    inputQueue += data;
    if (flushing) return;
    flushing = true;
    while (inputQueue) { const chunk = inputQueue; inputQueue = ""; await post(`/local/term/${termId}/input`, { data: chunk }).catch(() => {}); }
    flushing = false;
  }
  let resizeTimer;
  function doFit() {
    if (!fit || termPane.hidden) return;
    try { fit.fit(); } catch { return; }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => termId && post(`/local/term/${termId}/resize`, { cols: term.cols, rows: term.rows }), 150);
  }
  new ResizeObserver(doFit).observe(termBox);

  async function ensureXterm() {
    if (term) return;
    const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
    const dark = document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    term = new Terminal({ cursorBlink: true, fontSize: matchMedia("(max-width: 650px)").matches ? 13 : 14, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", scrollback: 5000, theme: dark ? { background: "#0f1513", foreground: "#e1eae4", cursor: "#a1d8b5" } : { background: "#14201b", foreground: "#e8efe9", cursor: "#c5e895" } });
    fit = new FitAddon(); term.loadAddon(fit); term.open(termBox);
    term.onData((d) => {
      if (ctrl && d.length === 1) { const c = d.toUpperCase().charCodeAt(0); if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64); ctrl = false; keys.querySelector(".on")?.classList.remove("on"); }
      sendInput(d);
    });
  }

  function attach(id) {
    source?.close();
    termId = id; pref("term", id);
    source = new EventSource(`/local/term/${id}/stream`);
    termStatus.textContent = "Connected"; termStatus.dataset.state = "on";
    source.onmessage = (e) => { const bin = atob(e.data), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); term.write(bytes, scanSmart); };
    source.addEventListener("exit", () => { termStatus.textContent = "Shell ended"; termStatus.dataset.state = "off"; source.close(); termId = null; pref("term", ""); term.write("\r\n\x1b[2m[shell ended — press New shell]\x1b[0m\r\n"); });
    source.onerror = () => { if (source.readyState === EventSource.CLOSED) { termStatus.textContent = "Disconnected"; termStatus.dataset.state = "off"; } else { termStatus.textContent = "Reconnecting…"; termStatus.dataset.state = "wait"; } };
    setTimeout(doFit, 50);
  }
  async function openTerminal(forceNew = false) {
    if (opening) return;
    opening = true;
    try {
      await ensureXterm();
      doFit();
      if (!forceNew && termId && source && source.readyState !== EventSource.CLOSED) return term.focus();
      const status = await (await fetch("/local/status", { cache: "no-store" })).json();
      if (!forceNew && termId && status.terminals?.some((t) => t.id === termId)) { attach(termId); return term.focus(); }
      term.reset();
      const r = await post("/local/term", { cols: term.cols || 100, rows: term.rows || 30 });
      const { id, error } = await r.json();
      if (!r.ok) throw new Error(error);
      attach(id); term.focus();
    } catch (e) { termStatus.textContent = e.message; termStatus.dataset.state = "off"; }
    finally { opening = false; }
  }
  newTerm.onclick = () => { if (termId) post(`/local/term/${termId}/close`); termId = null; openTerminal(true); };

  // ---------- automatic updates ----------
  // The laptop's server gets a new version id each time it restarts with a new build. When that
  // happens, offer a one-tap reload, and reload on our own when it can't interrupt anything.
  let bootVersion = null, updateReady = false, lastTouch = Date.now();
  const updatePill = el("button", "ct-update", "↻"); updatePill.setAttribute("aria-label", "Reload to update"); updatePill.type = "button"; updatePill.hidden = true;
  updatePill.onclick = () => {
    if (isAnyWorking() || hasAnyPendingInput() || !quiet()) return toast?.('Update is ready. Finish the reply or save your draft and attachments first.');
    location.reload();
  };
  root.append(updatePill);
  // Only real interaction counts (the screen's own scroll adjustments don't).
  for (const ev of ["pointerdown", "keydown", "wheel", "touchstart", "touchmove"]) root.addEventListener(ev, () => (lastTouch = Date.now()), { passive: true, capture: true });
  // Watching a run (poll) is fine to reload — it picks the run back up; a reply streaming to this page isn't.
  const quiet = () => !running && !input.value.trim() && !attachments.length && !isOpen(panel) && document.activeElement !== cmd && !String(getSelection?.() ?? "").trim();
  function maybeReload(force) {
    if (!active || !updateReady || isAnyWorking() || hasAnyPendingInput() || !quiet()) return;
    if (document.hidden || force || Date.now() - lastTouch > 20000) location.reload();
  }
  async function checkVersion() {
    if (!active || !bootVersion) return;
    try {
      const d = await (await fetch("/local/status", { cache: "no-store" })).json();
      if (d.version && d.version !== bootVersion && !updateReady) { updateReady = true; reveal(updatePill, true); }
    } catch {}
    maybeReload();
  }
  setInterval(checkVersion, 15000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkVersion().then(() => maybeReload(true)); else maybeReload(); });

  // ---------- availability ----------
  async function check() {
    const epoch = generation;
    try {
      const r = await fetch("/local/status", { cache: "no-store" });
      const data = await r.json().catch(() => ({}));
      if (epoch !== generation) return;
      if (r.status === 404 || !data.available) throw Object.assign(new Error(data.error ?? "This only works on your laptop's Tailscale address."), { hard: r.status === 404 });
      available = true; notice.hidden = true; claudePane.classList.remove("ct-disabled"); termPane.classList.remove("ct-disabled");
      if (data.version && !bootVersion) bootVersion = data.version;
      loadSessions().then(() => { if (!running) loadHistory(sessionId); });
    } catch (e) {
      if (epoch !== generation) return;
      available = false; notice.hidden = false;
      notice.replaceChildren(el("strong", "", "Not available here"), el("span", "", e.hard || e instanceof TypeError ? "Open the desktop from your Tailscale address (https://pop-os.tail9425a0.ts.net) on a device signed in to your Tailscale account." : e.message));
      claudePane.classList.add("ct-disabled"); termPane.classList.add("ct-disabled");
    }
    checked = true;
  }

  setTab(tab);
  return {
    send(text) { input.value = text; input.oninput(); form.requestSubmit(); },
    show(nextTab = tab) {
      root.hidden = false; root.style.display = 'flex'; active = true;
      handoffUI?.setRoom(sessionId); handoffUI?.show();
      setTab(nextTab); check(); setTimeout(() => { doFit(); if (turns[view]) fitTurn(turns[view]); }, 0);
    },
    hide() { active = false; root.hidden = true; root.style.display = 'none'; handoffUI?.hide(); openPanel(false); presenter++; },
    isWorking() { return !!(running || following); },
    hasPendingInput() { return !!(input.value.trim() || attachments.length || cmd.value.trim()); },
    currentTab() { return tab; },
    pagerInfo() { return { n: turns.length, at: view }; },
    page(d) { if (d === 'latest') showTurn(turns.length - 1, 1); else showTurn(view + d, d); },
    openPanel() { openPanel(true); },
    status() { const lt = turns.at(-1); return { working: !!(running || following), label: (running || following) ? (lt?.status || "") : "", since: (running || following) ? lt?.startedAt : null, steps: lt?.steps ?? 0, title: topTitle.textContent, error: !running && !following && !!lt?.el.querySelector(".ct-error") }; },
    lock() {
      generation++; active = false; controller?.abort(); controller = null; running = null;
      handoffUI?.lock();
      source?.close(); source = null; clearInterval(poll); poll = null;
      historyController?.abort(); following = false; followRunId = null; recoveryPreview = null;
      clearTimeout(connTimer); clearInterval(connTick); connRetryFn = null; presenter++;
      for (const stream of roomStreams.values()) stream.es.close(); roomStreams.clear();
      turns = []; view = -1; sessionId = null; input.value = ''; chatPref('draft', '');
      attachments.forEach((attachment) => attachment.url && URL.revokeObjectURL(attachment.url)); attachments = [];
      log.replaceChildren(); root.hidden = true; root.style.display = 'none';
    },
  };
}
