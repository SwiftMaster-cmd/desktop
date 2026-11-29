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
  const kv = t.match(/^\*\*([^*]{1,70}?):?\*\*:?\s*[—–:-]?\s*(.+)$/) || (!ordered && t.match(/^([A-Z][\w /&()'-]{1,28}):\s+(.+)$/));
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
      html += lang === "choices" ? choicesHtml(body) : codeHtml(lang, body);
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
    html += `<details class="ct-tier ct-tier-${p.tier}"><summary><span class="ct-tier-name">${p.tier === "should" ? "Should know" : "Can know"}</span><span class="ct-tier-peek">${esc(peek)}</span></summary><div class="ct-tier-body">${inner}</div></details>`;
  }
  if (picks.length) html += blocks(picks.join("\n"));
  return html;
}
// Re-render while keeping any cards the reader already opened.
function renderInto(node, src, render = rich) {
  const open = [...node.querySelectorAll("details")].map((d) => d.open);
  node.innerHTML = render(src);
  node.querySelectorAll("details").forEach((d, i) => { if (open[i]) d.open = true; });
  node.dataset.raw = src;
}

// ---------- The pond: a frog hops one lily pad per step while Claude works ----------
const FROG_SVG = `<svg viewBox="0 0 48 40" aria-hidden="true">
 <ellipse cx="10" cy="33" rx="7.5" ry="4.2" fill="#3f9a48"/><ellipse cx="38" cy="33" rx="7.5" ry="4.2" fill="#3f9a48"/>
 <ellipse cx="24" cy="27" rx="17" ry="11.5" fill="#5bbd5f"/><ellipse cx="24" cy="30.5" rx="11" ry="6.5" fill="#c5eaa9"/>
 <circle cx="15.5" cy="15" r="7.2" fill="#5bbd5f"/><circle cx="32.5" cy="15" r="7.2" fill="#5bbd5f"/>
 <g class="ct-frog-eyes"><circle cx="15.5" cy="14.2" r="4.4" fill="#fff"/><circle cx="32.5" cy="14.2" r="4.4" fill="#fff"/>
 <circle cx="16.6" cy="14.6" r="2.3" fill="#1b2a20"/><circle cx="33.6" cy="14.6" r="2.3" fill="#1b2a20"/>
 <circle cx="17.3" cy="13.7" r=".8" fill="#fff"/><circle cx="34.3" cy="13.7" r=".8" fill="#fff"/></g>
 <circle cx="12.5" cy="25" r="2.1" fill="#ff8fa3" opacity=".55"/><circle cx="35.5" cy="25" r="2.1" fill="#ff8fa3" opacity=".55"/>
 <path d="M18.5 26.5q5.5 4 11 0" stroke="#2c6a33" stroke-width="1.7" fill="none" stroke-linecap="round"/></svg>`;
const PAD_SVG = (hue) => `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 24 L29.7 2.75 A22 22 0 1 1 18.3 2.75 Z" fill="hsl(${hue} 52% 46%)"/>
 <path d="M24 24 L29.7 2.75 A22 22 0 1 1 18.3 2.75 Z" fill="none" stroke="hsl(${hue} 55% 34%)" stroke-width="1.4"/>
 <path d="M24 24 L8 18 M24 24 L10 36 M24 24 L24 45 M24 24 L38 36 M24 24 L40 18" stroke="hsl(${hue} 60% 62%)" stroke-width="1.1" stroke-linecap="round" opacity=".7"/></svg>`;
const FLOWER_SVG = `<svg viewBox="0 0 20 20" aria-hidden="true"><g fill="#ffb3c7"><ellipse cx="10" cy="5" rx="3" ry="5"/><ellipse cx="10" cy="5" rx="3" ry="5" transform="rotate(72 10 10)"/><ellipse cx="10" cy="5" rx="3" ry="5" transform="rotate(144 10 10)"/><ellipse cx="10" cy="5" rx="3" ry="5" transform="rotate(216 10 10)"/><ellipse cx="10" cy="5" rx="3" ry="5" transform="rotate(288 10 10)"/></g><circle cx="10" cy="10" r="2.6" fill="#ffd66b"/></svg>`;
const GAP = 64;
const padPos = (i) => ({ x: 44 + i * GAP, y: 88 + Math.sin(i * 0.95) * 26 - Math.cos(i * 0.4) * 8 });
const rand = (i, n) => { const v = Math.sin(i * 9301 + n * 49297) * 233280; return v - Math.floor(v); };

function createPond(start = 0) {
  const root = el("div", "ct-pond"); root.setAttribute("role", "img");
  const track = el("div", "ct-pond-track");
  const frog = el("div", "ct-frog"); frog.innerHTML = FROG_SVG;
  const badge = el("div", "ct-pond-badge");
  track.append(frog);
  root.append(el("div", "ct-pond-ripples"), track, badge);
  let at = 0, target = 0, busy = false, done = false;
  const pads = [];
  function addPad(i, animate) {
    const p = padPos(i), pad = el("div", "ct-pad" + (i === 0 ? " ct-pad-start" : ""));
    pad.innerHTML = PAD_SVG(110 + Math.round(rand(i, 1) * 24));
    pad.style.cssText = `left:${p.x}px;top:${p.y}px;--r:${Math.round(rand(i, 2) * 360)}deg;--s:${(0.88 + rand(i, 3) * 0.24).toFixed(2)}`;
    if (i > 0) pad.append(el("span", "ct-pad-n", String(i)));
    if (i > 0 && i % 5 === 0) { const f = el("span", "ct-pad-flower"); f.innerHTML = FLOWER_SVG; pad.append(f); }
    if (!animate) pad.classList.add("ct-pad-still");
    track.insertBefore(pad, frog); pads[i] = pad;
  }
  const place = (i) => { const p = padPos(i); frog.style.transform = `translate(${p.x}px,${p.y}px)`; };
  function camera(i, smooth) {
    const w = root.clientWidth || 320, x = Math.max(0, padPos(i).x - w * 0.42);
    track.style.transition = smooth ? "transform .6s cubic-bezier(.3,.7,.3,1)" : "none";
    track.style.transform = `translateX(${-x}px)`;
  }
  const paintBadge = () => { badge.textContent = `${at} hop${at === 1 ? "" : "s"}`; root.setAttribute("aria-label", `Claude has taken ${at} step${at === 1 ? "" : "s"}`); };
  function splash(i) { const p = padPos(i), s = el("span", "ct-splash"); s.style.cssText = `left:${p.x}px;top:${p.y}px`; track.append(s); setTimeout(() => s.remove(), 800); }
  async function hop(i, ms) {
    const a = padPos(at), b = padPos(i), top = Math.min(a.y, b.y) - 44;
    addPad(i, true);
    camera(i, true);
    if (reduceMotion()) { at = i; place(i); paintBadge(); return; }
    await new Promise((r) => setTimeout(r, Math.min(180, ms * 0.3)));
    const anim = frog.animate([
      { transform: `translate(${a.x}px,${a.y}px) scale(1,1)` },
      { transform: `translate(${a.x}px,${a.y + 3}px) scale(1.16,.8)`, offset: 0.16 },
      { transform: `translate(${(a.x + b.x) / 2}px,${top}px) scale(.88,1.16) rotate(-6deg)`, offset: 0.55 },
      { transform: `translate(${b.x}px,${b.y + 3}px) scale(1.2,.8)`, offset: 0.86 },
      { transform: `translate(${b.x}px,${b.y}px) scale(1,1)` },
    ], { duration: ms, easing: "cubic-bezier(.35,.1,.3,1)" });
    await anim.finished.catch(() => {});
    at = i; place(i); paintBadge(); splash(i);
    pads[i]?.animate([{ transform: "translate(-50%,-50%) rotate(var(--r)) scale(var(--s)) scaleY(.58)" }, { transform: "translate(-50%,-46%) rotate(var(--r)) scale(calc(var(--s) * .9)) scaleY(.58)" }, { transform: "translate(-50%,-50%) rotate(var(--r)) scale(var(--s)) scaleY(.58)" }], { duration: 380, easing: "ease-out" });
  }
  async function run() {
    if (busy) return; busy = true;
    while (at < target && !done) { const backlog = target - at; await hop(at + 1, backlog > 5 ? 260 : backlog > 2 ? 380 : 540); }
    busy = false;
  }
  for (let i = 0; i <= start; i++) addPad(i, false);
  at = target = start; place(start); paintBadge();
  requestAnimationFrame(() => camera(start, false));
  return {
    el: root,
    hopTo(n) { if (n > target) { target = n; run(); } },
    // Finished: a happy jump, then the pond tucks away so the answer has the space.
    async finish() {
      while (busy && at < target) await new Promise((r) => setTimeout(r, 120));
      done = true;
      if (!root.isConnected) return;
      if (!reduceMotion()) {
        const p = padPos(at);
        await frog.animate([{ transform: `translate(${p.x}px,${p.y}px)` }, { transform: `translate(${p.x}px,${p.y - 34}px) rotate(-12deg) scale(1.1)`, offset: 0.45 }, { transform: `translate(${p.x}px,${p.y}px) scale(1.15,.85)`, offset: 0.85 }, { transform: `translate(${p.x}px,${p.y}px)` }], { duration: 600, easing: "ease-in-out" }).finished.catch(() => {});
      }
      badge.textContent = `${at} hop${at === 1 ? "" : "s"} · done`;
      root.classList.add("ct-pond-done");
      setTimeout(() => root.remove(), reduceMotion() ? 0 : 900);
    },
  };
}

export function mountClaudeTerminal({ toast }) {
  const root = document.querySelector("#claude-screen");
  let active = false, checked = false, available = false, tab = pref("tab") || "claude";

  // ---------- layout ----------
  // Top: one button (conversation title ▾) that opens a panel holding everything else.
  const head = el("header", "ct-head");
  const h1 = el("h1", "ct-visually-hidden", "Claude & Terminal");
  const topBtn = el("button", "ct-top"); topBtn.type = "button"; topBtn.setAttribute("aria-expanded", "false"); topBtn.setAttribute("aria-haspopup", "true");
  const topTitle = el("span", "ct-top-title", "New conversation");
  topBtn.append(topTitle, el("span", "ct-top-caret", "▾"));
  head.append(h1, topBtn);
  const panel = el("div", "ct-panel"); panel.hidden = true;
  const notice = el("div", "ct-notice"); notice.hidden = true;
  const claudePane = el("section", "ct-pane ct-claude");
  const termPane = el("section", "ct-pane ct-terminal");
  root.replaceChildren(head, panel, notice, claudePane, termPane);

  const tabs = el("div", "ct-tabs"); tabs.setAttribute("role", "tablist");
  const tabBtn = (id, label) => { const b = el("button", "ct-tab", label); b.type = "button"; b.setAttribute("role", "tab"); b.onclick = () => { setTab(id); openPanel(false); }; b.dataset.tab = id; return b; };
  tabs.append(tabBtn("claude", "Claude"), tabBtn("terminal", "Terminal"));
  const newChat = el("button", "ct-new", "New chat"); newChat.type = "button";
  const convoList = el("div", "ct-convos"); convoList.setAttribute("role", "list");
  const panelTop = el("div", "ct-panel-top"); panelTop.append(tabs, newChat);

  function openPanel(open = !isOpen(panel)) {
    reveal(panel, open); topBtn.setAttribute("aria-expanded", String(open));
    if (open) { loadSessions(); (convoList.querySelector("[aria-current=true]") ?? newChat).focus({ preventScroll: true }); }
  }
  topBtn.onclick = (e) => { e.stopPropagation(); openPanel(); };
  document.addEventListener("click", (e) => { if (isOpen(panel) && !panel.contains(e.target) && !topBtn.contains(e.target)) openPanel(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && isOpen(panel)) { openPanel(false); topBtn.focus(); } });

  function setTab(id) {
    tab = id; pref("tab", id);
    for (const b of tabs.children) { const on = b.dataset.tab === id; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); }
    claudePane.hidden = id !== "claude"; termPane.hidden = id !== "terminal";
    (id === "claude" ? claudePane : termPane).classList.remove("ct-fade"); void claudePane.offsetWidth;
    (id === "claude" ? claudePane : termPane).classList.add("ct-fade");
    paintTitle();
    if (id === "terminal" && available) openTerminal();
    if (id === "claude") setTimeout(() => { if (matchMedia("(pointer:fine)").matches) input.focus({ preventScroll: true }); scroll(); }, 0);
  }

  // ---------- Claude chat ----------
  let sessionId = pref("session") || null, running = null, controller = null, poll = null, lastSig = "", knownSessions = [];
  function paintTitle() {
    if (tab === "terminal") { topTitle.textContent = "Terminal"; return; }
    topTitle.textContent = knownSessions.find((s) => s.id === sessionId)?.title ?? "New conversation";
  }

  const log = el("div", "ct-log"); log.setAttribute("aria-live", "polite");
  const form = el("form", "ct-compose");
  const input = el("textarea", "ct-input"); input.rows = 1; input.placeholder = "Message Claude…"; input.setAttribute("aria-label", "Message Claude");
  const send = el("button", "ct-send"); send.type = "submit"; send.setAttribute("aria-label", "Send"); send.innerHTML = SEND_ICON;
  const iconBtn = (cls, label, glyph) => { const b = el("button", `ct-icon ${cls}`, glyph); b.type = "button"; b.setAttribute("aria-label", label); b.title = label; return b; };
  // ≡ opens the app's own navigation (other pages and tools); + attaches photos and files.
  const navBtn = iconBtn("ct-nav", "Menu: pages and tools", "≡");
  const addBtn = iconBtn("ct-add", "Attach photos or files", "+");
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
  const moreBtn = iconBtn("ct-more", "Show menu and attach", "›");
  moreBtn.onclick = (e) => { e.stopPropagation(); form.classList.add("ct-tools-open"); };
  const tools = el("div", "ct-tools-btns"); tools.append(navBtn, addBtn);
  // Placeholder overlay: rotates example prompts with a gentle slide.
  const field = el("div", "ct-field-wrap"), ph = el("span", "ct-ph"); ph.setAttribute("aria-hidden", "true");
  input.placeholder = ""; field.append(input, ph);
  const row = el("div", "ct-compose-row"); row.append(tools, moreBtn, field, send);
  form.append(addMenu, tray, row);

  // Attachments waiting to be sent.
  let attachments = [];
  function addFiles(files) {
    for (const file of files) {
      if (file.size > 25 * 1024 * 1024) { toast?.(`${file.name} is over 25 MB.`); continue; }
      attachments.push({ file, url: file.type.startsWith("image/") ? URL.createObjectURL(file) : null });
    }
    paintTray(); input.focus({ preventScroll: true });
  }
  function paintTray() {
    tray.replaceChildren();
    attachments.forEach((a, i) => {
      const chip = el("div", "ct-attach");
      if (a.url) { const img = el("img"); img.src = a.url; img.alt = ""; chip.append(img); } else chip.append(el("span", "ct-attach-name", a.file.name));
      const x = el("button", "ct-attach-x", "×"); x.type = "button"; x.setAttribute("aria-label", `Remove ${a.file.name}`);
      x.onclick = () => { if (a.url) URL.revokeObjectURL(a.url); attachments.splice(i, 1); paintTray(); };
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
  modeSelect.value = pref("mode") || "auto";
  const cwdInput = el("input", "ct-cwd"); cwdInput.placeholder = "~ (home folder)"; cwdInput.value = pref("cwd") || ""; cwdInput.setAttribute("aria-label", "Working folder"); cwdInput.spellcheck = false; cwdInput.autocapitalize = "off";
  const modeLabel = el("label", "ct-field"); modeLabel.append(el("span", "", "Permissions"), modeSelect);
  const cwdLabel = el("label", "ct-field ct-field-grow"); cwdLabel.append(el("span", "", "Folder"), cwdInput);
  const modeHelp = el("p", "ct-mode-help");
  settings.append(modeLabel, cwdLabel, modeHelp);
  panel.append(panelTop, el("p", "ct-panel-label", "Conversations"), convoList, el("p", "ct-panel-label", "Settings"), settings);

  // Pager: one exchange (your message + the reply) at a time; swipe or tap ‹ › for earlier ones.
  const pager = el("div", "ct-pager"); pager.hidden = true;
  const prevBtn = el("button", "ct-page-btn", "‹"); prevBtn.type = "button"; prevBtn.setAttribute("aria-label", "Earlier exchange");
  const nextBtn = el("button", "ct-page-btn", "›"); nextBtn.type = "button"; nextBtn.setAttribute("aria-label", "Later exchange");
  const pageLabel = el("span", "ct-page-label");
  pager.append(prevBtn, pageLabel, nextBtn);
  const jump = el("button", "ct-jump", "↓"); jump.type = "button"; jump.hidden = true; jump.setAttribute("aria-label", "Jump to the end of this reply");
  jump.onclick = () => log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
  claudePane.append(pager, log, jump, form);
  log.addEventListener("scroll", () => { jump.hidden = nearBottom(); }, { passive: true });
  new ResizeObserver(() => claudePane.style.setProperty("--ct-compose-h", form.offsetHeight + "px")).observe(form);

  function paintSettings() {
    const m = MODES.find((x) => x[0] === modeSelect.value);
    modeHelp.textContent = m[2]; modeHelp.dataset.danger = String(m[0] === "bypassPermissions");
    topBtn.dataset.danger = modeHelp.dataset.danger;
  }
  modeSelect.onchange = () => { pref("mode", modeSelect.value); paintSettings(); };
  cwdInput.onchange = () => pref("cwd", cwdInput.value.trim());
  paintSettings();
  // Grow/shrink smoothly: measure the new height, then let CSS animate from the old one.
  function fitInput() {
    const from = input.offsetHeight; input.style.height = "auto";
    const to = Math.min(200, Math.max(40, input.scrollHeight));
    input.style.height = from + "px"; void input.offsetHeight; input.style.height = to + "px";
  }
  function paintCompose() {
    const has = !!input.value.trim() || attachments.length > 0;
    form.classList.toggle("ct-has-text", has);
    form.classList.toggle("ct-typing", !!input.value);
    if (!input.value) form.classList.remove("ct-tools-open");
    ph.hidden = !!input.value;
  }
  input.oninput = () => { fitInput(); paintCompose(); };
  input.addEventListener("blur", () => { if (!input.value) form.classList.remove("ct-tools-open"); });
  const HINTS = ["Message Claude…", "Check on something on the laptop…", "Fix a file or a bug…", "Explain what changed today…", "Run a script for me…", "Make the frog hop…"];
  let hint = 0;
  function showHint(text) {
    if (ph.textContent === text) return;
    if (reduceMotion() || !ph.textContent) { ph.textContent = text; return; }
    ph.classList.add("ct-ph-out");
    setTimeout(() => { ph.textContent = text; ph.classList.remove("ct-ph-out"); ph.classList.add("ct-ph-in"); setTimeout(() => ph.classList.remove("ct-ph-in"), 400); }, 220);
  }
  showHint(HINTS[0]); paintCompose();
  setInterval(() => { if (form.classList.contains("ct-working") || input.value || document.activeElement === input || document.hidden) return; hint = (hint + 1) % HINTS.length; showHint(HINTS[hint]); }, 4500);
  input.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer:fine)").matches) { e.preventDefault(); form.requestSubmit(); } };

  // Only follow new output if the reader is already near the bottom.
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  const scroll = (force = true) => { if (force) log.scrollTop = log.scrollHeight; jump && (jump.hidden = nearBottom()); };

  // ----- exchanges ("turns") -----
  let turns = [], view = -1;
  function makeTurn(userText) {
    const t = { el: el("section", "ct-turn"), steps: 0, notes: "", status: "" };
    if (userText != null) {
      const u = el("div", "ct-msg ct-user"), body = el("div", "ct-text", userText);
      if (userText.length > 220 || userText.split("\n").length > 4) u.classList.add("ct-long");
      u.append(body); t.el.append(u);
    }
    t.work = el("details", "ct-work"); t.workSum = el("summary"); t.workBody = el("div", "ct-work-body");
    t.work.append(t.workSum, t.workBody); t.work.hidden = true;
    t.answer = el("div", "ct-msg ct-assistant"); t.answerText = el("div", "ct-text"); t.answer.append(t.answerText); t.answer.hidden = true;
    t.el.append(t.work, t.answer);
    t.el.hidden = true;
    turns.push(t); log.append(t.el);
    return t;
  }
  const dur = (ms) => ms >= 60000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${Math.max(1, Math.round(ms / 1000))}s`;
  function paintWork(t, live) {
    t.work.hidden = !t.steps && !t.workBody.children.length && !live;
    t.work.classList.toggle("ct-live", !!live);
    const bits = [];
    if (t.steps) bits.push(`${t.steps} step${t.steps === 1 ? "" : "s"}`);
    if (!live && t.ms) bits.push(dur(t.ms));
    t.workSum.replaceChildren(el("span", "ct-work-label", live ? (t.status || "Thinking…") : "Worked"), el("span", "ct-work-count", bits.join(" · ")));
  }
  function addTool(t, name, inputObj) {
    let group = t.workBody.lastElementChild;
    if (!group?.classList.contains("ct-tools")) {
      group = el("details", "ct-tools"); group.append(el("summary"), el("div", "ct-tools-list")); t.workBody.append(group);
    }
    const list = group.lastElementChild, d = el("details", "ct-tool"), summary = el("summary");
    const detail = inputObj?.command ?? inputObj?.file_path ?? inputObj?.pattern ?? inputObj?.path ?? inputObj?.url ?? inputObj?.description ?? "";
    summary.append(el("span", "ct-tool-name", name), el("span", "ct-tool-arg", String(detail).slice(0, 120)));
    d.append(summary, el("pre", "", JSON.stringify(inputObj ?? {}, null, 2).slice(0, 4000)));
    list.append(d);
    const names = [...new Set([...list.querySelectorAll(".ct-tool-name")].map((n) => n.textContent))];
    const n = list.children.length;
    group.firstElementChild.textContent = `${n} tool${n === 1 ? "" : "s"} · ${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}`;
    t.steps++;
  }
  function addNote(t, text) {
    if (!text.trim()) return;
    const n = el("div", "ct-note"); n.innerHTML = blocks(text); t.workBody.append(n);
  }
  function setAnswer(t, text) {
    t.answer.hidden = !text.trim() && !t.answer.classList.contains("ct-pending");
    if (text.trim()) t.answer.classList.remove("ct-pending");
    renderInto(t.answerText, text);
  }
  function pending(t, label) { t.answer.hidden = false; t.answer.classList.add("ct-pending"); t.answerText.replaceChildren(); t.answerText.dataset.label = label; }
  // The pond survives history refreshes (every 3s while a run is going) so the frog keeps hopping.
  let livePond = null;
  function attachPond(t, steps) {
    if (!livePond || livePond.session !== sessionId) livePond = { session: sessionId, pond: createPond(steps) };
    t.pond = livePond.pond; t.el.insertBefore(t.pond.el, t.answer); t.pond.hopTo(steps);
  }
  function endPond(t) { if (t.pond) { t.pond.finish(); t.pond = null; } livePond = null; }
  function addError(t, text) { const b = el("div", "ct-msg ct-error"); b.append(el("div", "ct-text", text)); t.el.append(b); }
  const lastTurn = () => turns.at(-1) ?? (showTurn(0), makeTurn(null));

  function paintPager() {
    const n = turns.length;
    pager.hidden = n < 2;
    prevBtn.disabled = view <= 0; nextBtn.disabled = view >= n - 1;
    pageLabel.textContent = view >= n - 1 ? `Latest · ${n}` : `${view + 1} of ${n}`;
  }
  function showTurn(i, dir = 0) {
    if (!turns.length) { view = -1; paintPager(); return; }
    i = Math.max(0, Math.min(turns.length - 1, i));
    turns.forEach((t, k) => { t.el.hidden = k !== i; });
    const shown = turns[i].el;
    shown.classList.remove("ct-in-left", "ct-in-right");
    if (dir && !reduceMotion()) { void shown.offsetWidth; shown.classList.add(dir > 0 ? "ct-in-right" : "ct-in-left"); }
    view = i; paintPager();
    // Default to the top of the exchange (your question, then the answer) unless it's the live one.
    log.scrollTop = 0; jump.hidden = nearBottom();
  }
  prevBtn.onclick = () => showTurn(view - 1, -1);
  nextBtn.onclick = () => showTurn(view + 1, 1);
  // Swipe left/right through exchanges (vertical scrolling inside one still works normally).
  let touch = null;
  log.addEventListener("touchstart", (e) => { const p = e.touches[0]; touch = { x: p.clientX, y: p.clientY, t: Date.now() }; }, { passive: true });
  log.addEventListener("touchend", (e) => {
    if (!touch) return; const p = e.changedTouches[0], dx = p.clientX - touch.x, dy = p.clientY - touch.y; touch = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.6 && !e.target.closest(".ct-code pre,.ct-table")) dx > 0 ? showTurn(view - 1, -1) : showTurn(view + 1, 1);
  }, { passive: true });

  // Taps inside replies: choices send, Copy copies, long items/code/your long messages expand.
  log.addEventListener("click", async (e) => {
    const choice = e.target.closest(".ct-choice");
    if (choice) { if (running || poll) return toast?.("Claude is still working."); input.value = choice.dataset.send; input.oninput(); form.requestSubmit(); return; }
    const copy = e.target.closest(".ct-copy");
    if (copy) { try { await navigator.clipboard.writeText(copy.closest(".ct-code").querySelector("pre").textContent); copy.textContent = "Copied"; } catch { copy.textContent = "Can't copy"; } setTimeout(() => (copy.textContent = "Copy"), 1500); return; }
    const more = e.target.closest(".ct-code-more");
    if (more) { const c = more.closest(".ct-code"); c.classList.toggle("ct-expanded"); more.textContent = c.classList.contains("ct-expanded") ? "Show less" : `Show all ${c.querySelector("pre").textContent.split("\n").length} lines`; return; }
    const clamp = e.target.closest(".ct-clamp, .ct-user.ct-long");
    if (clamp && !e.target.closest("a")) clamp.classList.toggle("ct-expanded");
  });

  const empty = () => { turns = []; view = -1; paintPager(); log.replaceChildren(el("p", "ct-empty", "Ask Claude to check on something, fix a file, run a script or explain what's going on.")); };

  function setBusy(on) {
    form.classList.toggle("ct-working", on);
    showHint(on ? "Working… ■ stops it" : HINTS[hint]);
    send.classList.toggle("ct-busy", on); send.setAttribute("aria-label", on ? "Stop" : "Send"); send.title = on ? "Stop" : "Send";
    send.innerHTML = on ? STOP_ICON : SEND_ICON;
  }

  // Rebuild the conversation from the laptop's transcript (survives refreshes and works across devices).
  async function loadHistory(id) {
    clearInterval(poll); poll = null;
    if (!id) { lastSig = ""; return empty(); }
    try {
      const r = await fetch(`/local/claude/history?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      if (!r.ok) throw new Error();
      const { messages = [], running: stillRunning } = await r.json();
      if (id !== sessionId || running) return;
      const sig = `${id}:${messages.length}:${messages.at(-1)?.text?.length ?? 0}:${stillRunning}`;
      if (sig === lastSig && log.children.length) { if (stillRunning && !poll) poll = setInterval(() => loadHistory(id), 3000); return; }
      const wasLatest = view < 0 || view >= turns.length - 1, keep = view, follow = nearBottom();
      lastSig = sig;
      log.classList.add("ct-instant");
      log.replaceChildren(); turns = [];
      let t = null;
      const finish = () => { if (t) { setAnswer(t, t.notes); t.notes = ""; paintWork(t, false); } };
      for (const m of messages) {
        if (m.role === "user") { finish(); t = makeTurn(m.text); continue; }
        if (!t) t = makeTurn(null);
        if (m.role === "tool") { addNote(t, t.notes); t.notes = ""; addTool(t, m.name, m.input); }
        else t.notes = t.notes ? `${t.notes}\n\n${m.text}` : m.text;
      }
      finish();
      if (!messages.length) log.append(el("p", "ct-hint", "Continuing this conversation."));
      if (turns.length) showTurn(wasLatest ? turns.length - 1 : keep);
      if (stillRunning) {
        const lt = lastTurn();
        lt.status = "Claude is still working…"; paintWork(lt, true);
        attachPond(lt, lt.steps);
        setBusy(true);
        poll = setInterval(() => loadHistory(id), 3000);
        if (wasLatest) scroll(follow);
      } else { setBusy(false); if (livePond) { const lt = turns.at(-1); if (lt) { lt.pond = livePond.pond; lt.el.insertBefore(lt.pond.el, lt.answer); endPond(lt); } else livePond = null; } }
      requestAnimationFrame(() => requestAnimationFrame(() => log.classList.remove("ct-instant")));
    } catch {
      if (id === sessionId && !running) log.replaceChildren(el("p", "ct-hint", "Couldn't load earlier messages. Claude still remembers them."));
    }
  }

  async function loadSessions() {
    try {
      const r = await fetch("/local/claude/sessions", { cache: "no-store" });
      const { sessions = [] } = await r.json();
      knownSessions = sessions;
      convoList.replaceChildren();
      const when = (d) => { const t = new Date(d); return t.toDateString() === new Date().toDateString() ? t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : t.toLocaleDateString([], { month: "short", day: "numeric" }); };
      const item = (s) => {
        const b = el("button", "ct-convo"); b.type = "button"; b.setAttribute("role", "listitem");
        if (s.id === sessionId) b.setAttribute("aria-current", "true");
        b.append(el("span", "ct-convo-title", s.title), el("span", "ct-convo-meta", `${s.running ? "● working · " : ""}${when(s.updatedAt)}`));
        b.onclick = () => { if (running && s.id !== sessionId) return toast?.("Stop the current reply first."); setTab("claude"); selectSession(s.id); openPanel(false); };
        return b;
      };
      const mine = sessions.filter((s) => !s.external), older = sessions.filter((s) => s.external);
      for (const s of mine) convoList.append(item(s));
      if (older.length) { convoList.append(el("p", "ct-convo-group", "Other Claude Code chats")); for (const s of older) convoList.append(item(s)); }
      if (!sessions.length) convoList.append(el("p", "ct-convo-group", "No conversations yet."));
      if (!sessions.some((s) => s.id === sessionId) && !running) sessionId = null;
      paintTitle();
    } catch {}
  }
  function selectSession(id) {
    sessionId = id || null; pref("session", sessionId ?? "");
    paintTitle();
    const s = knownSessions.find((x) => x.id === sessionId);
    if (s?.cwd) { cwdInput.value = s.cwd.replace(/^\/home\/[^/]+(?=\/|$)/, "~").replace(/^~$/, ""); pref("cwd", cwdInput.value); paintSettings(); }
    turns = []; view = -1; lastSig = "";
    loadHistory(sessionId);
  }
  newChat.onclick = () => { if (running) return toast?.("Stop the current reply first."); setTab("claude"); selectSession(null); openPanel(false); input.focus(); };

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (poll) { post("/local/claude/stop", { sessionId }); return; }
    if (running) { if (running.runId) post("/local/claude/stop", { runId: running.runId }); controller?.abort(); return; }
    const typed = input.value.trim();
    if (!typed && !attachments.length) { if (!reduceMotion()) { form.classList.remove("ct-shake"); void form.offsetWidth; form.classList.add("ct-shake"); } input.focus(); return; }
    if (typed && !reduceMotion()) {
      const ghost = el("div", "ct-ghost", typed.length > 140 ? typed.slice(0, 140) + "…" : typed);
      field.append(ghost); setTimeout(() => ghost.remove(), 600);
      send.classList.remove("ct-pulse"); void send.offsetWidth; send.classList.add("ct-pulse");
    }
    let prompt = typed;
    if (attachments.length) {
      let paths;
      send.disabled = true;
      try { paths = await uploadAll(); } catch (err) { toast?.(err.message); return; } finally { send.disabled = false; }
      prompt = `${typed || "Take a look at the attached file(s)."}\n\nAttached files (on this laptop):\n${paths.map((p) => "- " + p).join("\n")}`;
      attachments.forEach((a) => a.url && URL.revokeObjectURL(a.url)); attachments = []; paintTray();
    }
    log.querySelector(".ct-empty, .ct-hint")?.remove();
    const t = makeTurn(prompt);
    showTurn(turns.length - 1, turns.length > 1 ? 1 : 0);
    input.value = ""; input.oninput(); openPanel(false); form.classList.remove("ct-tools-open");
    attachPond(t, 0); paintWork(t, true);
    let current = "", frame = 0;
    running = {}; setBusy(true);
    controller = new AbortController();
    const paint = () => { frame = 0; const follow = nearBottom(); setAnswer(t, current); scroll(follow); };
    const flush = () => { if (frame) { cancelAnimationFrame(frame); paint(); } };
    try {
      const r = await fetch("/local/claude", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt, sessionId, mode: modeSelect.value, cwd: cwdInput.value.trim() }), signal: controller.signal });
      if (r.status === 409) {
        input.value = typed; input.oninput();
        running = null; controller = null; lastSig = "";
        toast?.("Claude is still working on this conversation. Your message is still in the box.");
        return loadHistory(sessionId);
      }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Claude is unavailable.");
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === "local_run") running.runId = ev.runId;
          else if (ev.type === "system" && ev.session_id) { if (sessionId !== ev.session_id) { sessionId = ev.session_id; pref("session", sessionId); loadSessions(); } }
          else if (ev.type === "stream_event" && ev.event?.type === "content_block_delta" && ev.event.delta?.type === "text_delta") {
            current += ev.event.delta.text; t.answer.classList.add("ct-streaming");
            if (!frame) frame = requestAnimationFrame(paint);
          } else if (ev.type === "assistant") {
            for (const block of ev.message?.content ?? []) if (block.type === "tool_use") {
              // Text before a tool call is narration: it moves into the collapsed "work" row.
              flush(); addNote(t, current); current = ""; t.answer.classList.remove("ct-streaming"); setAnswer(t, "");
              addTool(t, block.name, block.input); t.status = `Running ${block.name}…`; paintWork(t, true);
              t.pond?.hopTo(t.steps);
            }
          } else if (ev.type === "result") {
            flush();
            if (!current.trim() && ev.result) setAnswer(t, ev.result);
            t.ms = ev.duration_ms;
            if (ev.is_error) addError(t, ev.result || "Claude stopped with an error.");
          } else if (ev.type === "local_error") addError(t, ev.error);
        }
      }
    } catch (err) {
      if (err.name !== "AbortError") addError(t, err.message);
      else t.el.append(el("p", "ct-meta", "Stopped."));
    } finally {
      flush();
      t.answer.classList.remove("ct-streaming");
      if (t.answer.classList.contains("ct-pending")) { t.answer.classList.remove("ct-pending"); t.answer.hidden = !t.answerText.textContent.trim(); }
      paintWork(t, false); endPond(t);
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
  const KEYS = [["Esc", "\x1b"], ["Tab", "\t"], ["Ctrl", null], ["↑", "\x1b[A"], ["↓", "\x1b[B"], ["←", "\x1b[D"], ["→", "\x1b[C"], ["^C", "\x03"], ["|", "|"], ["~", "~"], ["/", "/"], ["-", "-"]];
  for (const [label, seq] of KEYS) {
    const k = el("button", "ct-key", label); k.type = "button";
    k.onpointerdown = (e) => e.preventDefault();
    k.onclick = () => {
      if (seq === null) { ctrl = !ctrl; k.classList.toggle("on", ctrl); return; }
      sendInput(seq); term?.focus();
    };
    keys.append(k);
  }
  termPane.append(termTools, termBox, keys);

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
    source.onmessage = (e) => { const bin = atob(e.data), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); term.write(bytes); };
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

  // ---------- availability ----------
  async function check() {
    try {
      const r = await fetch("/local/status", { cache: "no-store" });
      const data = await r.json().catch(() => ({}));
      if (r.status === 404 || !data.available) throw Object.assign(new Error(data.error ?? "This only works on your laptop's Tailscale address."), { hard: r.status === 404 });
      available = true; notice.hidden = true; claudePane.classList.remove("ct-disabled"); termPane.classList.remove("ct-disabled");
      loadSessions().then(() => { if (!running) loadHistory(sessionId); });
    } catch (e) {
      available = false; notice.hidden = false;
      notice.replaceChildren(el("strong", "", "Not available here"), el("span", "", e.hard || e instanceof TypeError ? "Open the desktop from your Tailscale address (https://pop-os.tail9425a0.ts.net) on a device signed in to your Tailscale account." : e.message));
      claudePane.classList.add("ct-disabled"); termPane.classList.add("ct-disabled");
    }
    checked = true;
  }

  setTab(tab);
  return {
    setView(view) {
      const next = view === "claude";
      if (next && !active) { active = true; check().then(() => setTab(tab)); }
      else if (next) setTimeout(doFit, 0);
      active = next;
    },
    lock() { source?.close(); source = null; clearInterval(poll); poll = null; turns = []; view = -1; log.replaceChildren(); },
  };
}
