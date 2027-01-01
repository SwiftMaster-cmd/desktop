import { inline, plain, cells, placeTabIndicators, springHeight, prose, countUp, calcRows, blocks, renderInto, viewSource } from "./chat-rich.mjs";
import { mountPeopleChat, multiTapSelect } from "./people-chat.mjs";
import { createChatGestures } from "./chat-gestures.mjs";
import { agreementGate } from "./agreement-gate.mjs";
import { kitOpenTarget } from "./kit-open-target.mjs";
import { consumeChatStream, readChatHistory, ChatConnectionError } from "./chat-transport.mjs";
import { kitMain } from "./ct-kit.mjs";
import { vizCore, vizMain } from "./ct-viz.mjs";
import { uxEvent, viewEvent, reloadFor } from "./ux-tracker.mjs";
import { publishNotificationContext } from "./notification-context.mjs";
// A real spring (damped, ~14% overshoot) for the music island's bubbly motion; plain overshoot curve where linear() isn't supported.
const CT_SPRING = (() => { try { if (!CSS.supports("animation-timing-function", "linear(0, 1)")) throw 0; const p = []; for (let i = 0; i <= 48; i++) { const t = i / 48; p.push((1 - Math.exp(-6.5 * t) * Math.cos(11 * t)).toFixed(3)); } p[48] = "1"; return `linear(${p.join(",")})`; } catch { return "cubic-bezier(.34,1.56,.64,1)"; } })();
// "Claude & Terminal": chat with Claude Code and use a shell on the laptop.
// Talks to the laptop's local host (/local/*), which only answers the owner over Tailscale.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const MODES = [
  ["plan", "Read-only", "Claude can look around and plan, but not change anything."],
  ["acceptEdits", "Edit files", "Claude can edit files; commands that change things are refused."],
  ["auto", "Auto", "Claude decides, with safety checks, what it can run without asking."],
  ["bypassPermissions", "Full access", "Claude can run anything on the laptop without asking."],
];
const MIC_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const SEND_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const STOP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';
// Show/hide with a short exit animation (.ct-leaving), honoring reduced motion.
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("lite"); // lite: see lite-mode.mjs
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

