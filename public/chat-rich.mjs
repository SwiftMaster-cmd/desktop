// Shared escaped Markdown/widget renderer for the private and People chat surfaces.
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("lite"); // lite: see lite-mode.mjs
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
// A view runs as a page. Kit calls with no <script> tag would show up as source text, so wrap those.
export function viewSource(src) {
  const text = String(src ?? ""), trimmed = text.trim();
  if (!trimmed || /<script[\s>]/i.test(trimmed) || /^</.test(trimmed)) return text;
  return `<script>${trimmed.replace(/<\/script/gi, "<\\/script")}<\/script>`;
}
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


export { inline, plain, cells, placeTabIndicators, springHeight, prose, countUp, calcRows, blocks, rich, renderInto };