// ---------- Together (planning) ----------
// Same chat screen as the other assistants. Speaker names stay as headings in the thread.
const VOICES = { you: "You", claude: "Claude", grok: "Grok", antigravity: "Antigravity", codex: "Codex", development: "Development" };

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
export function createParallelChatRouter({ mount, initialSession = () => null, remember = () => {}, onVisible = () => {}, onSelect = () => {} }) {
  const surfaces = new Map(), latest = new Map();
  let current = null, visible = false, sequence = 0;
  const publishPresence = () => onVisible(visible && current && current.tab !== 'terminal' ? { chat: current.provider, sessionId: current.sessionId } : null);
  const isWorking = () => [...new Set(surfaces.values())].some((surface) => surface.ui?.isWorking());
  const hasPendingInput = () => [...new Set(surfaces.values())].some(surface => surface.ui?.hasPendingInput?.());
  const select = (provider, { sessionId, fresh = false, tab = provider } = {}) => {
    if (!['claude', 'antigravity', 'grok', 'codex', 'together', 'local', 'people'].includes(provider)) throw new Error('Unknown chat provider.');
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
    if (surface.sessionId) remember(provider, surface.sessionId); // whichever chat you open is the one a refresh or a later switch returns to
    onSelect(provider);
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

// The dock: one place to switch between Claude, Antigravity, Codex, Together, Local, People and Terminal, see who is working
// and what is happening right now. Everything else (shared tasks, other devices' runs) is one tap away.
const DOCK = [["claude", "Claude"], ["antigravity", "Antigravity"], ["grok", "Grok"], ["codex", "Codex"], ["together", "Together"], ["local", "Local"], ["people", "People"], ["terminal", "Terminal"]];
// One symbol per assistant (stroke icons, coloured by voice): spark = Claude, ascending arch = Antigravity,
// X = Grok, hexagon = Codex, two rings = Together, chip = Local, people = People, prompt = Terminal.
const DOCK_ICON = {
  claude: '<path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4"/>',
  antigravity: '<path d="M5 19.5C7.6 11.2 10 4.5 12 4.5s4.4 6.7 7 15"/><path d="M8.5 14.5c1.8-1.4 5.2-1.4 7 0"/>',
  grok: '<path d="M5 5l14 14M19 5 5 19"/><circle cx="12" cy="12" r="3.2"/>',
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
// Runs inside the fun overlay's sealed view: cards fold/unfold, a photo opens big with actions, and every manage tap updates the
// view at once and tells the page ({ funAct }), which saves it.
function funViewMain() {
  const send = (op, id, extra = {}) => parent.postMessage({ ctView: window.__VIEW_ID, funAct: { op, id, ...extra } }, '*');
  const root = document.querySelector('.fv'); if (!root) return;
  root.addEventListener('click', (e) => {
    const c = e.target.closest('[data-fv]'), t = e.target.closest('[data-photo]'), b = e.target.closest('[data-act]');
    if (c) { const id = c.dataset.fv, on = !c.classList.contains('on');
      root.querySelectorAll('[data-fv]').forEach((x) => x.classList.toggle('on', on && x === c));
      root.querySelectorAll('.fv-m').forEach((p) => p.classList.toggle('on', on && p.classList.contains('fv-p-' + id))); return; }
    if (t) { const panel = root.querySelector('.fv-p-fv-m'), big = panel?.querySelector('.fv-big');
      if (!panel.classList.contains('on')) root.querySelector('[data-fv="fv-m"]')?.click();
      const same = t.classList.contains('on'); root.querySelectorAll('[data-photo]').forEach((x) => x.classList.toggle('on', !same && x.dataset.photo === t.dataset.photo));
      if (!big) return; big.hidden = same; if (same) return;
      const id = t.dataset.photo, b2 = (op, label) => `<button type="button" class="fv-b" data-act="${op}" data-id="${id}">${label}</button>`;
      big.querySelector('img').src = t.querySelector('img').src;
      big.querySelector('.fv-bs').innerHTML = b2('fav-photo', '♡ Favorite') + b2('hide-photo', 'Not a memory') + `<span style="align-self:center;font-size:12px;opacity:.6">${t.dataset.y}</span>`; return; }
    const gm = e.target.closest('[data-gm]');
    if (gm) { root.querySelectorAll('[data-gm]').forEach((x) => x.classList.toggle('on', x === gm)); root.querySelectorAll('[data-gmode]').forEach((x) => { x.hidden = x.dataset.gmode !== gm.dataset.gm; }); return; }
    const fm = e.target.closest('[data-fnm]');
    if (fm) { root.querySelectorAll('[data-fnm]').forEach((x) => x.classList.toggle('on', x === fm)); root.querySelectorAll('[data-fnmode]').forEach((x) => { x.hidden = x.dataset.fnmode !== fm.dataset.fnm; }); return; }
    if (!b) return; const op = b.dataset.act, id = b.dataset.id;
    if (op === 'fav-photo') { const on = !b.classList.contains('done'); b.classList.toggle('done', on); b.textContent = on ? '♥ Favorited' : '♡ Favorite'; send(op, id, { value: on }); return; }
    if (op === 'hide-photo') { root.querySelectorAll(`[data-photo="${id}"]`).forEach((x) => x.remove()); const big = root.querySelector('.fv-big'); if (big) big.hidden = true; send(op, id); return; }
    if (op === 'hide-game') { const row = b.closest('.fv-l'); if (row) row.remove(); else b.textContent = 'Hidden'; send(op, id); return; }
    if (op === 'unhide-games') { b.textContent = 'Shown again'; b.disabled = true; send(op, id); return; }
    if (op === 'kind') { b.classList.toggle('off'); send(op, id); return; }
    send(op, id);
  });
}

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
  // Android's Back gesture eats the left-edge swipe below, so keep the menu bubble there.
  if (/Android/i.test(navigator.userAgent)) menu.classList.add('ct-menu-touch');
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
  // Music lives in the island like a Dynamic Island: a quiet note when nothing plays; cover, rolling title and play/pause while a song
  // is on (just the cover when an assistant is working too). Tap it to drop the full player down; tap again to tuck it back.
  const mu = el('div', 'ct-isl-mu'); mu.dataset.s = 'idle';
  mu.innerHTML = '<button type="button" class="ct-isl-mu-main" aria-label="Music"><i class="ct-isl-mu-cov"></i><span class="ct-isl-mu-t"><b><span></span></b></span></button><button type="button" class="ct-isl-mu-pp" aria-label="Play or pause"></button>';
  const MU_NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M9 18.5a2.5 2.5 0 1 1-2.5-2.5c.9 0 1.7.3 2.5.9V5.6l11-2.1v12.9a2.5 2.5 0 1 1-2.5-2.5c.9 0 1.7.3 2.5.9V7.3L11 9v9.5z" transform="translate(-1 1)"/></svg>';
  const MU_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>', MU_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>';
  const muCov = mu.querySelector('.ct-isl-mu-cov'), muT = mu.querySelector('.ct-isl-mu-t'), muTitle = muT.querySelector('b span'), muPP = mu.querySelector('.ct-isl-mu-pp');
  muCov.innerHTML = MU_NOTE; let muNow = {};
  const muRoll = () => { muT.classList.remove('is-roll'); requestAnimationFrame(() => { const over = muTitle.scrollWidth - muT.clientWidth; if (muT.clientWidth && over > 4) { muT.style.setProperty('--rd', `${-over - 12}px`); muT.style.setProperty('--rt', `${Math.max(6, over / 16)}s`); muT.classList.add('is-roll'); } }); };
  addEventListener('ct-music-state', (e) => {
    const m = e.detail || {}, was = muNow.id; muNow = { ...muNow, ...m };
    if (m.gone) { muNow = {}; mu.dataset.s = 'idle'; queueMicrotask(() => typeof showDeck === 'function' && showDeck()); muCov.style.backgroundImage = ''; muCov.innerHTML = MU_NOTE; mu.classList.remove('is-open'); return; }
    mu.dataset.s = muNow.title ? (muNow.state === 'playing' ? 'playing' : 'paused') : 'idle';
    if (m.open != null) mu.classList.toggle('is-open', !!m.open);
    if (muNow.id && muNow.id !== was) { muTitle.textContent = muNow.title || ''; mu.setAttribute('aria-label', `${muNow.title || 'Music'}${muNow.artist ? ' · ' + muNow.artist : ''}`);
      muCov.innerHTML = ''; muCov.style.backgroundImage = /^[\w.:-]{1,120}$/.test(muNow.art || '') ? `url("/local/music/art/${muNow.art}")` : ''; if (!muCov.style.backgroundImage) muCov.innerHTML = MU_NOTE;
      mu.classList.remove('is-new'); void mu.offsetWidth; mu.classList.add('is-new'); muRoll(); }
    muPP.innerHTML = muNow.state === 'playing' ? MU_PAUSE : MU_PLAY;
  });
  let muY0 = null, muSwiped = 0;
  let muX0 = 0;
  mu.addEventListener('touchstart', (e) => { muY0 = e.touches[0].clientY; muX0 = e.touches[0].clientX; }, { passive: true });
  mu.addEventListener('touchmove', (e) => { if (muY0 == null) return; const d = e.touches[0].clientY - muY0; if (Math.abs(e.touches[0].clientX - muX0) > Math.abs(d)) { mu.style.transform = ''; return; } mu.getAnimations().forEach((a) => a.cancel());
    mu.style.transform = d < 0 ? `translateY(${Math.max(-16, d * 0.32).toFixed(1)}px) scale(${(1 + Math.min(0.14, -d / 280)).toFixed(3)})` : `translateY(${Math.min(10, d * 0.25).toFixed(1)}px) scale(${(1 - Math.min(0.08, d / 400)).toFixed(3)})`; }, { passive: true });
  const muEnd = (e) => { if (muY0 == null) return; const d = (e.changedTouches?.[0]?.clientY ?? muY0) - muY0, dx = (e.changedTouches?.[0]?.clientX ?? muX0) - muX0; muY0 = null; if (Math.abs(dx) > Math.abs(d)) { mu.style.transform = ''; return; } const from = mu.style.transform; mu.style.transform = '';
    if (from) mu.animate([{ transform: from }, { transform: 'none' }], { duration: 520, easing: CT_SPRING });
    if (Math.abs(d) > 22) { muSwiped = Date.now(); dispatchEvent(new CustomEvent('ct-music-swipe', { detail: { dir: d < 0 ? 'up' : 'down' } })); } };
  mu.addEventListener('touchend', muEnd, { passive: true }); mu.addEventListener('touchcancel', muEnd, { passive: true });
  mu.querySelector('.ct-isl-mu-main').onclick = (e) => { e.stopPropagation(); if (Date.now() - muSwiped < 450) return; mu.animate([{ transform: 'scale(.9)' }, { transform: 'none' }], { duration: 480, easing: CT_SPRING }); dispatchEvent(new CustomEvent('ct-music-toggle')); };
  muPP.onclick = (e) => { e.stopPropagation(); dispatchEvent(new CustomEvent('ct-music-cmd', { detail: { op: muNow.state === 'playing' ? 'pause' : 'resume' } })); };
  addEventListener('resize', muRoll);
  island.append(mu, pg, menu);
  // Island deck (owner, Dec 27): the island is a row of glances (music, health, money, next up), one shown at a time.
  // Swipe sideways to move past it to the next; tap a glance (or swipe it up) for a view with more. Music comes to the front when a song starts.
  const GL_ICON = {
    health: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 20.5s-7.6-4.6-9.4-9.4C1.2 7.6 3.5 4.5 6.9 4.5c2 0 3.5 1.1 5.1 3 1.6-1.9 3.1-3 5.1-3 3.4 0 5.7 3.1 4.3 6.6-1.8 4.8-9.4 9.4-9.4 9.4z"/></svg>',
    money: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.9 3v1.9c1.9.3 3.3 1.5 3.6 3.4h-2.2c-.2-.9-1-1.6-2.3-1.6-1.4 0-2.2.7-2.2 1.6 0 .8.6 1.3 2.6 1.8 2.6.6 4.5 1.6 4.5 4 0 1.9-1.5 3.2-4 3.5V19.5h-1.8v-1.9c-2.2-.3-3.8-1.6-4-3.7h2.2c.2 1.1 1.1 1.8 2.7 1.8 1.5 0 2.5-.7 2.5-1.7 0-.9-.6-1.4-2.8-1.9-2.4-.6-4.3-1.5-4.3-3.9 0-1.7 1.4-3 3.7-3.3V3z"/></svg>',
    fun: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.5 7h9A5.5 5.5 0 0 1 22 12.5v.6a3.9 3.9 0 0 1-7 2.4l-.6-.8H9.6l-.6.8a3.9 3.9 0 0 1-7-2.4v-.6A5.5 5.5 0 0 1 7.5 7zM7 9.5v1.5H5.5v1.6H7v1.5h1.6v-1.5h1.5V11H8.6V9.5zm8.8 1.1a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm2.4-1.6a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm0 2a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm1 2.5v4.1l3.2 1.9-1 1.7L11 12.7V7.5z"/></svg>',
  };
  const mkGl = (k) => { const c = el('div', 'ct-isl-mu ct-isl-gl is-off'); c.dataset.s = 'idle'; c.dataset.k = k; c.innerHTML = `<button type="button" class="ct-isl-mu-main" aria-label="${k}"><i class="ct-isl-mu-cov">${GL_ICON[k]}</i><span class="ct-isl-mu-t"><b><span></span></b></span></button>`; return c; };
  // Entertainment (owner Dec 30): the music slot broadens to Switch play, memories, picks and music. While a song plays the music pill
  // takes the slot; otherwise the Fun glance does, cycling its items by relevance.
  const glFun = mkGl('fun'), glHealth = mkGl('health'), glMoney = mkGl('money'), glNext = mkGl('next'), glWork = mkGl('work'), deck = [mu, glFun, glHealth, glMoney, glNext, glWork];
  const workTime = el('small', 'ct-isl-time'); glWork.querySelector('.ct-isl-mu-main').append(workTime);
  mu.after(glFun, glHealth, glMoney, glNext, glWork);
  let deckAt = Math.min(4, Math.max(0, +(localStorage.getItem('ct-isl-deck') ?? 2) || 0)), deckSwiped = 0;
  const liveDeck = () => deck.filter((c) => c === mu ? mu.dataset.s !== 'idle' || glFun.dataset.ready !== '1' : c.dataset.ready === '1');
  const showDeck = (dir = 0) => {
    const L = liveDeck(), cur = L.includes(deck[deckAt]) ? deck[deckAt] : L[0]; // the card you left on comes back once its data loads
    for (const c of deck) { c.classList.toggle('is-off', c !== cur); c.querySelector('.ct-isl-dots')?.remove(); }
    if (cur !== mu) glRoll(cur);
    if (L.length > 1) { const d = el('span', 'ct-isl-dots'); d.innerHTML = L.map((c) => `<i${c === cur ? ' class="on"' : ''}></i>`).join(''); cur.append(d); }
    if (dir) cur.animate([{ translate: `${dir * 28}px 0`, scale: '.82', opacity: 0 }, { translate: '0 0', scale: '1', opacity: 1 }], { duration: 560, easing: CT_SPRING });
  };
  const moveDeck = (dir) => {
    const L = liveDeck(), cur = L.includes(deck[deckAt]) ? deck[deckAt] : L[0];
    if (L.length < 2) return void cur.animate([{ translate: '0 0' }, { translate: `${-dir * 8}px 0` }, { translate: '0 0' }], { duration: 420, easing: CT_SPRING });
    deckAt = deck.indexOf(L[(L.indexOf(cur) + dir + L.length) % L.length]); if (deck[deckAt] !== glWork) localStorage.setItem('ct-isl-deck', String(deckAt)); showDeck(dir);
    if (deck[deckAt] !== mu) dispatchEvent(new CustomEvent('ct-glance-close'));
  };
  for (const c of deck) { let x0 = null, y0 = 0;
    c.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    c.addEventListener('touchmove', (e) => { if (x0 == null) return; const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 6) c.style.translate = `${(dx / (1 + Math.abs(dx) / 120) * 0.6).toFixed(1)}px 0`;
      else if (c !== mu && Math.abs(dy) > 6) c.style.translate = `0 ${(dy < 0 ? Math.max(-14, dy * 0.3) : Math.min(10, dy * 0.25)).toFixed(1)}px`; }, { passive: true });
    const end = (e) => { if (x0 == null) return; const t = e.changedTouches?.[0], dx = (t?.clientX ?? x0) - x0, dy = (t?.clientY ?? y0) - y0; x0 = null;
      const tr = c.style.translate; c.style.translate = '';
      if (Math.abs(dx) > 30 && Math.abs(dx) > Math.abs(dy) * 1.2) { deckSwiped = Date.now(); muSwiped = Date.now(); return moveDeck(dx < 0 ? 1 : -1); }
      if (tr) c.animate([{ translate: tr }, { translate: '0 0' }], { duration: 500, easing: CT_SPRING });
      if (c === glWork) { if (dy < -24 && Math.abs(dy) > Math.abs(dx)) { deckSwiped = Date.now(); if (!liveSheet) status.onclick(); } return; }
      if (c !== mu && Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(dx)) { deckSwiped = Date.now(); dispatchEvent(new CustomEvent(dy < 0 ? 'ct-glance-open' : 'ct-glance-close', { detail: { kind: c.dataset.k, src: glanceSrc(c.dataset.k), only: 'open' } })); } };
    c.addEventListener('touchend', end, { passive: true }); c.addEventListener('touchcancel', end, { passive: true }); }
  let wheelAt = 0; island.addEventListener('wheel', (e) => { if (Math.abs(e.deltaX) < 18 || Math.abs(e.deltaX) < Math.abs(e.deltaY) || Date.now() - wheelAt < 450) return; wheelAt = Date.now(); moveDeck(e.deltaX > 0 ? 1 : -1); }, { passive: true }); // trackpad sideways on desktop
  addEventListener('ct-music-state', (e) => { if (e.detail?.state === 'playing' && deck[deckAt] !== mu) { deckAt = 0; showDeck(-1); } });
  // Glance data: watch health (summary + week) and money/shifts (/local/notify/glance). A glance hides when its data is missing.
  let glData = {};
  const glDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const getJ = (u) => fetch(u, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const hmin = (m) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;
  const usd = (n) => `$${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
  const moneyUsd = (n) => `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(Math.abs(n) >= 100 ? 0 : 2).replace(/\.00$/, '')}`;
  // Same countdown as local-host/money-glance.mjs payCountdown, so the pill matches before the server process reloads.
  const payFrom = (m, now = Date.now()) => {
    if (m?.pay?.text) return m.pay;
    const upcoming = m?.forecast?.upcoming ?? [], at = Date.parse(m?.nextPayAt || '');
    const hit = Number.isFinite(at) ? upcoming.find((x) => Date.parse(x.at) === at) || upcoming.find((x) => x.amount > 0) : upcoming.find((x) => x.amount > 0 && Date.parse(x.at) > now);
    const when = Number.isFinite(at) ? at : Date.parse(hit?.at || '');
    if (!Number.isFinite(when)) return { text: 'No stable pay dated', tone: 'warn' };
    const h = Math.floor((when - now) / 36e5), d = Math.floor(h / 24), rest = h % 24;
    const remain = when <= now ? 'now' : h < 1 ? `${Math.max(1, Math.floor((when - now) / 6e4))}m` : h < 24 ? `${h}h` : rest ? `${d}d ${rest}h` : `${d}d`;
    const amt = Number.isFinite(+hit?.amount) ? Math.round(+hit.amount) : null, who = `${hit?.what || 'Stable pay'}${amt == null ? '' : ` +$${amt}`}`;
    const low = m?.forecast?.low, dips = !!(low && low.cash < 0 && Date.parse(low.at) > now && Date.parse(low.at) <= when);
    const short = !!(m?.spending && m.spending.have < m.spending.need);
    return { text: when <= now ? `${who} is in` : `${remain} to ${who}`, tone: m?.overLimit || dips ? 'bad' : short ? 'warn' : 'ok', at: new Date(when).toISOString() };
  };
  // Island money ring = the simulator's bar bent into a circle: blue spent · pale blue covered until next pay · cushion tinted
  // red→green by bar-true 3× (engine glance.ring.fill) · gray only for a real shortfall. Numbers come from the engine, never recomputed.
  const moneyRing = (r) => { const parts = [[r.spent, 'hsl(212,80%,56%)'], [r.covered, 'hsl(205,70%,74%)'], [r.cushion, `hsl(${Math.round(120 * Math.min(1, Math.max(0, r.fill)))},70%,48%)`], [r.short, 'rgba(127,127,127,.35)']];
    const tot = parts.reduce((a, [v]) => a + Math.max(0, v), 0), C = 2 * Math.PI * 14; let off = 0;
    const arcs = tot > 0 ? parts.filter(([v]) => v > 0).map(([v, c]) => { const len = v / tot * C, seg = `<circle cx="18" cy="18" r="14" fill="none" stroke="${c}" stroke-width="5" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"/>`; off += len; return seg; }).join('') : '';
    return `<svg class="ct-isl-ring" viewBox="0 0 36 36" width="100%" height="100%" style="transform:rotate(-90deg);width:24px;height:24px" aria-hidden="true"><circle cx="18" cy="18" r="14" fill="none" stroke="rgba(127,127,127,.18)" stroke-width="5"/>${arcs}</svg>`; };
  const tclock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const ageTxt = (ms) => { const h = (Date.now() - ms) / 3600e3; return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)} days ago`; };
  const dayTxt = (ms) => { const d = new Date(ms), t = new Date(); t.setHours(0, 0, 0, 0); const n = Math.round((new Date(d).setHours(0, 0, 0, 0) - t) / 864e5); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : d.toLocaleDateString([], { weekday: 'short' }); };
  const glRoll = (c) => { const t = c.querySelector('.ct-isl-mu-t'), b = t.querySelector('b'); t.classList.remove('is-roll'); requestAnimationFrame(() => { const over = b.scrollWidth - t.clientWidth; if (t.clientWidth && over > 4) { t.style.setProperty('--rd', `${-over - 12}px`); t.style.setProperty('--rt', `${Math.max(6, over / 16)}s`); t.classList.add('is-roll'); } }); }; // long glance text slides like a song title
  const setGl = (c, text, tone) => { const sp = c.querySelector('.ct-isl-mu-t b span'), [main, ...rest] = String(text || '').split(' · ');
    if (sp.dataset.t !== (text || '')) { sp.dataset.t = text || ''; sp.replaceChildren(main, ...(rest.length ? [el('i', 'ct-isl-sub', ' · ' + rest.join(' · '))] : [])); } c.dataset.tone = tone || ''; c.dataset.ready = text ? '1' : ''; c.querySelector('.ct-isl-mu-main').setAttribute('aria-label', text || c.dataset.k); };
  const nextTxt = (g) => { if (!g) return '';
    if (g.next) return g.next.now ? `On shift · till ${tclock(Date.parse(g.next.end))}` : `${g.next.ot ? 'OT' : 'Shift'} ${dayTxt(Date.parse(g.next.start))} ${tclock(Date.parse(g.next.start))}`;
    const up = (g.upcoming ?? []).filter((u) => !HEALTH_ITEMS.has(u.title)); // sleep-plan items live on the health glance
    if (up[0]) return `${up[0].title} · ${tclock(Date.parse(up[0].at))}`;
    if (g.ot?.next) return `OT day ${dayTxt(Date.parse(g.ot.next + 'T12:00:00'))}`; return ''; };
  // Health glance helpers (owner Dec 30: "more and better, not just caffeine and bedtime"). Sleep-plan times come from /local/notify/glance.
  const HEALTH_ITEMS = new Set(['Last caffeine', 'Wind down', 'Bedtime']);
  const healthPlan = (g) => { const at = (t) => { const u = (g?.upcoming ?? []).find((x) => x.title === t); return u ? Date.parse(u.at) : null; }; return { bed: at('Bedtime'), caf: at('Last caffeine'), wind: at('Wind down') }; };
  const sleepRing = (f) => { const C = 2 * Math.PI * 14, len = Math.min(1, Math.max(0, f)) * C, hue = Math.round(120 * Math.min(1, Math.max(0, (f - 0.6) / 0.4)));
    return `<svg viewBox="0 0 36 36" style="transform:rotate(-90deg);width:24px;height:24px" aria-hidden="true"><circle cx="18" cy="18" r="14" fill="none" stroke="rgba(127,127,127,.18)" stroke-width="5"/><circle cx="18" cy="18" r="14" fill="none" stroke="hsl(${hue},70%,50%)" stroke-width="5" stroke-linecap="round" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}"/></svg>`; };
  // Fun glance data: Switch (last 2 days + dormant favourites), photo memories (this day in earlier years), music. Each item gets a
  // relevance score from the time of day and the owner's days off (Mon/Tue); the pill shows the best first and cycles the rest.
  let funData = { items: [] }, funAt = 0, funTimer = null, funThumbs = { date: null, map: {} };
  const dataUrl = (u) => fetch(u).then((r) => (r.ok ? r.blob() : null)).then((b) => b && new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = () => ok(null); f.readAsDataURL(b); })).catch(() => null);
  const funMins = (m) => m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m` : `${Math.round(m)}m`;
  const funSet = (k) => { try { return new Set(JSON.parse(localStorage.getItem(k) || '[]')); } catch { return new Set(); } };
  const funSave = (k, set) => { try { localStorage.setItem(k, JSON.stringify([...set].slice(-200))); } catch {} };
  const funRefresh = () => { if (!funData.n && !funData.mem && !funData.mus?.length) return; funData.items = funItems(funData.n, funData.mem, funData.mus, new Date(), funData.fn); funAt = 0; funShow(); showDeck(); };
  const FN_MODES = { br: 'Battle Royale', reload: 'Reload', ranked: 'Ranked', 'ranked-reload': 'Ranked Reload', blitz: 'Blitz' };
  const fnDelta = (d) => [d.matches && `${d.matches > 0 ? '+' : ''}${d.matches} match${Math.abs(d.matches) === 1 ? '' : 'es'}`, d.kills && `${d.kills > 0 ? '+' : ''}${d.kills} kill${Math.abs(d.kills) === 1 ? '' : 's'}`, d.wins && `${d.wins > 0 ? '+' : ''}${d.wins} win${Math.abs(d.wins) === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
  const fnLast = (fn) => { const e = (fn?.entries ?? []).find((x) => x.delta && Object.keys(x.delta).length); if (!e || Date.now() - Date.parse(e.at) > 48 * 3600e3) return null;
    const [m, d] = Object.entries(e.delta).sort((a, b) => (b[1].matches || 0) - (a[1].matches || 0))[0], all = Object.values(e.delta).reduce((a, x) => ({ matches: a.matches + (x.matches || 0), kills: a.kills + (x.kills || 0), wins: a.wins + (x.wins || 0) }), { matches: 0, kills: 0, wins: 0 });
    return { at: e.at, mode: m, d, all, text: `Fortnite · ${fnDelta(all) || 'rank change'}${d.trend === 'up' ? ' ↑' : d.trend === 'down' ? ' ↓' : ''}` }; };
  // Gaming (owner Dec 30: "Switch needs to be gaming, Fortnite in it, tiles overviewed like that"): one card for all play.
  // Overview = tile grid + 14-day stacked bars + this week by game + pick back up; one chip per recent game with its own tiles;
  // Fortnite's chip adds the fortnite.gg deep look. Chips are wired by funViewMain (data-gm / data-gmode).
  const GM_COL = ['#5b9cf5', '#3fbf7f', '#e0a030', '#b07cf0'];
  function gamingDeep(n, fn, esc, { hide, act, line }) {
    const key = (o) => { const d = new Date(); d.setDate(d.getDate() - o); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const days = Array.from({ length: 14 }, (_, i) => key(13 - i)), daily = n?.daily ?? [], titles = n?.titles ?? [];
    const mins = (pred, from, to = 14) => daily.filter((x) => pred(x.name) && days.slice(from, to).includes(x.date)).reduce((a, x) => a + x.minutes, 0);
    const any = () => true, today = days[13], wkBy = {}; for (const x of daily) if (days.slice(7).includes(x.date)) wkBy[x.name] = (wkBy[x.name] ?? 0) + x.minutes;
    const games = Object.entries(daily.filter((x) => days.includes(x.date)).reduce((a, x) => ((a[x.name] = (a[x.name] ?? 0) + x.minutes), a), {})).sort((a, b) => b[1] - a[1]).map(([g]) => g);
    const top = games.slice(0, 3), col = (g) => GM_COL[Math.max(0, top.indexOf(g))] && top.includes(g) ? GM_COL[top.indexOf(g)] : GM_COL[3];
    const tile = (l, v, d = '') => `<div class="fn-t"><div class="fv-k">${l}</div><div class="fn-v">${v}</div><div class="fn-d">${d || '&nbsp;'}</div></div>`;
    const wk = mins(any, 7), pwk = mins(any, 0, 7), td = mins(any, 13), two = mins(any, 12), dw = wk - pwk;
    const lifeAll = titles.reduce((a, t) => a + (t.minutes || 0), 0), wkTop = Object.entries(wkBy).sort((a, b) => b[1] - a[1])[0];
    const fnAll = fn?.latest?.modes ? Object.values(fn.latest.modes).reduce((a, m) => ({ k: a.k + (m.kills || 0), m: a.m + (m.matches || 0) }), { k: 0, m: 0 }) : null;
    const bars = (pred) => { const per = days.map((d) => { const xs = daily.filter((x) => x.date === d && pred(x.name)); return [d, xs]; }), hi = Math.max(60, ...per.map(([, xs]) => xs.reduce((a, x) => a + x.minutes, 0)));
      return `<svg viewBox="0 0 300 74" style="width:100%;height:auto;display:block" aria-label="Minutes per day">${per.map(([d, xs], i) => { let y = 60; const w = 300 / 14 - 4, x0 = (i * 300) / 14 + 2;
        if (!xs.length) return `<rect x="${x0}" y="58" width="${w}" height="2" rx="1" fill="rgba(127,127,127,.25)"/>`;
        return xs.sort((a, b) => top.indexOf(a.name) - top.indexOf(b.name)).map((x) => { const h = Math.max(2, (x.minutes / hi) * 56); y -= h; return `<rect x="${x0}" y="${y.toFixed(1)}" width="${w}" height="${h.toFixed(1)}" rx="2" fill="${col(x.name)}"><title>${d} ${esc(x.name)}: ${funMins(x.minutes)}</title></rect>`; }).join(''); }).join('')}<text x="2" y="72" font-size="9" fill="currentColor" opacity=".6">${days[0].slice(5).replace('-', '/')}</text><text x="298" y="72" text-anchor="end" font-size="9" fill="currentColor" opacity=".6">today</text></svg>`; };
    const legend = top.length > 1 ? `<div style="display:flex;gap:10px;flex-wrap:wrap;font-size:11px;opacity:.75;margin-top:2px">${top.map((g) => `<span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${col(g)};margin-right:4px"></i>${esc(g)}</span>`).join('')}${games.length > 3 ? `<span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${GM_COL[3]};margin-right:4px"></i>Other</span>` : ''}</div>` : '';
    const wkRows = Object.entries(wkBy).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([g, m]) => `<div class="fv-l" style="display:block"><div style="display:flex;justify-content:space-between"><span>${esc(g)}</span><b style="font-variant-numeric:tabular-nums">${funMins(m)}</b></div><div style="height:4px;border-radius:2px;background:rgba(127,127,127,.15);margin-top:4px"><div style="height:100%;width:${Math.round((100 * m) / (wk || 1))}%;border-radius:2px;background:${col(g)}"></div></div></div>`).join('');
    const recentSet = new Set(daily.filter((x) => x.date >= days[12]).map((x) => x.name));
    const dormant = titles.filter((t) => !recentSet.has(t.name) && !hide.has(t.name) && t.minutes >= 30).sort((a, b) => b.minutes - a.minutes).slice(0, 4);
    const overview = `<div class="fn-g">${tile('Today', funMins(td))}${tile('Last 2 days', funMins(two))}${tile('This week', funMins(wk), pwk || wk ? `${dw >= 0 ? '↑' : '↓'} ${funMins(Math.abs(dw))} vs last wk` : '')}`
      + `${tile('Top game', wkTop ? esc(wkTop[0]) : '—', wkTop ? funMins(wkTop[1]) : '')}${tile('Lifetime', `${Math.round(lifeAll / 60)}h`, `${titles.length} games`)}${fnAll ? tile('Fortnite kills', fnAll.k, `${fnAll.m} matches`) : tile('Games this week', Object.keys(wkBy).length)}</div>`
      + `<div class="fv-k fn-h">Last 14 days</div>${bars(any)}${legend}${wkRows ? `<div class="fv-k fn-h">This week by game</div>${wkRows}` : ''}`
      + (dormant.length ? `<div class="fv-k fn-h">Pick back up</div>${dormant.map((t) => line(esc(t.name), `${Math.round(t.minutes / 60)}h · ${t.lastPlayed ? new Date(t.lastPlayed).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '—'}`, act('hide-game', t.name, 'Hide', 'fv-x'))).join('')}` : '')
      + (hide.size ? `<div class="fv-bs" style="margin-top:10px">${act('unhide-games', '', `Show ${hide.size} hidden`)}</div>` : '');
    const chipGames = games.slice(0, 4); if (fnAll && !chipGames.some((g) => /fortnite/i.test(g))) chipGames.unshift('Fortnite');
    const gameView = (g) => { const is = (x) => x === g, t = titles.find((x) => x.name === g) ?? {}, gw = mins(is, 7), gp = mins(is, 0, 7);
      const tiles = `<div class="fn-g">${tile('Today', funMins(mins(is, 13)))}${tile('This week', funMins(gw), gp || gw ? `${gw - gp >= 0 ? '↑' : '↓'} ${funMins(Math.abs(gw - gp))} vs last wk` : '')}${tile('Lifetime', t.minutes ? `${Math.round(t.minutes / 60)}h` : '—', t.days ? `${t.days} days played` : '')}</div>`;
      if (/fortnite/i.test(g) && fn?.latest) return `${tiles}<div class="fv-k fn-h">Fortnite.gg</div>${fnDeep(fn, n, esc)}`;
      return `${tiles}<div class="fv-k fn-h">Last 14 days</div>${bars(is)}<div style="font-size:12px;opacity:.6;margin-top:6px">${t.firstPlayed ? `Since ${new Date(t.firstPlayed).toLocaleDateString([], { month: 'short', year: 'numeric' })}` : ''}${t.lastPlayed ? ` · last played ${new Date(t.lastPlayed).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}` : ''}</div>`; };
    const views = [['all', 'Overview', overview], ...chipGames.map((g) => [g, g, gameView(g)])];
    return `<div class="fn-chips">${views.map(([k, l], i) => `<button type="button" class="fv-b fn-c${i ? '' : ' on'}" data-gm="${esc(k)}">${esc(l)}</button>`).join('')}</div>`
      + views.map(([k, , h], i) => `<div class="gm-view" data-gmode="${esc(k)}"${i ? ' hidden' : ''}>${h}</div>`).join('');
  }
  // Fortnite deep look (owner Dec 30: "better UI for deeper look-ins"): mode switcher, stat grid with the last session's change,
  // kills-per-match trend, Switch Fortnite minutes per day, expandable sessions and plain insights. Pure HTML/SVG for the sealed view;
  // the mode chips are wired by funViewMain (data-fnm). Every number comes from the Fortnite log or the Switch history — nothing invented.
  function fnDeep(fn, n, esc) {
    const modes = fn?.latest?.modes ?? {}, ents = (fn?.entries ?? []).slice().reverse(), sess = ents.filter((e) => e.delta && Object.keys(e.delta).length);
    const sum = (o) => Object.values(o).reduce((a, m) => ({ matches: a.matches + (m.matches || 0), kills: a.kills + (m.kills || 0), wins: a.wins + (m.wins || 0), time: a.time + (m.time || 0) }), { matches: 0, kills: 0, wins: 0, time: 0 });
    const played = Object.entries(modes).filter(([, m]) => m.matches), views = [['all', 'All modes', sum(modes), sess.length ? sum(sess.at(-1).delta) : null], ...played.map(([k, m]) => [k, FN_MODES[k] ?? k, m, sess.at(-1)?.delta?.[k] ?? null])];
    const sign = (v) => (v > 0 ? `+${v}` : `${v}`), C = { up: '#3fbf7f', down: '#e0a030' };
    const tile = (label, value, d) => `<div class="fn-t"><div class="fv-k">${label}</div><div class="fn-v">${value}</div>${d ? `<div class="fn-d">${d}</div>` : '<div class="fn-d">&nbsp;</div>'}</div>`;
    const grid = (m, d) => { const kpm = m.matches ? m.kills / m.matches : null, wr = m.matches ? (100 * m.wins) / m.matches : null;
      const dk = d && d.matches ? d.kills / d.matches : null, trend = dk != null && kpm != null ? (dk > kpm + 0.05 ? 'up' : dk < kpm - 0.05 ? 'down' : '') : '';
      return `<div class="fn-g">${tile('Kills', m.kills, d?.kills ? sign(d.kills) : '')}${tile('Matches', m.matches, d?.matches ? sign(d.matches) : '')}${tile('Wins', m.wins, d?.wins ? sign(d.wins) : '')}`
        + `${tile('Kills/match', kpm == null ? '—' : kpm.toFixed(1), dk != null ? `<span style="color:${C[trend] || 'inherit'}">${dk.toFixed(1)}${trend === 'up' ? ' ↑' : trend === 'down' ? ' ↓' : ''}</span>` : '')}${tile('Win rate', wr == null ? '—' : `${wr.toFixed(wr && wr < 10 ? 1 : 0)}%`, '')}${tile('Time', funMins(m.time || 0), d?.time ? `${sign(d.time)}m` : '')}</div>`; };
    const chips = views.length > 2 ? `<div class="fn-chips">${views.map(([k, l], i) => `<button type="button" class="fv-b fn-c${i ? '' : ' on'}" data-fnm="${k}">${esc(l)}</button>`).join('')}</div>` : '';
    const blocks = views.map(([k, , m, d], i) => `<div class="fn-mode" data-fnmode="${k}"${i ? ' hidden' : ''}>${grid(m, d)}</div>`).join('');
    // kills per match per session vs the running average
    const pts = sess.map((e) => { const t = sum(e.delta); return t.matches > 0 ? { at: e.at, v: t.kills / t.matches } : null; }).filter(Boolean).slice(-12);
    const all = sum(modes), avg = all.matches ? all.kills / all.matches : null;
    let trendSvg;
    if (pts.length >= 2) { const hi = Math.max(...pts.map((p) => p.v), avg ?? 0) * 1.15 || 1, X = (i) => 8 + (i * 284) / (pts.length - 1), Y = (v) => 82 - (v / hi) * 72;
      trendSvg = `<svg viewBox="0 0 300 92" style="width:100%;height:auto;display:block" aria-label="Kills per match by session">${avg != null ? `<line x1="0" x2="300" y1="${Y(avg).toFixed(1)}" y2="${Y(avg).toFixed(1)}" stroke="rgba(127,127,127,.55)" stroke-dasharray="4 4"/><text x="298" y="${(Y(avg) - 3).toFixed(1)}" text-anchor="end" font-size="9" fill="currentColor" opacity=".6">avg ${avg.toFixed(1)}</text>` : ''}`
        + `<polyline fill="none" stroke="#5b9cf5" stroke-width="2.2" stroke-linejoin="round" points="${pts.map((p, i) => `${X(i).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ')}"/>${pts.map((p, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="3" fill="${avg != null && p.v >= avg ? C.up : C.down}"/>`).join('')}</svg>`; }
    else trendSvg = `<div class="fn-empty">Shows after 2 logged sessions${sess.length ? ' (1 so far)' : ''}. Each dot is one session, green above your average and orange below.</div>`;
    // Switch Fortnite minutes per day (real history, 14 days)
    const dkey = (o) => { const d = new Date(); d.setDate(d.getDate() - o); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const byDay = {}; for (const x of n?.daily ?? []) if (/fortnite/i.test(x.name)) byDay[x.date] = (byDay[x.date] ?? 0) + x.minutes;
    const days = Array.from({ length: 14 }, (_, i) => [dkey(13 - i), byDay[dkey(13 - i)] ?? 0]), top = Math.max(60, ...days.map(([, v]) => v)), wk = days.slice(7).reduce((a, [, v]) => a + v, 0), pwk = days.slice(0, 7).reduce((a, [, v]) => a + v, 0);
    const barsSvg = `<svg viewBox="0 0 300 74" style="width:100%;height:auto;display:block" aria-label="Fortnite minutes per day">${days.map(([d, v], i) => { const h = v ? Math.max(3, (v / top) * 56) : 2; return `<rect x="${(i * 300) / 14 + 2}" y="${(60 - h).toFixed(1)}" width="${300 / 14 - 4}" height="${h.toFixed(1)}" rx="2.5" fill="${v ? '#5b9cf5' : 'rgba(127,127,127,.25)'}"><title>${d}: ${funMins(v)}</title></rect>`; }).join('')}<text x="2" y="72" font-size="9" fill="currentColor" opacity=".6">${days[0][0].slice(5).replace('-', '/')}</text><text x="298" y="72" text-anchor="end" font-size="9" fill="currentColor" opacity=".6">today</text></svg>`;
    const life = (n?.titles ?? []).find((t) => /fortnite/i.test(t.name));
    // sessions, newest first, each unfolds
    const sessRows = sess.slice().reverse().slice(0, 10).map((e, i, arr) => { const t = sum(e.delta), prev = ents[ents.indexOf(e) - 1], swm = prev?.switchMin != null && e.switchMin != null ? e.switchMin - prev.switchMin : null;
      const kpm = t.matches ? t.kills / t.matches : null, tr = kpm != null && avg != null ? (kpm > avg + 0.05 ? 'up' : kpm < avg - 0.05 ? 'down' : '') : '';
      return `<details class="fn-s"${i ? '' : ' open'}><summary><b>${esc([t.matches && `${sign(t.matches)} matches`, t.kills && `${sign(t.kills)} kills`, t.wins && `${sign(t.wins)} win${Math.abs(t.wins) === 1 ? '' : 's'}`].filter(Boolean).join(' · ') || 'Rank change')}</b>${tr ? ` <span style="color:${C[tr]}">${tr === 'up' ? '↑' : '↓'}</span>` : ''}<span class="fn-when">${esc(new Date(e.at).toLocaleString([], { weekday: 'short', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span></summary>`
        + `<div class="fn-sd">${Object.entries(e.delta).map(([k, d]) => `<div class="fn-sr"><span>${esc(FN_MODES[k] ?? k)}</span><span>${[d.matches && `${sign(d.matches)} m`, d.kills && `${sign(d.kills)} k`, d.wins && `${sign(d.wins)} w`, d.rank && esc(d.rank.join(' → '))].filter(Boolean).join(' · ') || '—'}</span></div>`).join('')}`
        + `${kpm != null ? `<div class="fn-sr"><span>Kills / match</span><span>${kpm.toFixed(1)}${avg != null ? ` vs avg ${avg.toFixed(1)}` : ''}</span></div>` : ''}${swm ? `<div class="fn-sr"><span>Switch time since last log</span><span>${funMins(swm)}${t.kills ? ` · ${(t.kills / (swm / 60)).toFixed(1)} kills/hr` : ''}</span></div>` : ''}</div></details>`; }).join('');
    // insights from what's logged
    const ins = []; if (sess.length) { const best = sess.reduce((b, e) => (sum(e.delta).kills > sum(b.delta).kills ? e : b)); ins.push(`Best session: <b>${sum(best.delta).kills} kills</b> on ${esc(new Date(best.at).toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' }))}`); }
    const wkS = sess.filter((e) => Date.now() - Date.parse(e.at) < 7 * 864e5).map((e) => sum(e.delta)), wkT = wkS.reduce((a, t) => ({ m: a.m + t.matches, k: a.k + t.kills, w: a.w + t.wins }), { m: 0, k: 0, w: 0 });
    if (wkT.m) ins.push(`Last 7 days: <b>${wkT.m} matches · ${wkT.k} kills · ${wkT.w} win${wkT.w === 1 ? "" : "s"}</b>${avg != null ? ` (${(wkT.k / wkT.m).toFixed(1)} kills/match vs ${avg.toFixed(1)} overall)` : ''}`);
    ins.push(`Switch Fortnite: <b>${funMins(wk)}</b> this week vs ${funMins(pwk)} the week before${life ? ` · ${Math.round(life.minutes / 60)}h lifetime` : ''}`);
    const st = fn?.waitingForSite ? 'Waiting for Fortnite.gg to catch up with your last Switch session.' : `Logs a session when your Switch shows new Fortnite time${fn?.lastReadAt ? ` · checked ${esc(new Date(fn.lastReadAt).toLocaleString([], { hour: 'numeric', minute: '2-digit' }))}` : ''}.`;
    return `${chips}${blocks}${sess.length ? '<div style="font-size:11px;opacity:.55;margin-top:4px">Small numbers = your last session</div>' : ''}<div class="fn-ins">${ins.map((x) => `<div>${x}</div>`).join('')}</div>`
      + `<div class="fv-k fn-h">Kills per match · by session</div>${trendSvg}<div class="fv-k fn-h">Switch Fortnite time · 14 days</div>${barsSvg}`
      + `<div class="fv-k fn-h">Sessions</div>${sessRows || '<div class="fn-empty">Baseline saved. Your next session shows up here with every gain and drop.</div>'}<div style="font-size:12px;opacity:.55;margin-top:10px">${st} Fortnite.gg counts only matches it has seen since it started tracking you.</div>`;
  }
  function funItems(n, mem, mus, at = new Date(), fn = null) {
    const hr = at.getHours(), off = [1, 2].includes(at.getDay()), items = [], day = (o) => { const d = new Date(at); d.setDate(d.getDate() - o); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const evening = hr >= 22 || hr < 2 || off && hr >= 12;
    const recent = (n?.daily ?? []).filter((x) => x.date === day(0) || x.date === day(1));
    if (recent.length) { const by = {}; for (const x of recent) (by[x.name] ??= { name: x.name, today: 0, yday: 0 })[x.date === day(0) ? 'today' : 'yday'] += x.minutes;
      const top = Object.values(by).sort((a, b) => b.today + b.yday - a.today - a.yday)[0];
      items.push({ k: 'switch', text: `${top.name} · ${top.today ? funMins(top.today) + ' today' : funMins(top.yday) + ' yesterday'}`, score: 50 + (evening ? 30 : 0) }); }
    const fl = fnLast(fn); // Fortnite: the latest logged change (fortnite.gg) — growth or loss since the session before
    if (fl) items.push({ k: 'switch', sub: 'fn', text: fl.text, score: 52 + (evening ? 30 : 0) + (at - Date.parse(fl.at) < 6 * 3600e3 ? 15 : 0) });
    const recentNames = new Set(recent.map((x) => x.name));
    const hidden = funSet('ct-fun-hide'), dormant = (n?.titles ?? []).filter((t) => !recentNames.has(t.name) && !hidden.has(t.name) && t.minutes >= 30 && t.lastPlayed && at - Date.parse(t.lastPlayed) > 2 * 864e5).sort((a, b) => b.minutes - a.minutes)[0];
    if (dormant) items.push({ k: 'rec', text: `Pick back up · ${dormant.name}`, score: 25 + (off ? 20 : 0), name: dormant.name });
    const g = mem?.groups?.[0];
    if (g) { const seen = localStorage.getItem('ct-fun-mem') === day(0);
      items.push({ k: 'memory', text: `${g.yearsAgo} year${g.yearsAgo > 1 ? 's' : ''} ago today · ${mem.groups.reduce((a, x) => a + x.count, 0)} photos`, score: 55 + (seen ? 0 : 35), cover: g.items[0]?.id }); }
    const fav = mus?.[0];
    if (fav) { const commute = hr === 12 || hr === 22; items.push({ k: 'music', text: `Play ${fav.artist}${fav.plays ? ` · ${fav.plays} plays` : ''}`, score: 40 + (commute ? 35 : 0), art: fav.art, artist: fav.artist }); }
    const kOff = funSet('ct-fun-off'); return items.filter((x) => !kOff.has(x.k)).sort((a, b) => b.score - a.score);
  }
  const funShow = () => {
    clearTimeout(funTimer); const L = funData.items; if (!L.length) { setGl(glFun, '', ''); return; }
    const it = L[funAt % L.length], cov = glFun.querySelector('.ct-isl-mu-cov');
    setGl(glFun, it.text, it.k === 'memory' ? 'ok' : '');
    const img = it.k === 'memory' && it.cover ? `/local/photos/thumb/${it.cover}` : it.k === 'music' && /^[\w.:-]{1,120}$/.test(it.art || '') ? `/local/music/art/${it.art}` : '';
    cov.style.backgroundImage = img ? `url("${img}")` : ''; cov.innerHTML = img ? '' : GL_ICON.fun;
    if (deck[deckAt] === glFun && !glFun.classList.contains('is-off')) glRoll(glFun);
    if (L.length > 1) funTimer = setTimeout(() => { funAt++; if (!document.hidden && !glFun.classList.contains('is-off')) glFun.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 420 }); funShow(); }, 8000 + it.score * 60);
  };
  addEventListener('ct-fun-act', (e) => { const a = e.detail;
    const { op, id } = a, PH = /^[0-9a-f-]{36}$/i;
    if (op === 'hide-game' && id) { const s = funSet('ct-fun-hide'); s.add(id); funSave('ct-fun-hide', s); return funRefresh(); }
    if (op === 'unhide-games') { funSave('ct-fun-hide', new Set()); return funRefresh(); }
    if (op === 'kind' && ['switch', 'memory', 'rec', 'music'].includes(id)) { const s = funSet('ct-fun-off'); s.has(id) ? s.delete(id) : s.add(id); funSave('ct-fun-off', s); return funRefresh(); }
    if (op === 'fav-photo' && PH.test(id)) { post('/local/photos/api/manage', { action: 'favorite', ids: [id], value: a.value !== false }).catch(() => {}); return; }
    if (op === 'hide-photo' && PH.test(id)) { post('/local/photos/api/manage', { action: 'memoryHide', ids: [id] }).then(() => loadFun()).catch(() => {}); for (const g of funData.mem?.groups ?? []) { g.items = g.items.filter((x) => x.id !== id); g.count = g.items.length; } if (funData.mem) funData.mem.groups = funData.mem.groups.filter((g) => g.count); funRefresh(); }
  });
  async function loadFun() {
    const [n, mem, mf, fn] = await Promise.all([getJ('/local/nintendo/play?days=14'), getJ(`/local/photos/api/memories?date=${glDay()}`), getJ('/local/music/api/albums?type=frequent'), getJ('/local/fortnite/log?limit=30')]);
    funData = { n, mem, fn, mus: mf?.albums ?? [], items: funItems(n, mem, mf?.albums ?? [], new Date(), fn) }; funAt = 0; funShow();
    if (mem?.groups?.length && funThumbs.date !== mem.date) { const ids = mem.groups.flatMap((g) => g.items.slice(0, 4).map((x) => x.id)).slice(0, 8);
      const urls = await Promise.all(ids.map((id) => dataUrl(`/local/photos/thumb/${id}`))); funThumbs = { date: mem.date, map: Object.fromEntries(ids.map((id, i) => [id, urls[i]]).filter(([, u]) => u)) }; }
  }
  async function loadGlances() {
    loadFun().then(() => showDeck()).catch(() => {});
    const [h, w, g] = await Promise.all([getJ(`/local/health/api/summary?date=${glDay()}`), getJ(`/local/health/api/week?date=${glDay()}`), getJ('/local/notify/glance')]);
    glData = { h, w, g };
    const s = h?.sleep, r = h?.ring, hp = [], bed = healthPlan(g).bed;
    if (bed && bed - Date.now() > 0 && bed - Date.now() < 18 * 3600e3) hp.push(`Bed in ${hmin((bed - Date.now()) / 6e4)}`);
    if (s?.asleepMin != null && !s.stale) hp.push(`${hmin(s.asleepMin)} slept`); if (r?.steps != null && !r.stale) hp.push(`${(r.steps / 1000).toFixed(1)}k steps`);
    const avg = g?.sleep?.avg; setGl(glHealth, hp.join(' · '), avg != null && avg < 360 || s?.asleepMin != null && s.asleepMin < 360 ? 'warn' : 'ok');
    glHealth.querySelector('.ct-isl-mu-cov').innerHTML = s?.asleepMin != null && !s.stale ? sleepRing(s.asleepMin / 450) : GL_ICON.health;
    const m = g?.money; if (m) m.pay = payFrom(m); const pay = m?.pay, pillTone = m?.stale && pay?.tone !== 'bad' ? 'warn' : (pay?.tone ?? '');
    const rg = m?.ring, tdy = m?.today, lead = tdy && tdy.plan != null ? `${moneyUsd(tdy.spendable ?? 0)} left today` : rg ? (rg.short > 0 ? `Short ${moneyUsd(rg.short)}` : rg.cushion > 0 ? `Covered +${moneyUsd(rg.cushion)}` : 'Covered') : (m ? moneyUsd(m.cash ?? 0) : '');
    setGl(glMoney, m ? [lead, pay?.text, m.stale ? 'stale' : ''].filter(Boolean).join(' · ') : '', pillTone);
    glMoney.querySelector('.ct-isl-mu-cov').innerHTML = m?.ring ? moneyRing(m.ring) : GL_ICON.money;
    setGl(glNext, nextTxt(g), g?.next?.ot ? 'warn' : '');
    showDeck();
  }
  // The view behind each glance: built here from the same numbers, opened by the chat pane as a sheet (views are sealed, so data is embedded).
  const J = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
  function glanceSrc(k) {
    const { h, w, g } = glData, out = [];
    if (k === 'health') {
      // Health overlay (owner Dec 30): bedtime countdown first (with caffeine and wind-down), then Sleep and Body side by side;
      // tap a card for its detail in place. One kit.html piece so the fit-one-screen fold never splits it. Data: watch summary + week + sleep plan.
      const s = h?.sleep, r = h?.ring ?? {}, wt = h?.watch ?? {}, src = (s?.source ?? r.source) === 'ring' ? 'Ultrahuman ring' : 'Galaxy Watch';
      const C = { ok: '#3fbf7f', warn: '#f0a030', bad: '#ff6b5f', mute: 'rgba(127,127,127,.7)' }, GOAL = 450, now = Date.now();
      const pl = healthPlan(g), sl = g?.sleep ?? {}, days = (w?.days ?? []);
      const nights = days.filter((d) => d.sleepMin != null), debt = nights.reduce((a, d) => a + Math.max(0, GOAL - d.sleepMin), 0);
      const avg = sl.avg ?? (nights.length ? nights.reduce((a, d) => a + d.sleepMin, 0) / nights.length : null);
      const sTone = (m) => m == null ? 'mute' : m < 360 ? 'bad' : m < 420 ? 'warn' : 'ok';
      const left = pl.bed ? pl.bed - now : null, timer = left == null ? '—' : left <= 0 ? 'Now' : hmin(left / 6e4);
      const cafPast = pl.caf && pl.caf <= now, sub = [pl.caf && (cafPast ? 'No more caffeine' : `Last caffeine ${tclock(pl.caf)}`), pl.wind && pl.wind > now && `wind down ${tclock(pl.wind)}`].filter(Boolean).join(' · ');
      const wake = (g?.upcoming ?? []).find((u) => u.title === 'Bedtime')?.body ?? '';
      const day = (d) => new Date(d + 'T12:00').toLocaleDateString([], { weekday: 'narrow' });
      const bars = (rows, goal, fmt) => { const max = Math.max(goal, ...rows.map((x) => x[1] ?? 0)) || 1;
        return `<div style="position:relative;display:flex;gap:6px;align-items:flex-end;height:74px;margin-top:6px"><div style="position:absolute;left:0;right:0;bottom:${(goal / max * 60 + 14).toFixed(0)}px;border-top:1px dashed rgba(127,127,127,.45)"></div>${rows.map(([l, v, tone]) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px"><div title="${v == null ? 'no data' : fmt(v)}" style="width:100%;max-width:22px;height:${v == null ? 2 : Math.max(3, v / max * 60).toFixed(0)}px;border-radius:4px;background:${v == null ? 'rgba(127,127,127,.25)' : C[tone]}"></div><span style="font-size:10px;opacity:.55">${l}</span></div>`).join('')}</div>`; };
      const line = (t, v, tone) => `<div style="display:flex;gap:8px;align-items:center;padding:7px 0;border-top:1px solid rgba(127,127,127,.14);font-size:14px"><i style="width:7px;height:7px;border-radius:50%;background:${C[tone] ?? C.mute}"></i><span style="flex:1">${t}</span><b style="font-variant-numeric:tabular-nums">${v}</b></div>`;
      // Sleep detail
      const st = s?.stages ?? {}, staged = (st.deep || 0) + (st.rem || 0) + (st.awake || 0) > 0;
      const sleepMore = (s?.asleepMin != null ? `<div style="font-size:13px;opacity:.75">${s.start ? `${tclock(s.start * 1000)} – ${tclock(s.end * 1000)}` : ''}${s.hr ? ` · sleeping HR ${s.hr}` : ''}</div>
        <div style="height:8px;border-radius:5px;background:rgba(127,127,127,.18);margin:8px 0 2px;overflow:hidden"><div style="height:100%;width:${Math.min(100, s.asleepMin / GOAL * 100).toFixed(0)}%;background:${C[sTone(s.asleepMin)]}"></div></div><div style="font-size:12px;opacity:.6">${Math.round(s.asleepMin / GOAL * 100)}% of 7.5h goal</div>` : '<div style="opacity:.7">No sleep recorded last night.</div>')
        + (staged ? `<div style="font-size:12px;opacity:.7;margin-top:6px">Deep ${hmin(st.deep)} · REM ${hmin(st.rem)} · light ${hmin(st.light)} · awake ${hmin(st.awake)}</div>` : '')
        + (nights.length > 1 ? `<div style="font-size:12px;opacity:.65;margin-top:10px">This week · dashed line = 7.5h</div>${bars(days.map((d) => [day(d.date), d.sleepMin, sTone(d.sleepMin)]), GOAL, (v) => hmin(v))}` : '')
        + (debt > 0 ? line('Sleep owed this week', hmin(debt), debt > 600 ? 'bad' : 'warn') : '');
      // Body detail
      const hs = (wt.hrSeries ?? []).map((x) => x[1]).filter((v) => v > 0);
      const spark = hs.length > 2 ? (() => { const lo = Math.min(...hs), hi = Math.max(...hs), n = hs.length; const pts = hs.map((v, i) => `${(i / (n - 1) * 300).toFixed(1)},${(38 - (v - lo) / Math.max(1, hi - lo) * 34).toFixed(1)}`).join(' ');
        return `<div style="font-size:12px;opacity:.65;margin-top:2px">Heart rate today · ${lo}–${hi} bpm</div><svg viewBox="0 0 300 40" preserveAspectRatio="none" style="width:100%;height:44px;display:block;margin-top:4px"><polyline points="${pts}" fill="none" stroke="#ff6b5f" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`; })() : '';
      const stepDays = days.filter((d) => d.steps != null);
      const bodyMore = spark
        + [r.hrAvg != null && line('Average heart rate', `${r.hrAvg} bpm`, 'mute'), r.spo2 != null && line('Blood oxygen', `${r.spo2}%`, r.spo2 >= 95 ? 'ok' : 'warn'), (wt.distanceKm ?? null) != null && line('Distance', `${(wt.distanceKm * 0.621).toFixed(1)} mi`, 'mute'), r.activeKcal != null && line('Active calories', `${r.activeKcal} kcal`, 'mute')].filter(Boolean).join('')
        + (stepDays.length > 1 ? `<div style="font-size:12px;opacity:.65;margin-top:10px">Steps this week · dashed line = 10k</div>${bars(days.map((d) => [day(d.date), d.steps, d.steps == null ? 'mute' : d.steps >= 10000 ? 'ok' : d.steps >= 5000 ? 'warn' : 'bad']), 10000, (v) => v.toLocaleString())}` : '');
      const card = (id, label, value, sub2, tone) => `<label for="${id}" class="hv-c"><div style="font-size:12px;opacity:.65">${label}</div><div style="font-size:26px;font-weight:750;line-height:1.1;margin:3px 0 1px;color:${C[tone]};font-variant-numeric:tabular-nums">${value}</div><div style="font-size:12px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${sub2}</div><span class="hv-chev">›</span></label>`;
      const syncTxt = wt.lastSyncAt ? `synced ${ageTxt(Date.parse(wt.lastSyncAt))}` : r.syncedAt ? `synced ${ageTxt(r.syncedAt * 1000)}` : '';
      const hasSleep = s?.asleepMin != null && !s.stale;
      const html = `<style>.hv-x{position:absolute;opacity:0;pointer-events:none}.hv-row{display:flex;gap:8px;margin-top:8px}.hv-c{position:relative;flex:1;min-width:0;padding:12px;border-radius:16px;background:rgba(127,127,127,.10);cursor:pointer;-webkit-tap-highlight-color:transparent}.hv-chev{position:absolute;right:12px;top:10px;opacity:.4;transition:transform .2s}.hv-m{display:none;margin-top:8px;padding:10px 12px;border-radius:16px;background:rgba(127,127,127,.06)}#hv-s:checked~.hv-row label[for=hv-s],#hv-b:checked~.hv-row label[for=hv-b]{box-shadow:inset 0 0 0 1.5px rgba(127,127,127,.45)}#hv-s:checked~.hv-row label[for=hv-s] .hv-chev,#hv-b:checked~.hv-row label[for=hv-b] .hv-chev{transform:rotate(90deg)}#hv-s:checked~.hv-ms,#hv-b:checked~.hv-mb{display:block}</style>`
        + `<div style="padding:16px;border-radius:20px;background:rgba(127,127,127,.10)"><div style="display:flex;justify-content:space-between;font-size:13px;opacity:.65"><span>${left != null && left <= 0 ? 'Bedtime' : 'Bed in'}</span><span>${src}${syncTxt ? ' · ' + syncTxt : ''}</span></div><div id="hv-timer" style="font-size:52px;font-weight:800;line-height:1;margin:8px 0 6px;letter-spacing:-.02em;color:${C[left != null && left <= 0 ? 'warn' : avg != null && avg < 360 ? 'warn' : 'ok']};font-variant-numeric:tabular-nums">${timer}</div><div style="font-size:14px;opacity:.75">${pl.bed ? `${tclock(pl.bed)}${wake ? ' · ' + wake.toLowerCase() : ''}` : 'No sleep plan set'}</div>${sub ? `<div style="margin-top:6px;font-size:13px;opacity:.7">${sub}</div>` : ''}${avg != null && avg < 360 ? `<div style="margin-top:8px;font-size:13px;color:${C.warn}"><b>Averaging ${hmin(avg)}</b> over ${sl.nights ?? nights.length} nights. Tonight counts.</div>` : ''}</div>`
        + `<input type="checkbox" id="hv-s" class="hv-x"><input type="checkbox" id="hv-b" class="hv-x">`
        + `<div class="hv-row">${card('hv-s', 'Sleep · last night', hasSleep ? hmin(s.asleepMin) : '—', avg != null ? `avg ${hmin(avg)} · goal 7h 30m` : 'goal 7h 30m', hasSleep ? sTone(s.asleepMin) : 'mute')}${card('hv-b', 'Body · today', r.steps != null ? `${(r.steps / 1000).toFixed(1)}k` : '—', [r.steps != null && 'steps', r.hrLast != null && `HR ${r.hrLast} now`].filter(Boolean).join(' · ') || 'no watch data', r.steps == null ? 'mute' : r.steps >= 10000 ? 'ok' : r.steps >= 5000 ? 'warn' : 'mute')}</div>`
        + `<div class="hv-m hv-ms">${sleepMore}</div><div class="hv-m hv-mb">${bodyMore || '<div style="opacity:.7">No watch data yet today.</div>'}</div>`;
      out.push(`kit.html(${J(`<div class="hv">${html}</div>`)});`);
      if (pl.bed) out.push(`(() => { const at = ${pl.bed}, el = document.getElementById("hv-timer"); const tick = () => { const l = at - Date.now(); if (!el) return; if (l <= 0) { el.textContent = "Now"; return; } const h = Math.floor(l / 36e5), m = Math.floor(l % 36e5 / 6e4); el.textContent = h + "h " + String(m).padStart(2, "0") + "m"; }; tick(); setInterval(tick, 15000); })();`);
      if (s?.stale || r.stale) out.push('kit.note("**Stale:** the watch has not synced recently, so these may be old.", "warn");');
      out.push('kit.open([["Full health page", "/local/health"]]);');
    } else if (k === 'fun') {
      // Fun overlay (owner Dec 30: "clicking needs to work and manage"): the best item leads; Switch, Memories and Music cards unfold in place
      // (tap again folds). Inside: hide a game from picks, open/favourite/hide a memory photo, Play/Shuffle open the island player, and
      // chips choose what the island cycles. Taps post { funAct } to the page, which saves them; the view updates itself at once.
      const { n, mem, fn, mus = [], items = [] } = funData, top = items[0], hide = funSet('ct-fun-hide'), off = funSet('ct-fun-off');
      try { localStorage.setItem('ct-fun-mem', glDay()); } catch {}
      const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
      const dd = (o) => { const d = new Date(); d.setDate(d.getDate() - o); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
      const two = (n?.daily ?? []).filter((x) => x.date === dd(0) || x.date === dd(1)), twoMin = two.reduce((a, x) => a + x.minutes, 0);
      const act = (op, id, label, cls = '') => `<button type="button" class="fv-b ${cls}" data-act="${op}" data-id="${esc(id)}">${label}</button>`;
      const line = (t, v, extra = '') => `<div class="fv-l"><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${t}</span><b style="font-variant-numeric:tabular-nums">${v}</b>${extra}</div>`;
      const thumbs = (g) => g.items.filter((x) => funThumbs.map[x.id]).slice(0, 4).map((x) => `<button type="button" class="fv-t" data-photo="${esc(x.id)}" data-y="${g.year}"><img src="${funThumbs.map[x.id]}" alt=""></button>`).join('');
      let hero = '';
      const fnL = fnLast(fn), fnNow = fn?.latest?.modes, kpmTxt = (m) => (m?.matches ? (m.kills / m.matches).toFixed(1) : '—');
      if (top?.k === 'memory' && mem?.groups?.[0]) { const g = mem.groups[0]; hero = `<div class="fv-k">On this day</div><div style="font-size:30px;font-weight:800;margin:4px 0 10px;letter-spacing:-.01em">${g.yearsAgo} year${g.yearsAgo > 1 ? 's' : ''} ago · ${g.year}</div><div class="fv-ts">${thumbs(g)}</div>`; }
      else if (top?.sub === 'fn' && fnL) { const m = fnNow?.[fnL.mode] ?? {}, tone = fnL.d.trend === 'up' ? '#3fbf7f' : fnL.d.trend === 'down' ? '#e0a030' : 'inherit';
        hero = `<div class="fv-k">Fortnite · last session · ${esc(new Date(fnL.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}</div><div style="font-size:26px;font-weight:800;margin:6px 0 4px;letter-spacing:-.01em">${esc(fnDelta(fnL.all) || 'Rank change')}</div>`
          + `<div style="font-size:14px;color:${tone}">${fnL.d.kpm != null ? `${fnL.d.kpm} kills/match${fnL.d.kpmBefore != null ? ` vs ${fnL.d.kpmBefore} before` : ''}${fnL.d.trend === 'up' ? ' ↑' : fnL.d.trend === 'down' ? ' ↓' : ''}` : ''}</div><div style="font-size:13px;opacity:.65;margin-top:4px">Now ${m.matches ?? 0} matches · ${m.kills ?? 0} kills · ${m.wins ?? 0} wins · ${esc(m.rank || '')}</div>`; }
      else if (top?.k === 'switch' && two.length) { const by = {}; for (const x of two) by[x.name] = (by[x.name] ?? 0) + x.minutes; const [nm, mi] = Object.entries(by).sort((a, b) => b[1] - a[1])[0];
        hero = `<div class="fv-k">Gaming · last 2 days</div><div style="font-size:40px;font-weight:800;margin:6px 0 4px;letter-spacing:-.02em;font-variant-numeric:tabular-nums">${funMins(twoMin)}</div><div style="font-size:14px;opacity:.75">${esc(nm)} · ${funMins(mi)}</div>`; }
      else if (top?.k === 'music') hero = `<div class="fv-k">Music</div><div style="font-size:28px;font-weight:800;margin:4px 0 12px">${esc(top.artist)}</div><div class="fv-bs">${act('play', top.artist, '▶ Play ' + esc(top.artist), 'fv-p')}${act('play', '', 'Shuffle all')}</div>`;
      else if (top?.k === 'rec') hero = `<div class="fv-k">Pick back up</div><div style="font-size:28px;font-weight:800;margin:4px 0 10px">${esc(top.name)}</div><div class="fv-bs">${act('hide-game', top.name, 'Not now')}</div>`;
      else hero = '<div style="opacity:.7">Nothing new to show yet.</div>';
      const cards = [], panels = [];
      const card = (id, label, value, sub) => cards.push(`<button type="button" class="fv-c" data-fv="${id}"><div class="fv-k">${label}</div><div style="font-size:20px;font-weight:750;line-height:1.15;margin:3px 0 1px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${value}</div><div style="font-size:12px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${sub}</div><span class="fv-chev">›</span></button>`);
      if (n?.titles || fnNow) { const fa = fnNow ? Object.values(fnNow).reduce((a, m) => a + (m.kills || 0), 0) : null, tg = two.length ? Object.entries(two.reduce((a, x) => ((a[x.name] = (a[x.name] ?? 0) + x.minutes), a), {})).sort((a, b) => b[1] - a[1])[0][0] : null;
        card('fv-g', 'Gaming', two.length ? funMins(twoMin) : 'None', [two.length ? `last 2 days · top ${esc(tg)}` : 'last 2 days', fa != null && `Fortnite ${fa} kills${fnL ? ` (${fnDelta(fnL.all)})` : ''}`].filter(Boolean).join(' · '));
        cards.unshift(cards.pop().replace('class="fv-c"', 'class="fv-c" style="grid-column:1/-1"'));
        panels.push(['fv-g', gamingDeep(n, fn, esc, { hide, act, line })]); }
      if (mem?.groups?.length) { const tot = mem.groups.reduce((a, g) => a + g.count, 0); card('fv-m', 'Memories', `${tot} photo${tot > 1 ? 's' : ''}`, mem.groups.map((g) => g.year).join(' · '));
        const gt = (l, v, d = '') => `<div class="fn-t"><div class="fv-k">${l}</div><div class="fn-v">${v}</div><div class="fn-d">${d || '&nbsp;'}</div></div>`;
        panels.push(['fv-m', `<div class="fn-g" style="margin-bottom:8px">${gt('Photos', tot)}${gt('Years', mem.groups.length, mem.groups.map((g) => g.year).join(' · '))}${gt('Oldest', `${Math.max(...mem.groups.map((g) => g.yearsAgo))}y ago`, String(Math.min(...mem.groups.map((g) => g.year))))}</div><div class="fv-big" hidden><img alt=""><div class="fv-bs"></div></div>` + mem.groups.map((g) => `<div class="fv-k" style="margin:6px 0">${g.year} · ${g.yearsAgo} year${g.yearsAgo > 1 ? 's' : ''} ago</div><div class="fv-ts">${thumbs(g)}</div>`).join('')]); }
      if (mus.length) { card('fv-u', 'Music', esc(mus[0].artist), `${mus[0].plays ?? 0} plays`);
        const ut = (l, v, d = '') => `<div class="fn-t"><div class="fv-k">${l}</div><div class="fn-v" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${v}</div><div class="fn-d">${d || '&nbsp;'}</div></div>`;
        panels.push(['fv-u', `<div class="fn-g" style="margin-bottom:8px">${ut('Top artist', esc(mus[0].artist), `${mus[0].plays ?? 0} plays`)}${mus[1] ? ut('Next', esc(mus[1].artist), `${mus[1].plays ?? 0} plays`) : ''}${ut('Plays', mus.reduce((a, x) => a + (x.plays || 0), 0), `top ${mus.length}`)}</div><div class="fv-bs">${mus.slice(0, 4).map((a) => act('play', a.artist, '▶ ' + esc(a.artist))).join('')}${act('play', '', 'Shuffle all')}</div>`]); }
      const kinds = [['switch', 'Gaming'], ['memory', 'Memories'], ['rec', 'Picks'], ['music', 'Music']];
      const css = `<style>.fv button{font:inherit;color:inherit;-webkit-tap-highlight-color:transparent;cursor:pointer}.fv-k{font-size:12px;opacity:.65}.fv-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin-top:8px}.fv-c{position:relative;flex:1;min-width:0;text-align:left;border:0;padding:11px 12px;border-radius:16px;background:rgba(127,127,127,.10)}.fv-c.on{box-shadow:inset 0 0 0 1.5px rgba(127,127,127,.45)}.fv-chev{position:absolute;right:11px;top:9px;opacity:.4;transition:transform .2s}.fv-c.on .fv-chev{transform:rotate(90deg)}.fv-m{display:none;margin-top:8px;padding:10px 12px;border-radius:16px;background:rgba(127,127,127,.06)}.fv-m.on{display:block}.fv-l{display:flex;gap:8px;align-items:center;padding:7px 0;border-top:1px solid rgba(127,127,127,.14);font-size:14px}.fv-b{border:0;border-radius:999px;padding:9px 14px;font-weight:650;background:rgba(127,127,127,.16)}.fv-b.fv-p{background:rgba(127,127,127,.28)}.fv-b.fv-x{padding:5px 10px;font-size:12px;font-weight:600;opacity:.8}.fv-b.done{opacity:.55}.fv-bs{display:flex;gap:8px;flex-wrap:wrap}.fv-ts{display:flex;gap:6px}.fv-t{flex:0 0 calc(25% - 4.5px);min-width:0;padding:0;border:0;background:none;border-radius:12px;overflow:hidden;aspect-ratio:1}.fv-t img{width:100%;height:100%;object-fit:cover;display:block}.fv-t.on{outline:2px solid rgba(127,127,127,.7);outline-offset:-2px}.fv-big{margin-bottom:10px}.fv-big img{width:100%;max-height:260px;object-fit:contain;border-radius:14px;background:rgba(0,0,0,.25);display:block;margin-bottom:8px}.fn-chips{display:flex;gap:6px;overflow-x:auto;margin-bottom:8px;scrollbar-width:none}.fn-c{padding:6px 11px;font-size:12px;white-space:nowrap}.fn-c.on{background:rgba(127,127,127,.34)}.fn-g{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}.fn-t{padding:8px 9px;border-radius:12px;background:rgba(127,127,127,.08);min-width:0}.fn-v{font-size:18px;font-weight:750;font-variant-numeric:tabular-nums;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fn-d{font-size:11px;opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fn-h{margin:12px 0 4px}.fn-ins{margin-top:10px;font-size:13px;line-height:1.45;display:grid;gap:3px}.fn-empty{font-size:13px;opacity:.65;padding:8px 10px;border-radius:12px;background:rgba(127,127,127,.06)}.fn-s{border-top:1px solid rgba(127,127,127,.14);padding:7px 0;font-size:14px}.fn-s summary{cursor:pointer;list-style:none;display:flex;gap:6px;align-items:baseline}.fn-s summary::-webkit-details-marker{display:none}.fn-when{margin-left:auto;font-size:12px;opacity:.6;white-space:nowrap}.fn-sd{margin-top:6px;display:grid;gap:3px}.fn-sr{display:flex;justify-content:space-between;gap:8px;font-size:12px;opacity:.8}.fv-cy{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:12px;font-size:12px}.fv-cy .fv-b{padding:6px 11px;font-size:12px;font-weight:600}.fv-cy .fv-b.off{opacity:.45;text-decoration:line-through}</style>`;
      const html = css + `<div style="padding:16px;border-radius:20px;background:rgba(127,127,127,.10)">${hero}</div>`
        + `<div class="fv-row">${cards.join('')}</div>` + panels.map(([id, h]) => `<div class="fv-m fv-p-${id}">${h}</div>`).join('')
        + `<div class="fv-cy"><span style="opacity:.6">In the island</span>${kinds.map(([id, l]) => act('kind', id, l, off.has(id) ? 'off' : '')).join('')}</div>`;
      out.push(`kit.html(${J(`<div class="fv">${html}</div>`)});`);
      out.push(`(${funViewMain.toString()})();`);
      const opens = [mem?.groups?.length && ['Photos', '/local/photos']].filter(Boolean);
      if (opens.length) out.push(`kit.open(${J(opens)});`);
    } else if (k === 'money') {
      // Money overlay (owner Dec 30): three answers first — spend today, bankroll, days to the next stable pay — then the ring,
      // then detail folded. Every number is the envelope engine's glance (one source with the simulator); nothing is recomputed here.
      const m = g?.money, d = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
      const cents = (n) => `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2).replace(/\.00$/, '')}`;
      if (!m) out.push('kit.title("Money"); kit.note("The envelope engine has no reading yet.", "warn");');
      else {
        const sp = m.spending ?? { need: 0, have: 0, items: [] }, rg = m.ring, td = m.today ?? {}, NAME = { food: 'Food', gas: 'Gas', vapes: 'Vapes', other: 'Other' };
        const payAt = Date.parse(m.nextPayAt || m.pay?.at || ''), hit = (m.forecast?.upcoming ?? []).find((x) => Date.parse(x.at) === payAt) ?? (m.forecast?.upcoming ?? []).find((x) => x.amount > 0);
        const left = Number.isFinite(payAt) ? Math.max(0, payAt - Date.now()) : null, dd = left == null ? null : Math.floor(left / 864e5), hh = left == null ? 0 : Math.floor(left % 864e5 / 36e5);
        const low = m.forecast?.low, dips = !!(low && low.cash < 0 && Date.parse(low.at) > Date.now() && (!Number.isFinite(payAt) || Date.parse(low.at) <= payAt));
        const C = { ok: '#3fbf7f', warn: '#f0a030', bad: '#ff6b5f', mute: 'rgba(127,127,127,.7)' };
        const todayTone = td.plan == null ? 'mute' : (td.spent ?? 0) > td.plan || !td.plan ? 'bad' : td.plan && (td.spent ?? 0) > td.plan * 0.8 ? 'warn' : 'ok';
        const bank = m.moves?.bankroll ?? 0, payTone = m.overLimit || dips ? 'bad' : 'ok';
        // Layout (owner Dec 30): the breather timer is big and first; Today (survive) and Bankroll (opportunities) sit side by side as
        // compact cards; tapping a card unfolds its detail in place under the pair. CSS-only toggles; one kit.html piece so nothing folds.
        let ringHtml = '';
        if (rg) { const cush = `hsl(${Math.round(120 * Math.min(1, Math.max(0, rg.fill)))},70%,48%)`;
          const leg = [['Spent', rg.spent, 'hsl(212,80%,56%)'], [rg.scope === 'day' ? 'Left today' : 'Covered to pay', rg.covered, 'hsl(205,70%,74%)'], [rg.scope === 'day' ? 'Cushion today' : `Cushion · ${Math.round(rg.fill * 100)}% to 3×`, rg.cushion, cush], ['Short', rg.short, 'rgba(127,127,127,.45)']]
            .filter(([, v]) => v > 0).map(([n, v, c]) => `<div style="display:flex;align-items:center;gap:8px;margin:3px 0"><i style="width:9px;height:9px;border-radius:3px;background:${c}"></i><span style="flex:1;opacity:.8">${n}</span><b style="font-variant-numeric:tabular-nums">${cents(v)}</b></div>`).join('');
          ringHtml = `<div style="display:flex;gap:14px;align-items:center"><div style="flex:none">${moneyRing(rg).replace('width:24px;height:24px', 'width:64px;height:64px')}</div><div style="flex:1;font-size:13px">${leg}${rg.unbacked > 0 ? `<div style="font-size:12px;opacity:.6;margin-top:3px">${cents(rg.unbacked)} of cushions not in OnePay yet</div>` : ''}</div></div>`; }
        const days = td.days || 1, mv = m.moves ?? { bankroll: 0, cushion: 0, personal: 0 };
        const line = (t, v, tone) => `<div style="display:flex;gap:8px;align-items:center;padding:7px 0;border-top:1px solid rgba(127,127,127,.14);font-size:14px"><i style="width:7px;height:7px;border-radius:50%;background:${C[tone] ?? C.mute}"></i><span style="flex:1">${t}</span><b style="font-variant-numeric:tabular-nums">${v}</b></div>`;
        const catLines = td.split ? Object.entries(td.split).map(([k, mx]) => { const sp0 = td.spentSplit?.[k] ?? 0; return line(NAME[k] ?? k, `${cents(sp0)} / ${cents(mx)}`, sp0 > mx ? 'bad' : sp0 > mx * 0.8 ? 'warn' : 'ok'); }).join('') + (td.ahead && !td.plan ? `<div style="font-size:12px;opacity:.6;margin-top:6px">From ${td.ahead.from.slice(5)}: ${Object.entries(td.ahead.split).map(([k, v]) => `${NAME[k] ?? k} ${cents(v)}`).join(' · ')}${td.ahead.withUnsure > td.ahead.perDay ? ` · ${cents(td.ahead.withUnsure)}/day if ${(td.unsure ?? []).map((x) => x.what).join(', ')} lands` : ''}</div>` : '') : sp.items.map((x) => line(NAME[x.k] ?? x.k, `${cents(x.have / days)} today`, x.need > x.have ? 'warn' : 'ok')).join('');
        const todayMore = `${ringHtml}<div style="margin-top:8px">${catLines}</div>`;
        const bankMore = `${line('Bankroll · 30%', cents(mv.bankroll), bank > 0 ? 'ok' : 'mute')}${line('Cushion · 15% (never played)', cents(mv.cushion), 'mute')}${line('Personal · 55% (to envelopes)', cents(mv.personal), 'mute')}<div style="font-size:12px;opacity:.6;margin-top:6px">Moves open only after essentials are funded.</div>`;
        const timer = left == null ? '—' : dd ? `${dd}d ${hh}h ${Math.floor(left % 36e5 / 6e4)}m` : `${hh}h ${Math.floor(left % 36e5 / 6e4)}m`;
        const card = (id, label, value, sub, tone) => `<label for="${id}" class="mv-c"><div style="font-size:12px;opacity:.65">${label}</div><div style="font-size:28px;font-weight:750;line-height:1.1;margin:3px 0 1px;color:${C[tone]};font-variant-numeric:tabular-nums">${value}</div><div style="font-size:12px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${sub}</div><span class="mv-chev">›</span></label>`;
        const html = `<style>.mv-x{position:absolute;opacity:0;pointer-events:none}.mv-row{display:flex;gap:8px;margin-top:8px}.mv-c{position:relative;flex:1;min-width:0;padding:12px;border-radius:16px;background:rgba(127,127,127,.10);cursor:pointer;-webkit-tap-highlight-color:transparent}.mv-chev{position:absolute;right:12px;top:10px;opacity:.4;transition:transform .2s}.mv-m{display:none;margin-top:8px;padding:10px 12px;border-radius:16px;background:rgba(127,127,127,.06)}#mv-t:checked~.mv-row label[for=mv-t],#mv-b:checked~.mv-row label[for=mv-b]{box-shadow:inset 0 0 0 1.5px rgba(127,127,127,.45)}#mv-t:checked~.mv-row label[for=mv-t] .mv-chev,#mv-b:checked~.mv-row label[for=mv-b] .mv-chev{transform:rotate(90deg)}#mv-t:checked~.mv-mt,#mv-b:checked~.mv-mb{display:block}</style>`
          + `<div style="padding:16px;border-radius:20px;background:rgba(127,127,127,.10)"><div style="display:flex;justify-content:space-between;font-size:13px;opacity:.65"><span>Next breather</span><span>cash ${cents(m.cash ?? 0)}${m.stale ? ' · stale' : ''}</span></div><div id="mv-timer" style="font-size:52px;font-weight:800;line-height:1;margin:8px 0 6px;letter-spacing:-.02em;color:${C[payTone]};font-variant-numeric:tabular-nums">${timer}</div><div style="font-size:14px;opacity:.75">${hit ? `${hit.what} +$${Math.round(hit.amount)} · ${d(hit.at)}` : 'no stable pay dated'}</div>${dips ? `<div style="margin-top:8px;font-size:13px;color:${C.bad}"><b>Dips to ${cents(low.cash)}</b> on ${d(low.at)} before it lands</div>` : ''}</div>`
          + `<input type="checkbox" id="mv-t" class="mv-x"><input type="checkbox" id="mv-b" class="mv-x">`
          + `<div class="mv-row">${card('mv-t', 'Today', td.plan == null ? '—' : `${cents(td.spendable ?? 0)} <span style="font-size:14px;opacity:.55">left</span>`, td.plan ? `spent ${cents(td.spent ?? 0)} of ${cents(td.plan)}` : td.ahead ? `${cents(td.ahead.perDay)}/day from ${new Date(td.ahead.from + 'T12:00:00').toLocaleDateString([], { weekday: 'short' })}` : 'no pay dated', todayTone)}${card('mv-b', 'Bankroll · play', cents(bank), bank > 0 ? 'ready' : 'after essentials', bank > 0 ? 'ok' : 'mute')}</div>`
          + `<div class="mv-m mv-mt">${todayMore}</div><div class="mv-m mv-mb">${bankMore}</div>`;
        out.push(`kit.html(${J(`<div class="mv">${html}</div>`)});`); // one piece, so the fit-one-screen fold never splits it
        if (Number.isFinite(payAt)) out.push(`(() => { const at = ${payAt}, el = document.getElementById("mv-timer"); const tick = () => { const l = Math.max(0, at - Date.now()), d = Math.floor(l / 864e5), h = Math.floor(l % 864e5 / 36e5), mi = Math.floor(l % 36e5 / 6e4); if (el) el.textContent = d ? d + "d " + h + "h " + mi + "m" : h + "h " + mi + "m"; }; tick(); setInterval(tick, 15000); })();`);
        if (m.stale) out.push('kit.note("**Stale:** the live balance or the engine has not updated recently.", "warn");');
        out.push('kit.open([["Full simulator", "/local/money/sim"]]);');
      }
    } else {
      out.push('kit.title("Next up");');
      const rows = []; if (g?.next) rows.push({ title: g.next.now ? 'On shift now' : g.next.ot ? 'OT shift' : 'Shift', meta: `${dayTxt(Date.parse(g.next.start))} ${tclock(Date.parse(g.next.start))}–${tclock(Date.parse(g.next.end))}`, detail: g.next.where || '', tone: g.next.ot ? 'warn' : '' });
      for (const u of (g?.upcoming ?? []).filter((u) => !HEALTH_ITEMS.has(u.title))) rows.push({ title: u.title, meta: `${dayTxt(Date.parse(u.at))} ${tclock(Date.parse(u.at))}`, detail: u.body || '' });
      if (rows.length) out.push(`kit.rows(${J(rows)});`); else out.push('kit.note("Nothing scheduled in the next day.", "info");');
      if (g?.ot) out.push(`kit.progress(${J(`OT days this month${g.ot.next ? ' · next ' + dayTxt(Date.parse(g.ot.next + 'T12:00:00')) : ''}`)}, ${g.ot.done}, ${g.ot.total});`);
    }
    return out.join('\n');
  }
  // Working card (owner, Dec 27): while an assistant works, the island shows what it's doing and for how long; tap it for the live steps.
  let workPrev = null, workIco = '';
  const deckWork = (label, secs, id) => {
    const was = glWork.dataset.ready === '1', iw = deck.indexOf(glWork);
    if (label && id !== workIco) { workIco = id; glWork.querySelector('.ct-isl-mu-cov').innerHTML = dockIcon(id); }
    setGl(glWork, label, 'work'); if (workTime.textContent !== secs) workTime.textContent = secs;
    if (label && !was) { workPrev = deckAt; deckAt = iw; showDeck(-1); }
    else if (!label && was) { if (deckAt === iw) deckAt = workPrev ?? 1; workPrev = null; showDeck(1); }
  };
  glWork.querySelector('.ct-isl-mu-main').onclick = (e) => { e.stopPropagation(); if (Date.now() - deckSwiped < 450) return; glWork.animate([{ scale: '.9' }, { scale: '1' }], { duration: 480, easing: CT_SPRING }); status.onclick(); };
  for (const c of [glFun, glHealth, glMoney, glNext]) c.querySelector('.ct-isl-mu-main').onclick = (e) => { e.stopPropagation(); if (Date.now() - deckSwiped < 450) return; c.animate([{ scale: '.9' }, { scale: '1' }], { duration: 480, easing: CT_SPRING }); dispatchEvent(new CustomEvent('ct-glance-open', { detail: { kind: c.dataset.k, src: glanceSrc(c.dataset.k) } })); };
  { loadGlances(); setInterval(() => { if (!document.hidden) loadGlances(); }, 5 * 60e3); document.addEventListener('visibilitychange', () => { if (!document.hidden) loadGlances(); }); showDeck(); } // sources answer only for the owner; anything that fails just stays hidden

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
  const linked = (() => { const u = new URL(location.href), chat = u.searchParams.get('chat'), session = u.searchParams.get('session'); if (!['claude', 'antigravity', 'grok', 'codex', 'together', 'local', 'people'].includes(chat)) return null; u.searchParams.delete('chat'); u.searchParams.delete('session'); history.replaceState(history.state, '', u); return { chat, session: /^[0-9a-f-]{36}$/i.test(session ?? '') ? session : null }; })();
  if (linked) { dockTab = linked.chat; if (linked.session) pref(linked.chat === 'claude' ? 'session' : 'session.' + linked.chat, linked.session); }
  const router = createParallelChatRouter({
    initialSession: (provider) => pref(provider === 'claude' ? 'session' : 'session.' + provider) || null,
    remember: (provider, id) => pref(provider === 'claude' ? 'session' : 'session.' + provider, id),
    onVisible: publishNotificationContext,
    onSelect: (provider) => dispatchEvent(new CustomEvent('desktop:chat-provider', { detail: { provider } })),
    mount(options) {
      const surface = el('section', 'ct-chat-surface'); surface.hidden = true;
      surfaces.append(surface);
      if (options.provider === 'people') return mountPeopleChat({ root: surface, toast }); // real people, not an AI
      return mountChatSurface({ ...options, root: surface, toast, sharedTasks: () => serverTasks });
    },
  });
  function go(id) {
    dockTab = id; pref('tab', id); // a refresh or update reopens the chat you were in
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
    let busy = 0, line = '', wLabel = '', wTime = '', wId = '';
    if (!drag?.on) setP(Math.max(0, ids.indexOf(active)));
    for (const [id] of DOCK) {
      const { b, what, meter, time } = beads.get(id), st = id === 'terminal' ? { working: false } : statusOf(id), on = id === active;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on));
      b.classList.toggle('is-working', !!st.working); b.classList.toggle('is-error', !st.working && !!st.error);
      // Context only where there's something to say: the open bead while it works (or any working bead on wide screens).
      const open = !!st.working && (on || matchMedia('(min-width: 900px)').matches);
      b.classList.toggle('is-open', open);
      if (st.working) { busy++; if (!wId) { wId = id; wLabel = short(st.label) || (st.remote ? 'on another device' : 'thinking'); wTime = st.since ? clock(performance.now() - st.since) : ''; } }
      if (open) {
        what.textContent = short(st.label) || (st.remote ? 'on another device' : 'thinking');
        const n = Math.min(5, st.steps ?? 0); [...meter.children].forEach((x, k) => x.classList.toggle('on', k < n)); meter.hidden = !st.steps;
        time.textContent = st.since ? clock(performance.now() - st.since) : '';
        if (on) { line = [what.textContent, time.textContent].filter(Boolean).join(' · '); wLabel = what.textContent; wTime = time.textContent; wId = id; }
      }
      b.title = `${DOCK.find((d) => d[0] === id)[1]}${st.working ? ' · ' + (st.label || 'working') : st.error ? ' · last reply had a problem' : ''}`;
    }
    island.classList.toggle('is-busy', busy > 0); deckWork(busy ? (wLabel.charAt(0).toUpperCase() + wLabel.slice(1)) : '', busy ? wTime : '', wId);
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
    if (!['claude', 'antigravity', 'grok', 'codex', 'together', 'local', 'people'].includes(chat)) return; // people = Gabe/guest messages
    if (/^[0-9a-f-]{36}$/i.test(session ?? '')) pref(chat === 'claude' ? 'session' : 'session.' + chat, session);
    reloadFor("notify-tap", () => { location.href = u.href; });
  });
  const initialProvider = ['antigravity', 'grok', 'codex', 'together', 'local', 'people'].includes(dockTab) ? dockTab : 'claude';
  router.select(initialProvider, { tab: dockTab });
  paint();
  return {
    setView(view) {
      const next = view === 'claude' || view === 'antigravity' || view === 'codex';
      if (next && !router.current) router.select(view === 'codex' ? 'codex' : view === 'antigravity' ? 'antigravity' : 'claude');
      if (view === 'codex' && router.current?.provider !== 'codex') go('codex');
      if (view === 'antigravity' && router.current?.provider !== 'antigravity') go('antigravity');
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
  // "together" = you plus Claude, Grok, Antigravity and Codex, in that order.
  const who = () => ({ antigravity: "Antigravity", grok: "Grok", codex: "Codex", together: "Together", local: "Local AI" })[chat] ?? "Claude";
  const api = () => ({ antigravity: "/local/antigravity", grok: "/local/grok", codex: "/local/codexchat", together: "/local/together", local: "/local/ollama" })[chat] ?? "/local/claude";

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
  tabs.append(tabBtn("claude", "Claude"), tabBtn("antigravity", "Antigravity"), tabBtn("grok", "Grok"), tabBtn("codex", "Codex"), tabBtn("together", "Together"), tabBtn("local", "Local"), tabBtn("terminal", "Terminal"));
  const newChat = el("button", "ct-new"); newChat.type = "button";
  newChat.innerHTML = `<span class="ct-new-ico ct-v-${chat}">${dockIcon(chat)}</span><span>New ${({ antigravity: "Antigravity", grok: "Grok", codex: "Codex", together: "Together", local: "Local AI" })[chat] ?? "Claude"} chat</span><span class="ct-new-plus">＋</span>`;
  const convoList = el("div", "ct-convos"); convoList.setAttribute("role", "list");
  const panelTop = el("div", "ct-panel-top"); panelTop.append(tabs, newChat);

  function openPanel(open = !isOpen(panel)) {
    reveal(panel, open); reveal(backdrop, open); topBtn.setAttribute("aria-expanded", String(open));
    if (open) { loadSessions(); paintActivity(); paintResources(); const current = convoList.querySelector("[aria-current=true]"); if (matchMedia("(pointer:fine)").matches && current?.offsetParent) current.focus({ preventScroll: true }); }
  }
  topBtn.onclick = (e) => { e.stopPropagation(); openPanel(); };
  document.addEventListener("click", (e) => { if (isOpen(panel) && !panel.contains(e.target) && !topBtn.contains(e.target) && !e.target.closest(".ct-nav")) openPanel(false); });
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
  const input = el("textarea", "ct-input"); input.rows = 1; input.placeholder = `Message ${who()}…`; input.setAttribute("aria-label", `Message ${who()}`); multiTapSelect(input);
  const send = el("button", "ct-send"); send.type = "submit"; send.setAttribute("aria-label", "Send"); send.innerHTML = SEND_ICON;
  send.addEventListener("pointerdown", () => holdFocus()); send.addEventListener("mousedown", (e) => e.preventDefault());
  const iconBtn = (cls, label, glyph) => { const b = el("button", `ct-icon ${cls}`, glyph); b.type = "button"; b.setAttribute("aria-label", label); b.title = label; return b; };
  // ≡ opens recent conversations. The sheet has its own menu for pages and tools.
  const navBtn = iconBtn("ct-nav", "Recent conversations", "≡");
  const addBtn = iconBtn("ct-add", "Attach photos or files", "+");
  addBtn.hidden = chat === "local";
  navBtn.onclick = (e) => { e.stopPropagation(); openPanel(); };
  const addMenu = el("div", "ct-add-menu"); addMenu.hidden = true;
  const picker = (accept, capture) => { const f = el("input"); f.type = "file"; f.multiple = !capture; f.hidden = true; if (accept) f.accept = accept; if (capture) f.capture = "environment"; f.onchange = () => { addFiles([...f.files]); f.value = ""; }; return f; };
  const photoPick = picker("image/*"), cameraPick = picker("image/*", true), filePick = picker("");
  const addItem = (label, f) => { const b = el("button", "ct-add-item", label); b.type = "button"; b.onclick = () => { reveal(addMenu, false); addBtn.classList.remove("ct-on"); f.click(); }; return b; };
  // GIF: search GIPHY (through the laptop's proxy; the key stays there) and attach the pick like a photo.
  const gifPanel = el("section", "pc-gif-panel ct-gif-panel"); gifPanel.hidden = true;
  const gifSearch = el("input", "pc-gif-search"), gifResults = el("div", "pc-gif-results"), gifStatus = el("p", "pc-gif-status"), gifClose = el("button", "pc-gif-close", "×");
  gifSearch.type = "search"; gifSearch.placeholder = "Search GIPHY"; gifSearch.maxLength = 100; gifClose.type = "button"; gifClose.setAttribute("aria-label", "Close GIFs");
  { const head = el("div", "pc-gif-head"); head.append(gifSearch, gifClose); gifPanel.append(head, gifStatus, gifResults); }
  let gifTimer = null, gifReq = 0;
  async function gifFind() {
    const n = ++gifReq; gifStatus.textContent = "Loading GIFs…"; gifResults.replaceChildren();
    try {
      const r = await fetch(`/local/people/gifs/search?q=${encodeURIComponent(gifSearch.value.trim())}`, { cache: "no-store" }), d = await r.json();
      if (n !== gifReq) return; if (!r.ok) throw new Error(d.error || "GIFs are unavailable.");
      gifStatus.textContent = d.gifs?.length ? "" : "No GIFs found.";
      for (const g of d.gifs ?? []) {
        const b = el("button", "pc-gif-result"), img = el("img"); img.src = g.previewUrl || g.url; img.alt = g.title || "GIF"; img.loading = "lazy"; img.referrerPolicy = "no-referrer"; b.type = "button"; b.append(img);
        b.onclick = async () => { gifPanel.hidden = true; try { const blob = await (await fetch(g.url.replace(/\.webp$/, ".gif"), { referrerPolicy: "no-referrer" })).blob(); addFiles([new File([blob], (g.title || "gif").replace(/[^\w-]+/g, "-").slice(0, 40) + ".gif", { type: blob.type || "image/gif" })]); input.focus(); } catch { toast?.("Couldn't add that GIF."); } };
        gifResults.append(b);
      }
    } catch (e) { if (n === gifReq) gifStatus.textContent = e.message; }
  }
  gifSearch.addEventListener("input", () => { clearTimeout(gifTimer); gifTimer = setTimeout(gifFind, 300); });
  gifClose.onclick = () => { gifPanel.hidden = true; input.focus(); };
  const gifItem = el("button", "ct-add-item", "GIF"); gifItem.type = "button";
  gifItem.onclick = (e) => { e.stopPropagation(); reveal(addMenu, false); addBtn.classList.remove("ct-on"); gifPanel.hidden = false; gifSearch.value = ""; gifFind(); };
  addMenu.append(gifItem, addItem("Photos", photoPick), addItem("Take photo", cameraPick), addItem("File", filePick), photoPick, cameraPick, filePick);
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
  // Voice conversation: tap the mic, talk, it sends; the reply's opening line is read aloud, then the mic listens again. Tap again to stop.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = iconBtn("ct-mic", "Talk to " + who(), ""); mic.innerHTML = MIC_ICON; mic.hidden = !SR || !window.speechSynthesis;
  let voiceOn = false, rec = null, silent = 0, waiting = false;
  const voiceTag = el("span", "ct-voice-tag"); voiceTag.hidden = true; voiceTag.setAttribute("aria-live", "polite"); field.append(voiceTag);
  const sayStatus = (t, state = "") => { voiceTag.textContent = t; voiceTag.hidden = !t; if (state) form.dataset.voice = state; else delete form.dataset.voice; };
  const voiceStop = () => { form.classList.remove("ct-voice"); voiceOn = false; waiting = false; mic.classList.remove("ct-on", "ct-listening"); try { rec?.abort(); } catch {} rec = null; speechSynthesis?.cancel(); sayStatus(""); };
  function listen() {
    if (!voiceOn || !SR || rec || waiting) return;
    rec = new SR(); rec.lang = navigator.language || "en-US"; rec.interimResults = true; rec.maxAlternatives = 1;
    let heard = false;
    mic.classList.add("ct-listening"); sayStatus("Listening…", "listening");
    rec.onresult = (e) => {
      const said = [...e.results].map((r) => r[0].transcript).join(" ").trim(); if (!said) return;
      heard = true; silent = 0; sayStatus(said, "listening"); input.value = said; input.dispatchEvent(new Event("input", { bubbles: true })); // live words so you see it hear you
      if ([...e.results].every((r) => r.isFinal)) { waiting = true; try { rec.stop(); } catch {} sayStatus("Thinking…", "thinking"); form.requestSubmit(); }
    };
    rec.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { toast?.("Allow the microphone to talk."); voiceStop(); } else if (e.error === "no-speech") silent++; else if (e.error !== "aborted") toast?.("Mic: " + e.error); };
    rec.onend = () => { rec = null; mic.classList.remove("ct-listening"); if (!voiceOn || waiting) return; if (!heard && silent >= 3) { toast?.("Didn't hear anything. Voice off."); voiceStop(); return; } setTimeout(listen, 300); };
    try { rec.start(); } catch { rec = null; }
  }
  mic.onclick = (e) => {
    e.stopPropagation(); if (voiceOn) { voiceStop(); return; }
    voiceOn = true; silent = 0; waiting = false; mic.classList.add("ct-on"); form.classList.add("ct-voice");
    // Phones only allow speech that starts from a tap: say a silent word now so later replies are allowed to talk.
    try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch {}
    listen();
  };
  // After a reply: say its opening sentence (kit views and choices stay on screen), then listen again.
  function voiceAfterTurn(t) {
    if (!voiceOn) return;
    waiting = false; try { rec?.abort(); } catch {} rec = null;
    const clone = t.answerText.cloneNode(true); clone.querySelectorAll(".ct-view, .ct-choice, .ct-quick, pre, table, iframe, script, style").forEach((n) => n.remove());
    const text = (clone.querySelector("p")?.textContent || clone.textContent || "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (!text) { sayStatus(""); listen(); return; }
    sayStatus(text, "speaking");
    const u = new SpeechSynthesisUtterance(text); u.lang = navigator.language || "en-US";
    const next = () => { if (voiceOn) setTimeout(listen, 250); };
    u.onend = next; u.onerror = (e) => { toast?.("Couldn't speak the reply."); next(); };
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  }
  const row = el("div", "ct-compose-row"); row.append(tools, moreBtn, field, mic, send);
  // Quick replies: Claude's suggested next messages, in a strip above the box while you're about to type.
  const quick = el("div", "ct-quick"); quick.hidden = true; quick.setAttribute("aria-label", "Quick replies");
  form.append(addMenu, gifPanel, tray, row);

  // Attachments waiting to be sent.
  let attachments = [];
  function addFiles(files) {
    if (chat === "local") { toast?.("Local AI supports text messages. Paste the text you want to discuss."); return; }
    let added = 0;
    for (const file of files) {
      const cap = /\.(mp3|m4a|flac|ogg|opus|wav|aac)$/i.test(file.name) ? 100 : 25; if (file.size > cap * 1024 * 1024) { toast?.(`${file.name} is over ${cap} MB.`); continue; }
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
    activity.dataset.empty = rows.length ? "0" : "1";
    activityBtn.hidden = !rows.length;
    activityMeta.textContent = running.length ? `${running.length} working` : rows.length ? `${rows.length} recent` : "";
    if (!rows.length && activityBtn.getAttribute("aria-pressed") === "true") showSection("usage");
    else activity.hidden = activityBtn.getAttribute("aria-pressed") !== "true" || !rows.length;
    activitySum.replaceChildren(el("span", "ct-activity-name", "Activity"), el("span", "ct-activity-peek", running.length ? `${running.length} working now` : `${rows.length} recent`));
    activityRows.replaceChildren(...rows.slice(0, 12).map((x) => {
      const row = el("div", `ct-act is-${x.status}`), ico = el("span", `ct-act-ico ct-v-${x.provider}`); ico.innerHTML = dockIcon(["codex", "antigravity", "grok"].includes(x.provider) ? x.provider : "claude");
      const main = el("span", "ct-act-main"); main.append(el("strong", "", x.title || "Task"), el("small", "", [(x.cwd || "").replace(/^\/home\/[^/]+/, "~"), x.summary].filter(Boolean).join(" · ")));
      row.append(ico, main, el("span", "ct-act-state", x.status === "running" ? "working" : x.status)); return row;
    }));
  }
  // Resources: live allowance windows for each plan + the laptop, folded; summary shows the tightest window.
  const resBox = el("details", "ct-activity ct-res"), resSum = el("summary"), resBody = el("div", "ct-res-body");
  resBox.append(resSum, resBody); resSum.append(el("span", "ct-activity-name", "Resources"), el("span", "ct-activity-peek", "…"));
  resBody.append(el("p", "ct-res-note", "Loading usage…"));
  const until = (iso) => { if (!iso) return ""; const m = Math.round((Date.parse(iso) - Date.now()) / 60000); return m <= 0 ? "resetting" : m < 90 ? `resets in ${m}m` : m < 2880 ? `resets in ${Math.round(m / 60)}h` : `resets in ${Math.round(m / 1440)}d`; };
  async function paintResources() {
    let s; try { const r = await fetch("/local/resources", { cache: "no-store" }); if (!r.ok) throw 0; s = await r.json(); } catch { resSum.lastChild.textContent = "unavailable"; usageMeta.textContent = "unavailable"; return; }
    const rows = [], tight = [];
    const quotaSpecs = [["claude", "Claude", s.quota?.claude], ["codex", "Codex", s.quota?.codex]];
    const ag = s.quota?.antigravity;
    for (const g of ag?.groups?.length ? ag.groups : [null]) quotaSpecs.push(["antigravity", g?.name || "Antigravity", g ? { ...ag, ...g } : ag]);
    quotaSpecs.push(["grok", "Grok", s.quota?.grok]);
    // One line per assistant: its tighter window as a single bar. No reading = not shown.
    for (const [id, name, q] of quotaSpecs) {
      const ws = [[q?.primary, "5h"], [q?.secondary, "week"]].filter(([w]) => w && !w.disabled && w.usedPercent != null);
      if (!ws.length) continue;
      const [w, label] = ws.reduce((m, x) => (x[0].usedPercent > m[0].usedPercent ? x : m));
      const used = Math.max(0, Math.min(100, w.usedPercent)); tight.push(used);
      const row = el("div", `ct-res-row ct-res-one ct-v-${id}`), ico = el("span", "ct-act-ico"); ico.innerHTML = dockIcon(id);
      const bar = el("div", "ct-res-bar"), fill = el("i"); fill.style.width = used + "%"; fill.dataset.level = used >= 80 ? "high" : used >= 60 ? "mid" : "low"; bar.append(fill);
      row.title = ws.map(([x, l]) => `${l} ${Math.round(x.usedPercent)}% ${until(x.resetsAt)}`).join(" · ");
      row.append(ico, el("strong", "", name.replace(/^Antigravity\s*·\s*/, "")), bar, el("span", "ct-res-pct", `${Math.round(used)}%`), el("small", "", [label, until(w.resetsAt).replace("resets in ", "")].filter(Boolean).join(" · ")));
      rows.push(row);
    }
    // Saver: just the mode and a switch.
    const sv = s.saver;
    if (sv) {
      const box = el("div", "ct-res-row ct-saver"), head = el("div", "ct-res-head");
      const label = { balanced: "Balanced", saving: "Saving", strict: "Strict", off: "Off" }[sv.mode] ?? sv.mode;
      const sw = el("button", "ct-saver-toggle", sv.saver === "off" ? "Turn on" : "Turn off"); sw.type = "button";
      sw.onclick = async (e) => { e.stopPropagation(); sw.disabled = true; await post("/local/resources/policy", { saver: sv.saver === "off" ? "auto" : "off" }).catch(() => {}); sw.disabled = false; paintResources(); };
      head.append(el("strong", "", "Saver"), el("span", `ct-saver-mode is-${sv.mode}`, label), sw);
      box.append(head); rows.push(box);
    }
    const spend = el("details", "ct-res-spend"), spendSum = el("summary", "", "Spending");
    spend.append(spendSum); rows.push(spend);
    spend.append(...costSections(s, await fetch("/local/resources/usage", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).catch(() => null)));
    resBody.replaceChildren(...rows);
    const max = tight.length ? Math.max(...tight) : null;
    const tightLabel = max == null ? "no readings" : `tightest ${Math.round(max)}%`;
    resSum.lastChild.textContent = tightLabel; usageMeta.textContent = tightLabel;
    const tightOn = max != null && max >= 80;
    resBox.classList.toggle("is-tight", tightOn); usageBtn.classList.toggle("is-tight", tightOn);
  }
  // Costs: where allowance went (per conversation, work item and message), the wait queue, and the rules.
  const SURF = { "claude-chat": "claude", "antigravity-chat": "antigravity", "grok-chat": "grok", "codex-chat": "codex", together: "together", development: "terminal" };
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
  const SURF_NAME = { "claude-chat": "Claude chat", "antigravity-chat": "Antigravity chat", "codex-chat": "Codex chat", together: "Together", development: "Development", "resource-ask": "Cost questions" };
  const SURF_CLASS = { "claude-chat": "claude", "antigravity-chat": "antigravity", "codex-chat": "codex", together: "together", development: "dev" };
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
        const surf = u.bySurface.map((x) => `${({ "claude-chat": "Claude", "antigravity-chat": "Antigravity", "codex-chat": "Codex", together: "Together", development: "Development" })[x.key] ?? x.key} ${money(x.cents)}`).join(" · ");
        list.push(el("p", "ct-res-note", surf + ". " + u.note));
        return list;
      }, true));
      out.push(fold("Messages", u.recent[0] ? `last ${money(u.recent[0].cents)}` : "", () => u.recent.slice(0, 12).map((r) =>
        costRow(SURF[r.surface] ?? "terminal", r.label ?? (r.stage ? `${r.stage} stage` : r.surface), [r.plan || r.model?.replace(/^claude-|-\d.*$/g, "") || (r.provider === "codex" ? "Codex" : r.provider === "antigravity" ? "Antigravity" : ""), `${tok(r.context)} read`, `${ago(r.at)} ago`, r.outcome === "failed" ? "failed" : ""].filter(Boolean).join(" · "), money(r.cents), 0))));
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
      pick("Together · Claude", p.togetherClaudeModel ?? "null", [["haiku", "Haiku"], ["sonnet", "Sonnet"], ["null", "Strongest"]], (v) => save({ togetherClaudeModel: v === "null" ? null : v })),
      pick("Together · Grok", p.togetherGrokModel ?? "grok-4.6", [["grok-4.6", "Grok 4.6"], ["grok-4.5", "Grok 4.5"], ["grok-4.7", "Grok 4.7"]], (v) => save({ togetherGrokModel: v })),
      pick("Together · Antigravity", p.togetherAntigravityModel ?? "gemini-helium-low", [["gemini-helium-low", "Helium low"], ["gemini-4-hydrogen-low", "Hydrogen low"], ["gemini-4-neon-low", "Neon low"]], (v) => save({ togetherAntigravityModel: v })),
      pick("Together · Codex", p.togetherCodexEffort ?? "null", [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["null", "Your config"]], (v) => save({ togetherCodexEffort: v === "null" ? null : v })),
      pick("Chat context cap", p.chatContextTokens, [[100000, "100k"], [120000, "120k"], [160000, "160k"], [250000, "250k"], [500000, "500k"]], (v) => save({ chatContextTokens: +v })),
    );
    box.querySelectorAll("select").forEach((x) => x.addEventListener("click", (e) => e.stopPropagation()));
    return [box];
  }
  const panelMenu = el("button", "ct-panel-menu");
  panelMenu.type = "button";
  panelMenu.setAttribute("aria-label", "Menu: pages and tools");
  panelMenu.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 7h14M5 12h14M5 17h9"/></svg><span>Menu</span>';
  panelMenu.onclick = (e) => { e.stopPropagation(); openPanel(false); document.querySelector("#menu-toggle")?.click(); };
  const usageMeta = el("small", "", "limits");
  const chatsMeta = el("small", "", "saved chats");
  const activityMeta = el("small", "", "");
  const sheetBtn = (name, meta, id) => {
    const b = el("button", "ct-sheet-btn"); b.type = "button"; b.dataset.section = id; b.setAttribute("aria-pressed", "false");
    b.append(el("strong", "", name)); b.metaEl = meta;
    b.onclick = (e) => { e.stopPropagation(); showSection(id); };
    return b;
  };
  const usageBtn = sheetBtn("Usage", usageMeta, "usage");
  const chatsBtn = sheetBtn("Chats", chatsMeta, "chats");
  const activityBtn = sheetBtn("Activity", activityMeta, "activity");
  const settingsBtn = sheetBtn("Settings", el("small", "", "options"), "settings");
  activityBtn.hidden = true;
  const sheetNav = el("div", "ct-sheet-nav"); sheetNav.setAttribute("role", "tablist"); sheetNav.append(chatsBtn, usageBtn, activityBtn, settingsBtn);
  const chatsPane = el("div", "ct-chats"); chatsPane.append(convoSearch, convoList);
  function showSection(id) {
    const panes = { usage: resBox, chats: chatsPane, activity, settings: settingsBox };
    for (const [key, pane] of Object.entries(panes)) {
      const on = key === id && pane.dataset.empty !== "1";
      sheetNav.querySelector(`[data-section="${key}"]`).setAttribute("aria-pressed", on ? "true" : "false");
      pane.hidden = !on;
      if ("open" in pane) pane.open = on;
    }
  }
  showSection("chats");
  const menuTop = el("div", "ct-panel-top"); menuTop.append(panelMenu, newChat);
  const panelHead = el("div", "ct-panel-head"); panelHead.append(menuTop, sheetNav);
  // Server update: shown only while a completed build is waiting. Restart is always the owner's tap.
  const upBox = el("div", "ct-upd"); upBox.hidden = true;
  let upBusy = false, upMsg = "", upErr = "", bootSeen = null;
  async function paintUpdate() {
    let s; try { const r = await fetch("/local/update-status", { cache: "no-store" }); if (!r.ok) throw 0; s = await r.json(); } catch { if (!upBusy) upBox.hidden = true; return; }
    if (bootSeen == null) bootSeen = s.bootBuildId;
    else if (s.bootBuildId && s.bootBuildId !== bootSeen && !upBusy && !attachments.length && !form.classList.contains("ct-working")) { reloadFor("server-restart"); return; } // the server restarted onto a newer build: pick it up without a tap (drafts are saved and restored; only a streaming reply or attached files hold it)
    if (!s.pendingBuildId) { upBox.hidden = true; return; }
    if (s.automaticRefresh && !upBusy && !upErr && !s.error && Date.now() - Date.parse(s.pendingSince) < 10 * 60e3) { upBox.hidden = true; return; } // applies itself once idle; show the card only if it is stuck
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
          try { const r2 = await fetch("/local/update-status", { cache: "no-store" }); if (r2.ok) { const n = await r2.json(); if (n.bootBuildId !== was) { reloadFor("update-tap"); return; } } } catch {}
        }
        upBusy = false; upErr = "The server did not come back within a minute. Check the service."; paintUpdate();
      } catch (e) { upBusy = false; upErr = "Could not reach the server: " + e.message; paintUpdate(); }
    };
    upBox.append(btn);
  }
  paintUpdate(); setInterval(() => { if (!document.hidden && !upBusy) paintUpdate(); }, 1500);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !upBusy) paintUpdate(); });
  panel.append(el("span", "ct-panel-grip"), panelHead, upBox, chatsPane, resBox, activity, settingsBox);
  if (chat === "together" || chat === "local") { settingsBox.querySelector(".ct-settings-name").textContent = "Display"; settingsBtn.querySelector("strong").textContent = "Display"; }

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
  // Earlier messages load only when *you* scroll up (not when the page itself scrolls during a rebuild).
  let handScroll = -1e9; for (const ev of ["touchmove", "wheel", "keydown"]) log.addEventListener(ev, () => { handScroll = performance.now(); }, { passive: true });
  log.addEventListener("scroll", () => { if (THREAD && turnBase > 0 && log.scrollTop < log.clientHeight * 1.5 && performance.now() - handScroll < 1500 && sessionId && !running) showEarlier(); jump.hidden = nearBottom(); log.classList.toggle("ct-scrolled", log.scrollTop > 4); }, { passive: true });
  const placeChrome = () => { const qh = quick.hidden ? 0 : quick.offsetHeight; claudePane.style.setProperty("--ct-compose-h", (form.offsetHeight + qh) + "px"); };
  new ResizeObserver(placeChrome).observe(form); new ResizeObserver(placeChrome).observe(quick);

  function paintSettings() {
    if (chat === "local") {
      modeHelp.textContent = ""; modeHelp.dataset.danger = "false";
      topBtn.dataset.danger = "false"; modeTag.hidden = true;
      settingsPeek.textContent = handBox.checked ? "Tour on" : "Text chat";
      return;
    }
    const m = MODES.find((x) => x[0] === modeSelect.value);
    modeHelp.textContent = chat === 'codex'
      ? ({plan:'Codex can read files and plan.',acceptEdits:'Codex can edit the selected folder; system access is restricted.',auto:'Codex uses the access configured by the laptop owner.',bypassPermissions:'Codex runs with your laptop user permissions, without its command sandbox or approval prompts.'})[m[0]]
      : chat === 'grok'
      ? ({plan:'Grok can look around and plan, but not change anything.',acceptEdits:'Grok edits files automatically.',auto:'Grok runs in its own auto mode on this laptop.',bypassPermissions:'Grok runs anything on the laptop without asking.'})[m[0]]
      : chat === 'antigravity'
      ? ({plan:'Antigravity can inspect files and plan without making changes.',acceptEdits:'Antigravity edits files automatically and respects command safety rules.',auto:'Antigravity runs in its native auto mode on this laptop.',bypassPermissions:'Antigravity runs with all tool permission prompts bypassed.'})[m[0]]
      : m[2]; modeHelp.dataset.danger = String(m[0] === "bypassPermissions");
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
    requestAnimationFrame(placeChrome);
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
  input.oninput = () => { fitInput(); paintCompose(); chatPref("draft", input.value); paintQuick(); if ((chat === "together" || api() === "/local/claude") && (running || following)) setBusy(true); };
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
  // Thread mode (owner 2026-12-15): AI chats read like the People rooms: one continuous scroll of bubbles, every
  // exchange visible, no sideways paging or folding, and the same hold / double-tap / swipe-to-reply gestures.
  const THREAD = true;
  let turns = [], view = -1;
  // Only the latest exchanges are on the page; scrolling to the top brings in earlier ones (owner: the thread was laggy).
  const WINDOW = 8; let turnBase = 0, wantBase = null, keepFromBottom = null, lastGroups = [], earlierBusy = false;
  // Safari has no scroll anchoring: when anything above the screen changes height (a view loading in), hold your place ourselves.
  const heights = new WeakMap(), nativeAnchor = globalThis.CSS?.supports?.("overflow-anchor", "auto");
  const anchor = new ResizeObserver((entries) => {
    if (!THREAD || nativeAnchor) return;
    const top = log.getBoundingClientRect().top; let shift = 0;
    for (const e of entries) { const h = e.target.offsetHeight, was = heights.get(e.target); heights.set(e.target, h); if (was != null && h !== was && e.target.getBoundingClientRect().top < top - 1 && !nearBottom()) shift += h - was; }
    if (shift) log.scrollTop += shift;
  });
  const reactKey = () => "reacts." + (sessionId || storageKey);
  const myReacts = () => { try { return JSON.parse(pref(reactKey()) || "{}"); } catch { return {}; } };
  const rowText = (row) => (row.classList.contains("ct-user") ? row.dataset.full || row.querySelector(".ct-text")?.textContent : row.querySelector(".ct-text")?.dataset.raw || row.querySelector(".ct-text")?.textContent || "").trim();
  const gestureKit = createChatGestures({ root, log, rowSelector: ".ct-msg[data-rid]", mine: (row) => row.classList.contains("ct-user"),
    reacted: (row) => myReacts()[row.dataset.rid] ?? [],
    react: (row, emoji, on) => { const all = myReacts(), set = new Set(all[row.dataset.rid] ?? []); on ? set.add(emoji) : set.delete(emoji); all[row.dataset.rid] = [...set]; pref(reactKey(), JSON.stringify(all)); paintRowReacts(row, on ? emoji : null); },
    reply: (row) => { const q = rowText(row).split("\n").slice(0, 3).join(" ").slice(0, 160); input.value = `> ${q}\n` + input.value.replace(/^> .*\n/, ""); input.dispatchEvent(new Event("input")); input.focus(); },
    actions: (row) => [["Copy", async () => { try { await navigator.clipboard.writeText(rowText(row)); toast?.("Copied"); } catch { toast?.("Couldn't copy"); } }]] });
  const paintRowReacts = (row, pop = null) => gestureKit.paintReactions(row, (myReacts()[row.dataset.rid] ?? []).map((emoji) => ({ emoji, count: 1, me: true })), pop);
  const viewWatch = new IntersectionObserver((entries) => { for (const e of entries) { if (!e.isIntersecting) continue; const t = turns.find((x) => x.el === e.target); viewWatch.unobserve(e.target); if (t && !t.mounted && t.answerText.textContent.trim()) { t.mounted = true; mountViews(t.answerText); } } }, { root: log, rootMargin: "800px 0px" });
  const tagRow = (row, rid) => { row.dataset.rid = rid; gestureKit.attach(row); paintRowReacts(row); };
  const AUTO_PROMPT = /^(Automatic (coach check-in|email scan|settlement watch)\b|Crew loop note from )/;
  function makeTurn(userText, at = null) {
    const t = { el: el("section", "ct-turn"), steps: 0, notes: "", status: "" };
    if (userText != null) {
      // Attachments arrive as a list of laptop paths; show them as small chips instead.
      const m = userText.match(/\n*Attached files \(on this laptop\):\n((?:- .+\n?)+)\s*$/);
      const text = m ? userText.slice(0, m.index).trim() : userText;
      const files = m ? m[1].trim().split("\n").map((l) => l.replace(/^- /, "").trim()) : [];
      const u = el("div", "ct-msg ct-user"), body = el("div", "ct-text", text);
      t.receipt = el("span", "ct-receipt"); t.receipt.hidden = true;
      u.append(body);
      // Prompts the laptop sends on its own (check-ins, email scans, crew notes) stay out of sight; only the reply shows.
      if (AUTO_PROMPT.test(text)) { u.hidden = true; u.style.display = "none"; t.auto = true; }
      // Longer than about two lines: show a two-line rewrite; tapping scrambles to the original and back.
      if (!THREAD && chat !== "local" && (text.length > 64 || text.includes("\n"))) {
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
    t.el.hidden = !THREAD;
    turns.push(t); log.append(t.el); anchor.observe(t.el);
    if (THREAD) { const n = at ?? turnBase + turns.length - 1, u = t.el.querySelector(".ct-user"); if (u) { u.dataset.full = userText ?? ""; tagRow(u, n + "u"); } t.answer.dataset.who = chat === "antigravity" ? "A" : chat === "grok" ? "G" : chat === "codex" ? "X" : chat === "local" ? "AI" : chat === "together" ? "T" : "C"; tagRow(t.answer, n + "a"); }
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
    const m = el("div", quiet ? "ct-msg ct-assistant" : "ct-msg ct-assistant ct-sent"), x = el("div", "ct-text"); x.innerHTML = blocks(text); m.append(x); if (t.answer?.dataset.who) m.dataset.who = t.answer.dataset.who;
    t.el.insertBefore(m, livePond?.dots?.parentNode === t.el ? livePond.dots : t.answer);
  }
  // Together: each speaker's "#### Name" section becomes its own bubble with its name and colour, like People.
  const VOICE_ID = { Claude: "claude", Grok: "grok", Antigravity: "antigravity", Codex: "codex" };
  function peelRoomNote(text) {
    const m = String(text).match(/\n*```room-note\n([\s\S]*?)\n```/);
    return m ? { text: text.slice(0, m.index) + text.slice(m.index + m[0].length), note: m[1].trim() } : { text, note: "" };
  }
  function renderVoices(root, text) {
    const peeled = peelRoomNote(text); text = peeled.text;
    const parts = String(text).split(/^#{2,4}\s+(Claude|Grok|Antigravity|Codex)\s*$/m);
    const noteEl = () => { if (!peeled.note) return null; return el("div", "ct-room-note", peeled.note); };
    if (parts.length < 3) { delete root.closest(".ct-msg")?.dataset.voices; root.closest(".ct-msg")?.classList.remove("ct-voices"); renderInto(root, text); const note = noteEl(); if (note) root.append(note); return; }
    const boxes = [];
    if (parts[0].trim()) { const b = el("div", "ct-voice ct-v-together"), body = el("div", "ct-text"); renderInto(body, parts[0].trim()); b.append(body); boxes.push(b); }
    for (let i = 1; i < parts.length; i += 2) {
      const name = parts[i], b = el("div", `ct-msg ct-assistant ct-voice ct-v-${VOICE_ID[name]}`), body = el("div", "ct-text");
      b.dataset.who = { Claude: "C", Grok: "G", Antigravity: "A", Codex: "X" }[name]; renderInto(body, parts[i + 1].trim()); b.append(el("div", "ct-voice-name", name), body); boxes.push(b);
    }
    const note = noteEl(); if (note) boxes.push(note);
    root.replaceChildren(...boxes); root.dataset.raw = text; root.closest(".ct-msg")?.classList.add("ct-voices");
  }
  function setAnswer(t, text) {
    t.answer.hidden = !text.trim() && !t.answer.classList.contains("ct-pending");
    if (text.trim()) t.answer.classList.remove("ct-pending");
    if (chat === "together") renderVoices(t.answerText, text); else renderInto(t.answerText, text);
    prose(t.answerText, !running || t !== turns.at(-1));
    t.answerText.querySelectorAll(".ct-calc").forEach(calcRows);
    if (!t.lazy && (!running || t !== turns.at(-1))) mountViews(t.answerText);
    t.actions.hidden = !text.trim();
  }
  function pending(t, label) { t.answer.hidden = false; t.answer.classList.add("ct-pending"); t.answerText.replaceChildren(); t.answerText.dataset.label = label; }
  // The pond survives history refreshes (every 3s while a run is going) so the frog keeps hopping.
  let livePond = null;
  function attachPond(t, steps) {
    if (!livePond || livePond.session !== sessionId) livePond = { session: sessionId, pond: createPond(steps) };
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
    pager.hidden = THREAD || n < 2 || tab === "terminal";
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
    if (THREAD) return;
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

  // Views and pictures grow after the thread is drawn; stay at the bottom while they do, until you scroll yourself.
  let pinUntil = 0;
  function pinBottom(ms = 2500) {
    const from = performance.now(), was = pinUntil > from; pinUntil = from + ms;
    if (was) return;
    const step = () => { if (performance.now() > pinUntil || handScroll > from) { pinUntil = 0; return; } if (log.scrollHeight - log.scrollTop - log.clientHeight > 2) log.scrollTop = log.scrollHeight; jump.hidden = true; requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  function showTurn(i, dir = 0) {
    if (THREAD) {
      if (!turns.length) { view = -1; return; }
      view = Math.max(0, Math.min(turns.length - 1, i));
      // Only replies near the screen build their views (charts, kits): a long chat stays light.
      turns.forEach((t, k) => { t.el.hidden = false; t.el.classList.remove("ct-folded"); t.el.classList.add("ct-seen"); if (t.mounted) return; if (k >= turns.length - 3) { if (t.answerText.textContent.trim()) { t.mounted = true; mountViews(t.answerText); } } else if (!t.watched) { t.watched = true; viewWatch.observe(t.el); } });
      const tt = turns[view], live = running && tt === turns.at(-1);
      if (keepFromBottom != null) { const k = keepFromBottom; keepFromBottom = null; log.scrollTop = log.scrollHeight - k; }
      else if (view === turns.length - 1) pinBottom(); else tt.el.scrollIntoView({ block: "start" });
      if (sessionId) pref("pos." + sessionId, "latest");
      if (!live) present(tt); else presenter++;
      paintQuick?.(); return;
    }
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
    if (THREAD || !touch || touch.mode === "tabs" || turns.length < 2) return;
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
    // Paged view only: in the thread, top 0 is the start of the whole chat, so the tour leaves the scroll alone.
    if (!THREAD && t.agendaAt >= (t.agenda?.length ?? 0) && live() && log.scrollTop > 0) log.scrollTo({ top: 0, behavior: "smooth" });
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
  const VIEW_VARS = ["--text", "--muted", "--canvas", "--aur1", "--aur2", "--aur3", "--aur4", "--aur-glow", "--ct-tile", "--ct-soft", "--ct-line", "--s1", "--s2", "--s3", "--s4", "--s5", "--s6", "--s7", "--s8", ...["xs", "sm", "md", "lg", "xl", "pill"].map((n) => `--r-${n}`), ...["2xs", "xs", "sm", "md", "base", "lg", "xl", "2xl", "3xl"].map((n) => `--fs-${n}`)]; // design tokens (tokens.css) reach Kit views too
  const viewFrames = new Map();
  let liveViews = 0; // until when newly mounted views count as part of a live reply (autoplay allowed)
  function mountViews(root) {
    for (const v of root.querySelectorAll(".ct-view:not(.ct-mounted)")) {
      const src = viewSource(v.querySelector(".ct-view-src")?.content.textContent ?? ""); if (!src.trim()) continue;
      if (!v.offsetParent) continue; // not on screen yet (another exchange is showing): mount when it's shown, so it can measure its room
      v.classList.add("ct-mounted");
      const cs = getComputedStyle(v), vars = VIEW_VARS.map((k) => `${k.replace("--ct-", "--")}:${cs.getPropertyValue(k).trim() || "initial"}`).join(";");
      // how much room the view has so a master board fits one screen: the chat's height below where the view starts
      const lr = log.getBoundingClientRect(), vr = v.getBoundingClientRect(), fr = form.getBoundingClientRect();
      const bottom = Math.min(lr.bottom, fr.top > lr.top ? fr.top : lr.bottom); // the message box floats over the log's bottom edge
      const maxH = Math.max(320, Math.round(bottom - (v.classList.contains("ct-music-dock") ? lr.top + 14 : Math.max(lr.top, vr.top)) - 10)); // the docked player can grow over the whole chat
      const id = "v" + Math.random().toString(36).slice(2), f = document.createElement("iframe");
      f.setAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox"); f.setAttribute("allow", "autoplay; fullscreen"); f.className = "ct-view-frame"; f.title = "Live view";
      f.style.colorScheme = document.documentElement.dataset.theme === "dark" ? "dark" : "light"; // matching schemes keep the frame see-through
      f.srcdoc = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{${vars};color-scheme:${document.documentElement.dataset.theme === "dark" ? "dark" : "light"}}</style><script>window.__VIEW_ID=${JSON.stringify(id)};window.__VIEW_MAX=${maxH};window.__VIEW_LIVE=${Date.now() < liveViews || v.classList.contains("ct-music-dock")};window.__VIEW_HAND=${pref("hand") === "on"};window.__VIEW_DEVICE=${JSON.stringify({ id: DEVICE.id, kind: DEVICE.kind, name: DEVICE.name })};(${kitMain.toString()})();(${vizMain.toString()})((${vizCore.toString()})())<\/script></head><body>${src}</body></html>`;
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
    if (e.data.musicMeta?.state === "playing") for (const o of viewFrames.values()) if (o !== f && o.isConnected) o.contentWindow?.postMessage({ ctMusicCmd: { op: "pause" } }, "*"); // one song at a time across every player
    if (e.data.musicMeta) { pageNowPlaying(f, e.data.musicMeta); return; }
    if (e.data.musicToDock) { const m = e.data.musicToDock, queue = cleanQueue(m.queue); // a reply asked for music: play it in the top bar
      if (queue.length) dockMusic({ queue, label: String(m.label ?? "").slice(0, 60), shuffle: !!m.shuffle }); else if (m.shuffle) dockMusic({ shuffle: typeof m.shuffle === "string" ? m.shuffle.slice(0, 80) : true }); else if (m.play != null) dockMusic({ play: String(m.play).slice(0, 80) });
      return; }
    if (e.data.musicDrag != null) { if (musicDock?.contains(f)) dockDrag(e.data.musicDrag, e.data.act); return; }
    if (e.data.musicDock === "slimming") { if (musicDock?.contains(f)) dockSlimming(); return; }
    if (e.data.musicDock === "tuck") { if (musicDock?.contains(f)) dockAway(() => setDockOpen(false)); return; }
    if (e.data.musicDock === "tuck" || e.data.musicDock === "open") { if (musicDock?.contains(f)) setDockOpen(e.data.musicDock === "open"); return; }
    if (e.data.musicDock === "big" || e.data.musicDock === "slim") { if (musicDock?.contains(f)) { musicDock.classList.toggle("is-big", e.data.musicDock === "big"); setDockOpen(true); } return; }
    if (e.data.musicDock === "close") { if (musicDock?.contains(f)) { viewFrames.delete(e.data.ctView); musicDock.remove(); musicDock = null; tellIsland({ gone: true }); if (npFrame === f && navigator.mediaSession) { npFrame = null; navigator.mediaSession.metadata = null; } } return; }
    if (e.data.funAct && glanceDock?.contains(f)) { funAct(e.data.funAct); return; } // Fun overlay taps: play music, manage games, photos and the cycle
    if (e.data.copy != null) { navigator.clipboard?.writeText(String(e.data.copy)).catch(() => {}); return; } // the sandbox can't reach the clipboard itself
    if (e.data.open != null) { const to = kitOpenTarget(e.data.open); if (to) location.assign(to); return; } // kit.open: never a new tab (stuck white sheet on the home-screen app)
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
    if (e.data.music) { // kit.music: the sealed view can't reach the network, so the page fetches music API reads, art/stream bytes and uploads for it — music paths only
      const { req, op, path, name, data, ids, action, playlist } = e.data.music, reply = (m, tr) => f.contentWindow?.postMessage({ ctMusic: req, ...m }, "*", tr || []);
      const okPath = /^\/local\/music\/(api\/(status|albums|search|playlists|random|album\/[\w.:-]{1,80}|playlist\/[\w.:-]{1,80})(\?[\w=&%.+-]{0,200})?|(art|stream)\/[\w.:-]{1,80})$/;
      const fail = (x, j) => reply({ error: j?.error || `Failed (${x.status})` });
      if (op === "upload") {
        if (!(data instanceof ArrayBuffer) || !name) return reply({ error: "Send a file." });
        return fetch("/local/music/api/upload?name=" + encodeURIComponent(String(name).slice(0, 200)), { method: "POST", body: data, headers: { "content-type": "application/octet-stream" } })
          .then(async (x) => { const j = await x.json().catch(() => ({})); x.ok ? reply({ data: j }) : fail(x, j); }).catch(() => reply({ error: "Laptop unreachable" }));
      }
      if (op === "manage") {
        if (!["star", "unstar", "scrobble"].includes(action) && !["createPlaylist", "addToPlaylist"].includes(action)) return reply({ error: "Not allowed." }); // nothing that deletes
        return fetch("/local/music/api/manage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ids, name: name == null ? undefined : String(name).slice(0, 80), playlist }) })
          .then(async (x) => { const j = await x.json().catch(() => ({})); x.ok ? reply({ data: j }) : fail(x, j); }).catch(() => reply({ error: "Laptop unreachable" }));
      }
      // Songs and covers stay on this phone for good (Cache Storage on the page's origin): downloaded once, then instant and offline.
      // Library lists are kept too, as a fallback when the laptop can't be reached.
      const box = () => typeof caches === "undefined" ? Promise.reject(new Error("no storage")) : caches.open(MUSIC_KEEP);
      if (op === "stored") return box().then((c) => c.keys()).then((ks) => reply({ data: { ids: ks.map((k) => new URL(k.url).pathname).filter((x) => x.startsWith("/local/music/stream/")).map((x) => x.slice(20)) } }), () => reply({ data: { ids: [] } }));
      if (!okPath.test(String(path || ""))) return reply({ error: "Not a music path." });
      const keep = /^\/local\/music\/(stream|art)\//.test(path);
      if (op === "save") return (async () => { const c = await box(); if (await c.match(path)) return reply({ data: { ok: true, had: true } }); const x = await fetch(path, { cache: "no-store" }); if (!x.ok) return fail(x, {}); await c.put(path, x); keepForGood(); reply({ data: { ok: true } }); })().catch(() => reply({ error: "Laptop unreachable" }));
      if (op === "bytes") return (async () => {
        let x = keep ? await box().then((c) => c.match(path)).catch(() => null) : null;
        if (!x) { x = await fetch(path, { cache: "no-store" }); if (x.ok && keep) { const copy = x.clone(); box().then((c) => c.put(path, copy)).then(keepForGood).catch(() => {}); } }
        if (!x.ok) return fail(x, await x.json().catch(() => ({})));
        const b = await x.arrayBuffer(); reply({ data: b, type: x.headers.get("content-type") || "" }, [b]);
      })().catch(() => reply({ error: "Laptop unreachable" }));
      const lists = /^\/local\/music\/api\/(albums|album\/|playlists|playlist\/)/.test(path);
      fetch(path, { cache: "no-store" }).then(async (x) => { if (x.ok && lists) { const copy = x.clone(); box().then((c) => c.put(path, copy)).catch(() => {}); } const j = await x.json().catch(() => ({})); x.ok ? reply({ data: j }) : fail(x, j); })
        .catch(async () => { const hit = lists ? await box().then((c) => c.match(path)).catch(() => null) : null; hit ? reply({ data: await hit.json() }) : reply({ error: "Laptop unreachable" }); });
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
    if (musicDock?.contains(f)) { const to = Math.min(12000, Math.max(40, e.data.h)), from = f.offsetHeight; f.style.height = `${to}px`; musicDock.classList.add("ct-view-ready"); dockMorph(from, to); return; } // the docked player resizes in one step and morphs on the GPU (no per-frame layout, no chat refit)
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

  // Together opens on the same start screen as the other chats: one mark, one line, a few ways in.
  function togetherWelcome() {
    const w = el("div", "ct-tw ct-solo ct-v-together"), ico = el("span", "ct-tw-ico ct-solo-ico");
    ico.innerHTML = dockIcon("together");
    const starts = el("div", "ct-choices ct-tw-starts");
    for (const [label, text] of [["Plan a new feature", "Plan a new feature for Desktop: "], ["Challenge my idea", "Challenge this idea before I build it: "], ["What should I fix first?", "Look at my Desktop repo and notes. What should I fix or finish first, and why?"]]) {
      const b = el("button", "ct-choice", label); b.type = "button";
      b.onclick = (e) => { e.stopPropagation(); input.value = text; input.oninput(); input.focus(); if (!text.endsWith(": ")) form.requestSubmit(); };
      starts.append(b);
    }
    w.append(ico, el("h2", "ct-solo-name", "Together"), el("p", "ct-tw-line", "Claude talks it through, Grok challenges it, Antigravity checks, and Codex says what the build would take. Send a message any time to cut in."), starts);
    return w;
  }
  // Start screen for a single agent: its mark, one line, and a few ways to begin.
  function soloWelcome() {
    const id = chat === "local" ? "local" : chat === "codex" ? "codex" : chat === "antigravity" ? "antigravity" : chat === "grok" ? "grok" : "claude", w = el("div", `ct-tw ct-solo ct-v-${id}`), ico = el("span", "ct-tw-ico ct-solo-ico");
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
    const cutIn = on && (chat === "together" || api() === "/local/claude") && input.value.trim(); // typed text while working = send (cut in / steer), empty = stop
    form.classList.toggle("ct-working", on); setTimeout(() => paintQuick(), 0);
    showHint(on ? "" : HINTS[0]);
    send.classList.toggle("ct-busy", on && !cutIn); send.setAttribute("aria-label", cutIn || !on ? "Send" : "Stop"); send.title = cutIn || !on ? "Send" : "Stop";
    send.innerHTML = cutIn || !on ? SEND_ICON : STOP_ICON;
  }

  // The TV (tv-mode.mjs) is never typed on, so it must notice turns started on other devices by itself:
  // recheck the open conversation every 1.5s while idle (an unchanged transcript is a cheap no-op).
  const tvOn = () => !!document.documentElement.dataset.tv;
  setInterval(() => { if (tvOn() && active && !running && !following && sessionId && !document.hidden) loadHistory(sessionId); }, 1500);
  // Rebuild the conversation from the laptop's transcript (survives refreshes and works across devices).
  // Earlier exchanges are added above in place, one per frame, newest first: no rebuild, your place stays exactly where it is.
  function showEarlier() {
    if (!THREAD || !turnBase || earlierBusy || running || !lastGroups.length) return;
    earlierBusy = true;
    const btn = log.querySelector(".ct-earlier"); btn?.classList.add("ct-loading");
    let i = turnBase - 1; const stop = Math.max(0, turnBase - WINDOW);
    const one = () => {
      if (i < stop || !turns.length || !log.contains(turns[0].el)) { done(); return; }
      const g = lastGroups[i], first = turns[0].el, before = first.offsetTop, st = log.scrollTop;
      const tail = turns; turns = [];
      const t = makeTurn(g.user, i); t.lazy = true; t.key = JSON.stringify(g);
      for (const m of g.items) { if (m.role === "tool") { sendNow(t, t.notes, true); t.notes = ""; addTool(t, m.name, m.input); } else t.notes = t.notes ? `${t.notes}\n\n${m.text}` : m.text; }
      setAnswer(t, t.notes); t.notes = ""; paintWork(t, false);
      turns = [t, ...tail]; turnBase = i;
      t.el.classList.add("ct-seen", "ct-arrive"); log.insertBefore(t.el, first);
      log.scrollTop = st + first.offsetTop - before;   // what you're reading doesn't move (absolute, so a browser's own anchoring can't double it)
      t.watched = true; viewWatch.observe(t.el);
      i--; requestAnimationFrame(one);
    };
    const done = () => { earlierBusy = false; if (turnBase > 0) btn?.classList.remove("ct-loading"); else btn?.remove(); };
    requestAnimationFrame(() => requestAnimationFrame(one));   // let the loading dots show first
  }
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
      // Group into exchanges; in thread mode keep only the latest few and reuse the ones that didn't change,
      // so a new message costs one exchange of work instead of rebuilding the whole conversation.
      const groups = []; lastGroups = groups;
      for (const m of messages) { if (m.role === "user" || !groups.length) groups.push({ user: m.role === "user" ? m.text : null, items: [] }); if (m.role !== "user") groups.at(-1).items.push(m); }
      const kept = turns.length && log.contains(turns[0].el) && turnBase < groups.length;   // new messages grow the window instead of sliding it (no full rebuild)
      const start = !THREAD ? 0 : wantBase ?? (kept ? turnBase : Math.max(0, groups.length - WINDOW)); wantBase = null;
      const keys = groups.slice(start).map((g) => JSON.stringify(g));
      let same = 0;
      if (THREAD && start === turnBase && log.contains(turns[0]?.el ?? null)) while (same < turns.length && same < keys.length && turns[same].key === keys[same] && !(same === turns.length - 1 && turns[same].pond)) same++;
      if (!same) { log.replaceChildren(); turns = []; }
      else { for (const x of turns.splice(same)) { viewWatch.unobserve(x.el); x.el.remove(); } for (const n of [...log.children]) if (!n.classList.contains("ct-turn") && !n.classList.contains("ct-earlier")) n.remove(); }
      turnBase = start;
      let earlier = log.querySelector(".ct-earlier");
      if (THREAD && start > 0) { if (!earlier) { earlier = el("button", "ct-earlier", "Earlier messages"); earlier.type = "button"; earlier.onclick = showEarlier; } log.prepend(earlier); } else earlier?.remove();
      let t = null;
      const finish = () => { if (t) { setAnswer(t, t.notes); t.notes = ""; paintWork(t, false); } };
      groups.slice(start + same).forEach((g, k) => {
        finish(); t = makeTurn(g.user); t.key = keys[same + k];
        for (const m of g.items) {
          if (m.role === "tool") { sendNow(t, t.notes, true); t.notes = ""; addTool(t, m.name, m.input); }
          else t.notes = t.notes ? `${t.notes}\n\n${m.text}` : m.text;
        }
      });
      finish();
      turns.forEach((x) => { x.seenOnce = true; });
      if (!messages.length) log.append(el("p", "ct-hint", "Continuing this conversation."));
      if (THREAD && !firstLoad && !follow && keepFromBottom == null) keepFromBottom = log.scrollHeight - log.scrollTop;   // reading higher up: stay put
      const restoreTo = !THREAD && firstLoad && savedPos && savedPos !== "latest" && Number(savedPos) < turns.length ? Number(savedPos) : null;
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
      chatsMeta.textContent = sessions.length ? `${sessions.length} saved` : "none yet";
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
  // Typed music commands run on this page with no AI turn: "play witt", "shuffle", "pause", "next"… drive a small player docked above the
  // message box. play/shuffle <words> only counts when the library actually has a match; anything else goes to the chat as normal.
  let musicDock = null;
  const MUSIC_KEEP = "ct-music-keep-v1";
  let keptForGood = false; // ask the browser once to never clear the saved songs on its own
  const keepForGood = () => { if (!keptForGood) { keptForGood = true; navigator.storage?.persist?.().catch(() => {}); } };
  // The phone's lock screen / Control Center reads the page's Media Session: mirror the playing view's song and route next/prev back to it.
  let npFrame = null;
  let musicNow = {};
  const tellIsland = (m) => { musicNow = { ...musicNow, ...m }; dispatchEvent(new CustomEvent('ct-music-state', { detail: m })); };
  const setDockOpen = (open) => { if (!musicDock) return; musicDock.classList.toggle('is-tucked', !open); if (!open) musicDock.classList.remove('is-big'); musicScrim?.classList.toggle('on', open && musicDock.classList.contains('is-big')); tellIsland({ open }); };
  // Smooth size changes: grow = the full-size player is revealed by a clip that opens from the pill's edge; shrink = a quick settle. Transforms/clips only.
  let musicScrim = null;
  const dockMorph = (from, to) => {
    if (!musicDock || musicDock.classList.contains('is-tucked') || Math.abs(to - from) < 24 || !from || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
    const up = getComputedStyle(musicDock).top === 'auto', d = Math.max(0, to - from), r = ' round 28px';
    musicDock.getAnimations().forEach((a) => a.cancel());
    if (to > from) { musicDock.animate([{ clipPath: up ? `inset(${d}px 0 0 0${r})` : `inset(0 0 ${d}px 0${r})` }, { clipPath: `inset(0 0 0 0${r})` }], { duration: 440, easing: 'cubic-bezier(.2,.9,.22,1)' }); musicDock.animate([{ transform: 'scale(.95)' }, { transform: 'none' }], { duration: 620, easing: CT_SPRING }); }
    else musicDock.animate([{ transform: `translateY(${up ? 14 : -14}px) scale(.9)` }, { transform: 'none' }], { duration: 600, easing: CT_SPRING });
  };
  // Your finger moves the player (rubber-banded); letting go springs it home, or carries on into grow / slim / tuck.
  let lastDrag = '', awaying = false;
  const dockDrag = (v, act) => {
    if (!musicDock) return;
    if (v !== 'end') { const a = Math.abs(v), up = v < 0, ty = up ? -Math.min(36, a * 0.35) : a * 0.8 / (1 + a / 360), s = up ? 1 + Math.min(0.06, a / 1400) : 1 - Math.min(0.12, a / 1600);
      musicDock.getAnimations().forEach((x) => x.cancel()); musicDock.style.transform = `translateY(${ty.toFixed(1)}px) scale(${s.toFixed(3)})`; return; }
    const from = musicDock.style.transform; musicDock.style.transform = '';
    if (act === 'tuck' || act === 'slim') { lastDrag = from; return; } // the fly-away / fold carries on from where your finger left it
    if (from) musicDock.animate([{ transform: from }, { transform: 'none' }], { duration: 560, easing: CT_SPRING });
  };
  const dockAway = (done) => {
    if (!musicDock || musicDock.classList.contains('is-tucked') || matchMedia('(prefers-reduced-motion:reduce)').matches) { lastDrag = ''; return done(); }
    if (awaying) return; awaying = true; musicScrim?.classList.remove('on');
    const up = getComputedStyle(musicDock).top === 'auto', from = lastDrag || 'none'; lastDrag = ''; musicDock.getAnimations().forEach((a) => a.cancel());
    const a = musicDock.animate([{ transform: from, opacity: 1 }, { transform: `translateY(${up ? 34 : -34}px) scale(.55)`, opacity: 0 }], { duration: 280, easing: 'cubic-bezier(.55,0,.8,.25)', fill: 'forwards' });
    a.onfinish = () => { awaying = false; done(); a.cancel(); }; // hidden first, then drop the animation so it can't flash
  };
  const dockSlimming = () => { // the full player folds down toward the pill before it swaps
    if (!musicDock || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
    musicScrim?.classList.remove('on'); const up = getComputedStyle(musicDock).top === 'auto', d = Math.max(0, musicDock.offsetHeight - 76), from = lastDrag || 'none'; lastDrag = '';
    musicDock.getAnimations().forEach((a) => a.cancel());
    musicDock.animate([{ clipPath: 'inset(0 0 0 0 round 28px)', transform: from }, { clipPath: up ? `inset(${d}px 0 0 0 round 28px)` : `inset(0 0 ${d}px 0 round 28px)`, transform: 'none' }], { duration: 230, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'forwards' });
  };
  function ensureScrim() { if (!musicScrim) { musicScrim = el("div", "ct-music-scrim"); musicScrim.onclick = () => glanceDock ? closeGlance() : musicDock?.querySelector("iframe")?.contentWindow?.postMessage({ ctMusicCmd: { op: "slim" } }, "*"); } return musicScrim; } // tap outside: close the glance, or the full player goes back to the pill
  // Glance sheets: tapping health / money / next in the island opens its view here (same sheet look and motion as the music player).
  let glanceDock = null, glanceKind = null;
  const closeGlance = () => {
    if (!glanceDock) return; const d = glanceDock, up = getComputedStyle(d).top === 'auto'; glanceDock = null; glanceKind = null; musicScrim?.classList.remove('on');
    if (matchMedia('(prefers-reduced-motion:reduce)').matches) return d.remove();
    d.getAnimations().forEach((a) => a.cancel()); d.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${up ? 34 : -34}px) scale(.55)`, opacity: 0 }], { duration: 260, easing: 'cubic-bezier(.55,0,.8,.25)', fill: 'forwards' }).onfinish = () => d.remove();
  };
  addEventListener('ct-glance-close', () => closeGlance());
  addEventListener('ct-glance-open', (e) => {
    if (!claudePane.offsetParent) return; const { kind, src, only } = e.detail || {}; if (!src) return;
    if (glanceKind === kind) { if (only !== 'open') closeGlance(); return; }
    closeGlance(); if (musicDock && !musicDock.classList.contains('is-tucked')) { musicDock.querySelector('iframe')?.contentWindow?.postMessage({ ctMusicCmd: { op: 'collapse' } }, '*'); dockAway(() => setDockOpen(false)); }
    glanceKind = kind; glanceDock = el('div', 'ct-view ct-music-dock ct-glance-dock is-big'); glanceDock.dataset.k = kind;
    const t = document.createElement('template'); t.className = 'ct-view-src'; t.content.append(document.createTextNode(src)); glanceDock.append(t);
    ensureScrim(); claudePane.insertBefore(musicScrim, form); claudePane.insertBefore(glanceDock, form); requestAnimationFrame(() => musicScrim.classList.add('on'));
    mountViews(glanceDock.parentNode);
  });
  addEventListener('ct-music-toggle', () => closeGlance());
  addEventListener('ct-music-swipe', (e) => {
    if (!claudePane.offsetParent) return; const up = e.detail?.dir === 'up';
    if (!musicDock) { if (up) dispatchEvent(new CustomEvent('ct-music-toggle')); return; }
    const tucked = musicDock.classList.contains('is-tucked'), big = musicDock.classList.contains('is-big');
    if (up) { if (tucked) dispatchEvent(new CustomEvent('ct-music-toggle')); else if (!big) tellDock('open'); }
    else if (big) tellDock('slim'); else if (!tucked) dispatchEvent(new CustomEvent('ct-music-toggle'));
  });
  // Load the player quietly (tucked) once the chat is idle, so the first tap on the note opens instantly instead of building it mid-animation.
  setTimeout(() => { const go = () => { if (chat !== "together" && chat !== "local" && !musicDock && claudePane.offsetParent && !document.querySelector('.ct-music-dock')) dockMusic({}); }; (window.requestIdleCallback || setTimeout)(go, { timeout: 4000 }); }, 2500);
  addEventListener('ct-music-toggle', () => {
    if (!musicDock) { if (claudePane.offsetParent && !document.querySelector('.ct-music-dock')) dockMusic({ open: true }); return; }
    const open = musicDock.classList.contains('is-tucked'); musicDock.querySelector('iframe')?.contentWindow?.postMessage({ ctMusicCmd: { op: open ? 'slim' : 'collapse' } }, '*'); if (open) setDockOpen(true); else dockAway(() => setDockOpen(false)); // the note opens the slim pill; the pill grows on tap/swipe
  });
  addEventListener('ct-music-cmd', (e) => { if (musicDock && ['pause', 'resume', 'next', 'prev'].includes(e.detail?.op)) tellDock(e.detail.op); });
  const pageNowPlaying = (f, m) => {
    if (musicDock?.contains(f)) tellIsland(m.title != null ? { id: m.id, title: m.title, artist: m.artist, art: m.art } : { state: m.state });
    const ms = navigator.mediaSession; if (!ms) return;
    const send = (op) => npFrame?.isConnected && npFrame.contentWindow?.postMessage({ ctMusicCmd: { op } }, "*");
    if (npFrame !== f) { npFrame = f; for (const [k, op] of [["nexttrack", "next"], ["previoustrack", "prev"], ["play", "resume"], ["pause", "pause"]]) try { ms.setActionHandler(k, () => send(op)); } catch {}
      for (const k of ["seekforward", "seekbackward"]) try { ms.setActionHandler(k, null); } catch {} }
    try {
      if (m.title != null && typeof MediaMetadata !== "undefined") { const id = /^[\w-]{1,80}$/.test(m.art || "") ? m.art : "";
        ms.metadata = new MediaMetadata({ title: String(m.title).slice(0, 200), artist: String(m.artist || "").slice(0, 200), album: String(m.album || "").slice(0, 200), artwork: id ? [{ src: `/local/music/art/${id}`, sizes: "512x512" }] : [] }); }
      if (m.state === "playing" || m.state === "paused") { ms.playbackState = m.state; if (m.duration > 0) ms.setPositionState({ duration: +m.duration, position: Math.min(+m.position || 0, +m.duration), playbackRate: 1 }); }
    } catch {}
  };
  const MUSIC_RX = /^(play|shuffle|pause|stop music|resume|next|skip|prev|previous)(?:\s+(.{1,80}))?$/i;
  const tellDock = (op, q = "") => musicDock?.querySelector("iframe")?.contentWindow?.postMessage({ ctMusicCmd: { op, q } }, "*");
  async function musicCommand(text) {
    const m = MUSIC_RX.exec(text.trim()); if (!m) return false;
    let op = m[1].toLowerCase(), q = (m[2] || "").trim();
    if (/^(some |my |the )?(music|songs?|tunes|something|anything|random|everything|it|all)( please)?$/i.test(q)) { if (op === "play") op = "shuffle"; q = ""; } // "play music" = shuffle the library
    op = { skip: "next", previous: "prev", "stop music": "pause" }[op] || op;
    if (["pause", "resume", "next", "prev"].includes(op)) { if (q || !musicDock) return false; tellDock(op); return true; }
    if (op === "play" && !q && musicDock) { tellDock("resume"); return true; }
    try {
      const r = await fetch(q ? `/local/music/api/search?q=${encodeURIComponent(q)}` : "/local/music/api/status", { cache: "no-store" }); if (!r.ok) return false;
      const j = await r.json(); if (q ? !(j.songs?.length || j.albums?.length) : !j.songs) return false;
    } catch { return false; }
    dockMusic(op === "shuffle" ? { shuffle: q || true } : { play: q });
    return true;
  }
  // The top-bar player: typed commands and music started from a reply both play here, never as a player lost up in the chat.
  function funAct(a) { // music lives out here; everything else is the island's (ct-fun-act)
    const id = String(a?.id ?? '').slice(0, 120);
    if (a?.op === 'play') { closeGlance(); dockMusic(id ? { open: true, play: id } : { open: true, shuffle: true }); return; }
    dispatchEvent(new CustomEvent('ct-fun-act', { detail: { op: String(a?.op ?? ''), id, value: a?.value } }));
  }
  function dockMusic(o) {
    if (musicDock && o.open && musicDock.classList.contains("is-tucked")) { musicDock.querySelector("iframe")?.contentWindow?.postMessage({ ctMusicCmd: { op: "slim" } }, "*"); setDockOpen(true); } // preloaded tucked: show it, or Play looks dead
    if (musicDock) { musicDock.querySelector("iframe")?.contentWindow?.postMessage({ ctMusicCmd: o.queue ? { op: "queue", queue: o.queue, label: o.label, shuffle: !!o.shuffle } : { op: o.shuffle ? "shuffle" : "play", q: typeof o.shuffle === "string" ? o.shuffle : o.play || "" } }, "*"); return; }
    musicDock = el("div", `ct-view ct-music-dock${o.open ? "" : " is-tucked"}`); tellIsland({ open: !!o.open });
    const t = document.createElement("template"); t.className = "ct-view-src";
    t.content.append(document.createTextNode(`kit.music(${JSON.stringify({ compact: true, tab: "play", ...o }).replace(/</g, "\\u003c")})`));
    musicDock.append(t); claudePane.insertBefore(musicDock, form); mountViews(musicDock.parentNode);
    ensureScrim(); claudePane.insertBefore(musicScrim, musicDock);
  }
  const cleanQueue = (list) => (Array.isArray(list) ? list : []).slice(0, 300).filter((x) => x && /^[\w.:-]{1,80}$/.test(x.id ?? "")).map((x) => ({ id: x.id, title: String(x.title ?? "").slice(0, 200), artist: String(x.artist ?? "").slice(0, 120), album: String(x.album ?? "").slice(0, 120), art: /^[\w.:-]{1,120}$/.test(x.art ?? "") ? x.art : "", duration: Number(x.duration) || 0 }));
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!attachments.length && MUSIC_RX.test(input.value.trim()) && await musicCommand(input.value)) { input.value = ""; input.oninput?.(); return; }
    const keepKeyboard = document.activeElement === input || Date.now() < focusHeldUntil;
    const cuttingIn = chat === "together" && (running || following) && input.value.trim();
    // Claude: a message typed while it works steers the running reply (it joins the same turn); an empty send still stops.
    if ((following || running) && api() === "/local/claude" && input.value.trim() && !attachments.length) {
      const text = input.value.trim(), live = turns.at(-1), runId = running?.runId || followRunId;
      input.value = ""; input.oninput();
      const b = el("div", "ct-msg ct-user ct-steer"); b.append(el("div", "ct-text", text));
      if (live?.work?.parentNode === live.el) live.el.insertBefore(b, live.work); else live?.el.append(b);
      const r = await post(`${api()}/steer`, { text, ...(sessionId ? { sessionId } : {}), ...(runId ? { runId } : {}) }).catch(() => null);
      if (r?.ok) { uxEvent("a", "steer"); return; }
      b.remove(); if (!input.value) { input.value = text; input.oninput(); }
      if (running || following) { toast?.("Couldn't add that to the running reply. Send it again when it finishes."); return; }
    }
    if ((following || running) && !cuttingIn) {
      uxEvent("a", "stop");
      post(`${api()}/stop`, { ...(sessionId ? { sessionId } : {}), ...((running?.runId || followRunId) ? { runId: running?.runId || followRunId } : {}) });
      controller?.abort();
      return;
    }
    if (cuttingIn) {
      const liveTurn = turns.at(-1);
      if (liveTurn && !liveTurn.el.querySelector(".ct-meta")) liveTurn.el.append(el("p", "ct-meta", "Stopped."));
      generation++;
      const old = controller;
      running = null; following = false; controller = null;
      if (sessionId) post(`${api()}/stop`, { sessionId });
      old?.abort();
    }
    const turnGeneration = generation;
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
    // Phones: sending drops the keyboard so the reply has the screen (owner, Dec 26). Keyboards/laptops keep typing.
    if (matchMedia("(pointer:coarse)").matches) input.blur();
    else if (keepKeyboard) input.focus({ preventScroll: true });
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
      liveViews = Infinity; // views that arrive in this reply may start music; views loaded from history never do
      await consumeChatStream(r, { signal: runController.signal, onEvent(ev) {
          running.lastEventAt = Date.now();
          if (turnGeneration !== generation) return;
          if (ev.type === "local_run") {
            running.runId = ev.runId; recoveryTask = ev.taskId || ev.runId; receipt("", "ct-r-delivered");
            if (chat === 'codex' && MODES.some(mode => mode[0] === ev.mode)) { modeSelect.value = ev.mode; chatPref('mode', ev.mode); pref(chat + '.mode', ev.mode); paintSettings(); }
            if (ev.cwd) { cwdInput.value = ev.cwd; chatPref('cwd', ev.cwd); paintSettings(); }
            if (ev.taskId) root.dataset.taskId = ev.taskId;
          }
          else if (ev.type === "local_rollover") t.el.append(el("p", "ct-meta ct-rollover", "Continued in a fresh chat to stay fast."));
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
          else if (ev.type === "together_voices") { markSeen(); current = String(ev.text ?? ""); shown = current.length; t.answer.classList.add("ct-streaming"); setAnswer(t, current); }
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
      liveViews = Date.now() + 4000;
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
      // A finished reply never moves the thread: you stay exactly where you are reading (paged view still starts at its top).
      requestAnimationFrame(() => { fitTurn(t); if (!THREAD) log.scrollTop = 0; }); setTimeout(() => { fitTurn(t); if (!THREAD) log.scrollTop = 0; jump.hidden = nearBottom(); }, 2400);
      running = null; controller = null; lastSig = ""; setBusy(false);
      loadSessions();
      voiceAfterTurn(t);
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
  cmd.value = chatPref("cmdDraft") || ""; cmd.addEventListener("input", () => chatPref("cmdDraft", cmd.value));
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
    histAt = -1; cmd.value = ""; chatPref("cmdDraft", "");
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
  // Typed drafts (chat and terminal) are saved on every keystroke and restored after the reload, so they never block it.
  // Only a reply still streaming and attached files (which can't survive a reload) hold it back.
  updatePill.onclick = () => {
    if (isAnyWorking() || running) return toast?.('Update is ready. It will apply as soon as the reply finishes.');
    if (hasAnyPendingInput() || attachments.length) return toast?.('Update is ready. Send or remove the attached file first; files can’t be kept across a reload.');
    reloadFor("update-pill");
  };
  root.append(updatePill);
  // Only real interaction counts (the screen's own scroll adjustments don't).
  for (const ev of ["pointerdown", "keydown", "wheel", "touchstart", "touchmove"]) root.addEventListener(ev, () => (lastTouch = Date.now()), { passive: true, capture: true });
  // Watching a run (poll) is fine to reload — it picks the run back up; a reply streaming to this page isn't.
  const quiet = () => !running && !attachments.length && !isOpen(panel) && document.activeElement !== cmd && document.activeElement !== input && !String(getSelection?.() ?? "").trim();
  function maybeReload(force) {
    if (!active || !updateReady || isAnyWorking() || hasAnyPendingInput() || !quiet()) return;
    if (document.hidden || force || Date.now() - lastTouch > 20000) reloadFor(force ? "update-visible" : document.hidden ? "update-hidden" : "update-idle");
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
      // Members (never the owner) accept the use-at-your-own-risk agreement before anything else.
      if (data.agreement?.needed) await agreementGate({ load: () => fetch("/local/agreement", { cache: "no-store" }).then((r) => r.json()),
        accept: (b) => fetch("/local/agreement", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({ ok: r.ok, ...(await r.json().catch(() => ({}))) })) });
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
    hasPendingInput() { return attachments.length > 0; }, // typed text is saved as a draft and restored after reload
    currentTab() { return tab; },
    pagerInfo() { return THREAD ? { n: 0, at: -1 } : { n: turns.length, at: view }; },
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
      turns = []; view = -1; turnBase = 0; wantBase = null; keepFromBottom = null; sessionId = null; input.value = ''; chatPref('draft', '');
      attachments.forEach((attachment) => attachment.url && URL.revokeObjectURL(attachment.url)); attachments = [];
      log.replaceChildren(); root.hidden = true; root.style.display = 'none';
    },
  };
}
