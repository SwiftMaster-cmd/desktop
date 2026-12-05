// The visualization engine for Together Chat views.
//
// Agents describe WHAT matters (an insight, metrics with series, relations, extra sections); the engine decides HOW to
// show it for the room it has. Two self-contained functions, both serialized with toString() into the sandboxed view
// (like kitMain), so neither may reference anything outside its own body.
//
//   vizCore()  pure logic, no DOM: validate/normalize a spec, pick a visualization per metric, plan the layout for a
//              width, slice date ranges, compute deltas and freshness. Unit-tested in Node (test/ct-viz.test.mjs).
//   vizMain()  DOM renderer: adds kit.viz(spec) (and kit.vizSpec for the core) to the preloaded kit.
//
// Spec (all fields optional except metrics):
//   { title, subtitle,
//     source:   { name, syncedAt (epoch s/ms or ISO), period:"Dec 2–5", staleAfterH:24 },
//     insight:  { text, tone:"ok|warn|bad|info", metric:"<id>" },          // the one thing to read first
//     metrics:  [{ id, label, kind:"Sleep-only HRV", unit:"ms", value, tone, role:"primary|supporting|detail",
//                  series:[{t:"2026-12-02", v:52|null}] | [["2026-12-02", 52]],   // null = no reading, never filled in
//                  agg:"level|count", good:"up|down", goal:{target, label}, compare:{label, value}, viz:"auto|spark|bars|progress|card",
//                  asOf, note, source, decimals }],
//     relations:[{ from:"<id>", to:"<id>", text:"Resting HR fell as sleep rose" }],
//     sections: [{ type:"timeline|table|compare|progress|bars", title, open, … }],
//     know: { "Should know": [...], "Can know": [...] } }
export function vizCore() {
  const finite = (v) => typeof v === "number" && isFinite(v);
  const toMs = (t) => {
    if (t == null || t === "") return NaN;
    if (typeof t === "number") return t < 1e11 ? t * 1000 : t;
    const s = String(t).trim();
    return /^\d{4}-\d\d-\d\d$/.test(s) ? Date.parse(s + "T00:00:00") : Date.parse(s);
  };
  const slug = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "m";
  const num = (v) => (finite(v) ? v : typeof v === "string" && v.trim() !== "" && finite(Number(v.replace(/[, ]/g, ""))) ? Number(v.replace(/[, ]/g, "")) : null);

  // A series point is a reading or a gap. Anything that is not a real number becomes null — never 0, never the previous value.
  function cleanSeries(raw) {
    if (!Array.isArray(raw)) return [];
    const pts = raw.map((p, i) => {
      const o = Array.isArray(p) ? { t: p[0], v: p[1] } : p && typeof p === "object" ? p : { t: i, v: p };
      return { t: o.t ?? i, v: num(o.v), ms: toMs(o.t) };
    });
    if (pts.length > 1 && pts.every((p) => isFinite(p.ms))) pts.sort((a, b) => a.ms - b.ms);
    return pts;
  }

  const VIZ = new Set(["spark", "bars", "progress", "card"]);
  /** which visualization a metric deserves: progress for goals, a sparkline for a compact trend, bars for counts, else a plain number */
  function chooseViz(m) {
    if (VIZ.has(m.viz)) return m.viz;
    const n = m.series.filter((p) => p.v != null).length;
    if (m.goal && finite(m.goal.target) && m.value != null) return "progress";
    if (n >= 3) return m.agg === "count" ? "bars" : "spark";
    return "card";
  }

  const AGE = [[60e3, "just now"], [3600e3, (ms) => Math.round(ms / 60e3) + " min ago"], [86400e3, (ms) => Math.round(ms / 3600e3) + " h ago"], [Infinity, (ms) => Math.round(ms / 86400e3) + " d ago"]];
  const ago = (ms) => { for (const [lim, f] of AGE) if (ms < lim) return typeof f === "string" ? f : f(ms); return ""; };
  /** freshness of the data: { at, ageMs, ago, stale } — or null when nobody said when it was synced */
  function freshness(source, now) {
    const at = toMs(source?.syncedAt); if (!isFinite(at)) return null;
    const ageMs = Math.max(0, now - at), limit = (source.staleAfterH ?? 24) * 3600e3;
    return { at, ageMs, ago: ago(ageMs), stale: ageMs > limit };
  }

  /** the value shown for a metric must come from the same series the chart and table draw */
  function resolve(m, issues) {
    const valid = m.series.filter((p) => p.v != null), latest = valid.at(-1) || null;
    let shown = null;
    if (latest) {
      shown = latest.v;
      if (m.value != null && Math.abs(m.value - latest.v) > Math.max(1e-9, Math.abs(latest.v) * 1e-6))
        issues.push({ metric: m.id, kind: "mismatch", text: `${m.label}: stated ${m.value} but the series ends at ${latest.v}; showing the series.` });
    } else if (m.series.length === 0) shown = m.value;
    let trailing = 0; for (let i = m.series.length - 1; i >= 0 && m.series[i].v == null; i--) trailing++;
    return { shown, latest, valid, trailing, missing: m.series.length - valid.length };
  }

  /** change over the window shown: explicit compare, else first→last reading in the slice. { diff, pct, label, tone } */
  function delta(m, slice) {
    if (m.compare && finite(num(m.compare.value))) { const d = num(m.compare.value); return { diff: d, pct: null, label: m.compare.label || "", tone: toneOf(m, d) }; }
    const v = (slice || m.series).filter((p) => p.v != null); if (v.length < 2) return null;
    const a = v[0], b = v.at(-1), d = b.v - a.v;
    return { diff: d, pct: a.v ? (d / Math.abs(a.v)) * 100 : null, label: `since ${/^\d{4}-\d\d-\d\d/.test(a.t) ? new Date(a.t.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : a.t}`, tone: toneOf(m, d) };
  }
  const toneOf = (m, d) => (d === 0 || !m.good ? "" : (d > 0) === (m.good === "up") ? "ok" : "bad");

  const RANGES = [7, 14, 30, 90, 365];
  /** range chips for a series: only windows shorter than the data, plus All */
  function ranges(len) { const r = RANGES.filter((n) => n < len); return len > 1 ? [...r, "all"] : []; }
  function slice(series, r) { return r === "all" || !r ? series.slice() : series.slice(-r); }
  function stats(series) {
    const v = series.filter((p) => p.v != null).map((p) => p.v); if (!v.length) return null;
    return { min: Math.min(...v), max: Math.max(...v), avg: v.reduce((a, b) => a + b, 0) / v.length, n: v.length };
  }

  /** the room decides the layout, never the agent */
  function layout(w) {
    const tier = w < 340 ? "xs" : w < 560 ? "sm" : w < 900 ? "md" : w < 1400 ? "lg" : "tv";
    return { tier, split: w >= 560, minTile: tier === "xs" ? 136 : tier === "sm" ? 150 : tier === "tv" ? 240 : 190, fontPx: tier === "tv" ? 19 : 14, chartH: tier === "xs" ? 150 : tier === "tv" ? 280 : 190 };
  }

  /** number + unit, split so the renderer can keep the unit visible but quiet. Money prefixes. */
  function fmt(v, unit = "", decimals) {
    if (v == null || !finite(v)) return { num: "—", unit: "", prefix: "" };
    const a = Math.abs(v), money = /^[$€£]$/.test(unit), d = decimals ?? (money ? (Number.isInteger(v) ? 0 : 2) : a >= 1000 ? 0 : a >= 100 ? 0 : Number.isInteger(v) ? 0 : a >= 10 ? 1 : 2);
    const s = v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: d });
    return /^[$€£]$/.test(unit) ? { num: s, unit: "", prefix: unit } : { num: s, unit, prefix: "" };
  }
  const fmtStr = (v, unit, d) => { const f = fmt(v, unit, d); return f.prefix + f.num + (f.unit ? (/^[%°]/.test(f.unit) ? "" : " ") + f.unit : ""); };

  /** validate + normalize. Never throws; problems become `issues` the renderer can show under "Data & source". */
  function normalize(spec, now = Date.now()) {
    const issues = [], s = spec && typeof spec === "object" ? spec : {};
    const seen = new Map(), metrics = (Array.isArray(s.metrics) ? s.metrics : []).filter((m) => m && typeof m === "object").map((m, i) => {
      const label = String(m.label ?? m.id ?? `Metric ${i + 1}`);
      let id = String(m.id ?? slug(label)); if (seen.has(id)) id += "-" + (i + 1); seen.set(id, label);
      const o = { ...m, id, label, unit: m.unit ?? "", series: cleanSeries(m.series), value: num(m.value) };
      const r = resolve(o, issues); Object.assign(o, { shown: r.shown, latest: r.latest, trailing: r.trailing, missing: r.missing, validN: r.valid.length });
      o.status = r.shown == null ? "nodata" : r.trailing > 0 ? "partial" : "ok";
      if (r.trailing > 0) issues.push({ metric: id, kind: "unsynced", text: `${label}: no reading for the last ${r.trailing} ${r.trailing === 1 ? "day" : "days"}; not filled in.` });
      if (r.missing > r.trailing) issues.push({ metric: id, kind: "gap", text: `${label}: ${r.missing - r.trailing} missing ${r.missing - r.trailing === 1 ? "reading" : "readings"} inside the range (shown as gaps).` });
      o.viz = chooseViz(o);
      return o;
    });
    // two measurements that read alike must say what they are
    const byLabel = new Map(); for (const m of metrics) { const k = m.label.toLowerCase(); (byLabel.get(k) || byLabel.set(k, []).get(k)).push(m); }
    for (const [, g] of byLabel) if (g.length > 1 && g.some((m) => !m.kind)) issues.push({ kind: "ambiguous", text: `"${g[0].label}" appears ${g.length} times without a "kind" saying how each is measured.` });
    // roles: one primary (the insight's metric, else the first marked, else the first), the rest supporting, "detail" stay in the drawer
    const want = s.insight?.metric, pri = metrics.find((m) => m.id === want) || metrics.find((m) => m.role === "primary") || metrics[0] || null;
    for (const m of metrics) m.role = m === pri ? "primary" : m.role === "detail" ? "detail" : "supporting";
    const ids = new Set(metrics.map((m) => m.id)), relations = (Array.isArray(s.relations) ? s.relations : []).filter((r) => r && r.text && (!r.from || ids.has(r.from)) && (!r.to || ids.has(r.to)));
    for (const m of metrics) m.delta = delta(m);
    const insight = s.insight && s.insight.text ? { text: String(s.insight.text), tone: s.insight.tone || "", metric: pri?.id } : null;
    return { title: s.title ? String(s.title) : "", subtitle: s.subtitle ? String(s.subtitle) : "", source: s.source || null, fresh: freshness(s.source, now), insight, primary: pri, metrics, relations, sections: Array.isArray(s.sections) ? s.sections : [], know: s.know || null, issues };
  }

  return { normalize, chooseViz, layout, ranges, slice, stats, delta, fmt, fmtStr, freshness, ago, toMs, cleanSeries, slug };
}

// ---------------------------------------------------------------------------------------------------------------------
export function vizMain(core) {
  const kit = window.kit, { esc } = kit, C = core;
  const css = `
  .v{display:grid;gap:18px;font-size:var(--v-fs,14px);min-width:0}
  .v *{min-width:0}
  .v-head h2{margin:0;font-size:1.25em;font-weight:650;letter-spacing:-.015em;line-height:1.2;overflow-wrap:anywhere}
  .v-meta{margin:3px 0 0;color:var(--muted);font-size:.86em;display:flex;flex-wrap:wrap;gap:2px 10px}
  .v-meta .stale{color:#f0a030}
  .v-hero{display:grid;gap:14px}
  .v[data-split="1"] .v-hero.has-primary{grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);align-items:end;gap:28px}
  .v-insight{display:flex;gap:10px;align-items:flex-start}
  .v-insight p{margin:0;font-size:1.32em;line-height:1.28;font-weight:600;letter-spacing:-.012em;overflow-wrap:anywhere}
  .v-dot{flex:none;width:9px;height:9px;border-radius:50%;margin-top:.5em;background:var(--muted)}
  .v-dot[data-tone=ok],.v-bar[data-tone=ok] i{background:#3fbf7f}.v-dot[data-tone=warn],.v-bar[data-tone=warn] i{background:#f0a030}.v-dot[data-tone=bad],.v-bar[data-tone=bad] i{background:#ff6b5f}.v-dot[data-tone=info]{background:var(--s1)}
  .v-rel{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
  .v-rel button{border:0;background:var(--soft);color:var(--muted);font:inherit;font-size:.84em;padding:5px 10px;border-radius:999px;cursor:pointer;text-align:left;transition:background .2s,color .2s}
  .v-rel button:hover{color:var(--text)}
  .v-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--v-min,150px)),1fr));column-gap:20px}
  .v-t{position:relative;padding:11px 0 12px;border-top:1px solid var(--line);cursor:pointer;-webkit-tap-highlight-color:transparent;outline:none;animation:v-in .45s cubic-bezier(.22,1,.36,1) both}
  .v-t:focus-visible .v-lab{color:var(--text);text-decoration:underline}
  .v-t.big{border-top:0;padding-top:0}
  .v-lab{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 6px;padding-right:18px;color:var(--muted);font-size:.86em;line-height:1.25}
  .v-lab em{font-style:normal;font-size:.9em;opacity:.8;overflow-wrap:anywhere}
  .v-lab .v-chev{position:absolute;right:0;top:13px;transition:transform .3s cubic-bezier(.22,1,.36,1);opacity:.55;flex:none}
  .v-t.open .v-chev{transform:rotate(90deg)}
  .v-val{display:flex;align-items:baseline;gap:5px;flex-wrap:wrap;margin-top:3px;font-variant-numeric:tabular-nums}
  .v-val b{font-size:1.75em;font-weight:650;letter-spacing:-.025em;line-height:1.05}
  .v-t.big .v-val b{font-size:clamp(2.4em,13vw,3.6em);font-weight:620}
  .v-val small{font-size:.9em;color:var(--muted);font-weight:500}
  .v-t.nodata .v-val b{color:var(--muted);font-weight:500}
  .v-d{margin-top:2px;font-size:.84em;color:var(--muted);font-variant-numeric:tabular-nums;display:flex;flex-wrap:wrap;gap:0 6px}
  .v-d .up,.v-d .ok{color:#3fbf7f}.v-d .bad{color:#ff6b5f}.v-d .warn{color:#f0a030}
  .v-mini{display:block;margin-top:8px;width:100%}
  .v-mini svg{display:block;width:100%;height:30px;overflow:visible}
  .v-t.big .v-mini svg{height:54px}
  .v-bar{height:5px;border-radius:5px;background:var(--soft);overflow:hidden;margin-top:9px}.v-bar i{display:block;height:100%;border-radius:inherit;background:var(--s1);transform-origin:left;animation:v-fill .8s cubic-bezier(.22,1,.36,1) both}
  .v-upd{animation:v-flash 1.1s ease-out}
  .v-panel{grid-column:1/-1;display:grid;grid-template-rows:0fr;transition:grid-template-rows .42s cubic-bezier(.22,1,.36,1)}
  .v-panel.open{grid-template-rows:1fr}.v-panel>div{overflow:hidden}
  .v-pin{background:var(--soft);border-radius:14px;padding:12px 14px;margin:2px 0 12px;display:grid;gap:10px;opacity:0;transform:translateY(-4px);transition:opacity .3s .08s,transform .4s .08s cubic-bezier(.22,1,.36,1)}
  .v-panel.open .v-pin{opacity:1;transform:none}
  .v-pt{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}
  .v-chips{display:flex;gap:4px;padding:2px;border-radius:9px;background:color-mix(in srgb,var(--muted) 14%,transparent)}
  .v-chips button{border:0;background:none;color:var(--muted);font:600 .8em system-ui;padding:4px 10px;border-radius:7px;cursor:pointer}
  .v-chips button.on{background:var(--tile);color:var(--text);box-shadow:0 1px 2px #0000002a}
  .v-read{font-variant-numeric:tabular-nums;font-size:.95em;min-height:1.3em}.v-read b{font-weight:650}.v-read span{color:var(--muted)}
  .v-chart{display:block;width:100%;touch-action:pan-y;user-select:none;-webkit-user-select:none}
  .v-chart text{font:500 10px system-ui;fill:var(--muted)}
  .v-chart .ln{fill:none;stroke:var(--s1);stroke-width:2;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:1;stroke-dashoffset:0;animation:v-draw .9s cubic-bezier(.45,.05,.3,1) both}
  .v-chart .gp{stroke:var(--muted);stroke-width:1;stroke-dasharray:2 3;opacity:.5}
  .v-chart .gl{stroke:color-mix(in srgb,var(--muted) 22%,transparent)}
  .v-chart .tg{stroke:var(--s3);stroke-dasharray:4 3;stroke-width:1.25}
  .v-chart .mk{fill:var(--s1);stroke:var(--tile);stroke-width:2}
  .v-chart .bar{fill:var(--s1);opacity:.85;transform-box:fill-box;transform-origin:50% 100%;animation:v-grow .6s cubic-bezier(.22,1,.36,1) both}
  .v-chart .bar.sel{opacity:1}.v-chart .nr{fill:var(--muted);opacity:.35}
  .v-facts{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:.86em;color:var(--muted);font-variant-numeric:tabular-nums}.v-facts b{color:var(--text);font-weight:600}
  .v-rec{width:100%;border-collapse:collapse;font-size:.9em;font-variant-numeric:tabular-nums}
  .v-rec td,.v-rec th{padding:6px 0;border-top:1px solid var(--line);text-align:left}.v-rec th{font-weight:500;color:var(--muted)}.v-rec td:last-child{text-align:right}
  .v-rec .no{color:var(--muted)}
  .v-more{border:0;background:none;color:var(--s1);font:600 .86em system-ui;padding:4px 0;cursor:pointer;justify-self:start}
  .v-note{margin:0;color:var(--muted);font-size:.84em;line-height:1.4}
  .v-sec{border-top:1px solid var(--line);padding-top:2px}
  .v-sec>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;padding:10px 0;font-weight:600;font-size:.95em}
  .v-sec>summary::-webkit-details-marker{display:none}.v-sec>summary em{font-style:normal;font-weight:400;color:var(--muted);font-size:.9em}
  .v-sec>summary::after{content:"";margin-left:auto;width:7px;height:7px;border-right:1.5px solid var(--muted);border-bottom:1.5px solid var(--muted);transform:rotate(45deg);transition:transform .3s}
  .v-sec[open]>summary::after{transform:rotate(-135deg)}
  .v-sb{padding:0 0 12px;display:grid;gap:10px;animation:v-in .35s both}
  .v-tl{display:grid;gap:0}.v-ev{display:grid;grid-template-columns:auto 1fr auto;gap:0 12px;padding:8px 0;cursor:pointer}
  .v-ev .rail{width:9px;display:flex;flex-direction:column;align-items:center}.v-ev .rail i{width:9px;height:9px;border-radius:50%;background:var(--muted);margin-top:.35em}.v-ev .rail s{flex:1;width:1px;background:var(--line);margin-top:3px}
  .v-ev[data-tone=ok] .rail i{background:#3fbf7f}.v-ev[data-tone=warn] .rail i{background:#f0a030}.v-ev[data-tone=bad] .rail i{background:#ff6b5f}
  .v-ev p{margin:0;overflow-wrap:anywhere}.v-ev small{color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}.v-ev .dt{grid-column:2/-1;color:var(--muted);font-size:.88em;display:none;margin-top:3px}.v-ev.open .dt{display:block}
  .v-cmp{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:12px}
  .v-opt{border-top:2px solid var(--line);padding-top:8px;display:grid;gap:6px;align-content:start}.v-opt.rec{border-top-color:var(--s1)}
  .v-opt h4{margin:0;font-size:1em;font-weight:650;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}.v-opt h4 em{font-style:normal;font-size:.76em;font-weight:600;color:var(--s1)}
  .v-opt p{margin:0;color:var(--muted);font-size:.9em}.v-opt ul{margin:0;padding:0;list-style:none;font-size:.9em;display:grid;gap:3px}
  .v-opt li::before{content:"+ ";color:#3fbf7f;font-weight:700}.v-opt li.con::before{content:"– ";color:#ff6b5f}
  .v-opt dl{margin:0;display:grid;grid-template-columns:1fr auto;gap:2px 10px;font-size:.88em;font-variant-numeric:tabular-nums}.v-opt dt{color:var(--muted)}.v-opt dd{margin:0;font-weight:600}
  .v-hb{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;align-items:baseline;font-size:.92em;font-variant-numeric:tabular-nums}.v-hb+.v-hb{margin-top:6px}
  .v-hb .v-bar{grid-column:1/-1;margin-top:3px}.v-hb span{overflow-wrap:anywhere}
  .v-issue{font-size:.86em;color:var(--muted);padding-left:12px;position:relative}.v-issue::before{content:"";position:absolute;left:0;top:.5em;width:6px;height:6px;border-radius:50%;background:#f0a030}
  .v-raw{overflow-x:auto;-webkit-overflow-scrolling:touch}.v-raw table{border-collapse:collapse;font-size:.84em;font-variant-numeric:tabular-nums;white-space:nowrap}.v-raw th,.v-raw td{padding:4px 12px 4px 0;text-align:left}.v-raw th{color:var(--muted);font-weight:500;position:sticky;top:0}
  @keyframes v-in{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}
  @keyframes v-fill{from{transform:scaleX(0)}}@keyframes v-grow{from{transform:scaleY(0)}}@keyframes v-draw{from{stroke-dashoffset:1}}
  @keyframes v-flash{0%{background:color-mix(in srgb,var(--s1) 22%,transparent)}100%{background:transparent}}
  @media(prefers-reduced-motion:reduce){.v *{animation:none!important;transition:none!important}}
  `;
  const st = document.createElement("style"); st.textContent = css; document.head.append(st);

  const SVG = "http://www.w3.org/2000/svg";
  const num = (v, u, d) => { const f = C.fmt(v, u, d); return `${f.prefix ? `<small>${esc(f.prefix)}</small>` : ""}<b>${esc(f.num)}</b>${f.unit ? `<small>${esc(f.unit)}</small>` : ""}`; };
  const when = (t) => { const ms = C.toMs(t); return isFinite(ms) ? new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : String(t); };
  const arrow = (d) => (d > 0 ? "↑" : d < 0 ? "↓" : "→");

  // ---- mini visuals ----
  // A sparkline draws only real readings: gaps split the line, a lone reading is a dot. It never reaches past the last reading.
  function segments(pts) { const segs = []; let cur = []; pts.forEach((p, i) => { if (p.v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push({ ...p, i }); }); if (cur.length) segs.push(cur); return segs; }
  function sparkSvg(m, pts) {
    const v = pts.filter((p) => p.v != null).map((p) => p.v); if (v.length < 2) return "";
    const mn = Math.min(...v), mx = Math.max(...v), n = pts.length, X = (i) => (n > 1 ? (i / (n - 1)) * 100 : 50), Y = (x) => 24 - ((x - mn) / (mx - mn || 1)) * 20;
    if (m.viz === "bars") { const top = Math.max(...v, 1), bw = 100 / n; return `<svg viewBox="0 0 100 26" preserveAspectRatio="none">${pts.map((p, i) => (p.v == null ? `<rect class="nr" x="${i * bw + bw * 0.3}" y="24" width="${bw * 0.4}" height="1.5"/>` : `<rect x="${i * bw + bw * 0.12}" y="${26 - Math.max(1.5, (p.v / top) * 24)}" width="${bw * 0.76}" height="${Math.max(1.5, (p.v / top) * 24)}" rx="1" fill="var(--s1)" opacity="${i === n - 1 ? 1 : 0.55}"/>`)).join("")}</svg>`; }
    let d = ""; for (const s of segments(pts)) d += s.length === 1 ? "" : "M" + s.map((p) => `${X(p.i).toFixed(2)},${Y(p.v).toFixed(2)}`).join("L");
    return `<svg viewBox="0 0 100 28" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="var(--s1)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }
  const goalFrac = (m) => (m.shown != null && m.goal && m.goal.target ? Math.max(0, Math.min(1, m.shown / m.goal.target)) : 0);

  function deltaHtml(m) {
    if (m.status === "nodata") return `<div class="v-d"><span>No reading yet</span></div>`;
    const bits = [];
    if (m.status === "partial") bits.push(`<span class="warn">Last reading ${esc(when(m.latest.t))}</span>`);
    if (m.goal && finite(m.goal.target)) bits.push(`<span>of ${esc(C.fmtStr(m.goal.target, m.unit))}${m.goal.label ? " " + esc(m.goal.label) : ""}</span>`);
    else if (m.delta) { const d = m.delta; bits.push(`<span class="${d.tone}">${arrow(d.diff)} ${esc(C.fmtStr(Math.abs(d.diff), m.unit))}</span>`, ...(d.label ? [`<span>${esc(d.label)}</span>`] : [])); }
    return bits.length ? `<div class="v-d">${bits.join("")}</div>` : "";
  }
  const finite = (x) => typeof x === "number" && isFinite(x);

  function tileHtml(m, big, i) {
    const mini = m.viz === "progress" ? `<div class="v-bar" data-tone="${m.tone || ""}"><i style="width:${Math.round(goalFrac(m) * 100)}%"></i></div>` : m.viz === "spark" || m.viz === "bars" ? `<span class="v-mini">${sparkSvg(m, m.series)}</span>` : "";
    return `<div class="v-t${big ? " big" : ""}${m.status === "nodata" ? " nodata" : ""}" data-id="${esc(m.id)}" tabindex="0" role="button" aria-expanded="false" style="animation-delay:${i * 45}ms">
      <div class="v-lab"><span>${esc(m.label)}</span>${m.kind ? `<em>${esc(m.kind)}</em>` : ""}<svg class="v-chev" width="8" height="10" viewBox="0 0 8 10"><path d="M2 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <div class="v-val" data-v="${m.shown ?? ""}">${m.status === "nodata" ? "<b>—</b>" : num(m.shown, m.unit, m.decimals)}</div>${deltaHtml(m)}${mini}</div>`;
  }

  // ---- the expanded chart: interactive, honest about gaps ----
  function chartSvg(m, pts, w, h, sel) {
    const L = 34, R = 8, T = 10, B = 20, pw = w - L - R, ph = h - T - B, n = pts.length;
    const vs = pts.filter((p) => p.v != null).map((p) => p.v); if (!vs.length) return { svg: `<svg class="v-chart" viewBox="0 0 ${w} 40"><text x="0" y="24">No readings in this range</text></svg>`, pos: [] };
    const count = m.agg === "count" || m.viz === "bars";
    let lo = count ? 0 : Math.min(...vs), hi = Math.max(...vs, m.goal?.target ?? -Infinity); if (!count && m.goal && finite(m.goal.target)) lo = Math.min(lo, m.goal.target);
    if (hi === lo) { hi += 1; lo -= count ? 0 : 1; } const pad = count ? 0 : (hi - lo) * 0.12; hi += pad; if (!count) lo -= pad;
    const Y = (v) => T + ph - ((v - lo) / (hi - lo)) * ph, X = (i) => L + (count ? (i + 0.5) * (pw / n) : n > 1 ? (i / (n - 1)) * pw : pw / 2);
    let g = ""; for (let k = 0; k < 3; k++) { const v = lo + ((hi - lo) * k) / 2; g += `<line class="gl" x1="${L}" x2="${w - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 5}" y="${Y(v) + 3}" text-anchor="end">${esc(C.fmt(v, "", Math.abs(hi - lo) < 5 ? 1 : 0).num)}</text>`; }
    const every = Math.ceil(n / Math.max(2, Math.floor(pw / 52))); let ax = ""; pts.forEach((p, i) => { if (i % every === 0 || i === n - 1) ax += `<text x="${X(i)}" y="${h - 5}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${esc(when(p.t))}</text>`; });
    let body = "";
    if (m.goal && finite(m.goal.target)) body += `<line class="tg" x1="${L}" x2="${w - R}" y1="${Y(m.goal.target)}" y2="${Y(m.goal.target)}"/>`;
    if (count) { const bw = Math.max(3, (pw / n) * 0.66); body += pts.map((p, i) => (p.v == null ? `<rect class="nr" x="${X(i) - bw / 2}" y="${T + ph - 2}" width="${bw}" height="2"/>` : `<rect class="bar${i === sel ? " sel" : ""}" data-i="${i}" x="${X(i) - bw / 2}" y="${Y(p.v)}" width="${bw}" height="${Math.max(1.5, T + ph - Y(p.v))}" rx="2" style="animation-delay:${Math.min(i, 30) * 12}ms"/>`)).join(""); }
    else {
      // missing readings: a faint tick on the baseline, and the line breaks — it never bridges or runs on past the last reading
      body += pts.map((p, i) => (p.v == null ? `<line class="gp" x1="${X(i)}" x2="${X(i)}" y1="${T}" y2="${T + ph}"/>` : "")).join("");
      for (const s of segments(pts)) body += s.length === 1 ? `<circle class="mk" cx="${X(s[0].i)}" cy="${Y(s[0].v)}" r="3.5"/>` : `<path class="ln" pathLength="1" d="M${s.map((p) => `${X(p.i).toFixed(1)},${Y(p.v).toFixed(1)}`).join("L")}"/>`;
      body += `<circle class="mk" id="v-mk" r="4.5" cx="-9" cy="-9"/>`;
    }
    return { svg: `<svg class="v-chart" viewBox="0 0 ${w} ${h}" height="${h}" role="img" aria-label="${esc(m.label)} chart">${g}${ax}${body}<rect x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent"/></svg>`, pos: pts.map((p, i) => ({ x: X(i), y: p.v == null ? null : Y(p.v) })) };
  }

  function detailHtml(m) { return `<div class="v-pin" data-for="${esc(m.id)}"></div>`; }
  function fillDetail(m, host, ly) {
    let range = C.ranges(m.series.length).includes(30) ? 30 : "all", rowsAll = false, sel = null;
    const chips = C.ranges(m.series.length);
    const paint = () => {
      const pts = C.slice(m.series, range), s = C.stats(pts), dl = C.delta(m, range === "all" ? null : pts);
      if (sel == null || sel >= pts.length) sel = pts.map((p, i) => (p.v != null ? i : -1)).filter((i) => i >= 0).at(-1) ?? null;
      const w = Math.max(240, Math.round(host.clientWidth - 28)), ch = chartSvg(m, pts, w, ly.chartH, sel), recs = pts.slice().reverse(), shown = rowsAll ? recs : recs.slice(0, 7);
      host.innerHTML = `<div class="v-pt"><div class="v-read" aria-live="polite"></div>${chips.length ? `<div class="v-chips">${chips.map((r) => `<button class="${r === range ? "on" : ""}" data-r="${r}">${r === "all" ? "All" : r + "d"}</button>`).join("")}</div>` : ""}</div>
        ${ch.svg}
        ${s ? `<div class="v-facts"><span>Low <b>${esc(C.fmtStr(s.min, m.unit))}</b></span><span>Avg <b>${esc(C.fmtStr(s.avg, m.unit, m.decimals))}</b></span><span>High <b>${esc(C.fmtStr(s.max, m.unit))}</b></span>${dl ? `<span>${esc(dl.label ? dl.label[0].toUpperCase() + dl.label.slice(1) : "Change")} <b>${arrow(dl.diff)} ${esc(C.fmtStr(Math.abs(dl.diff), m.unit))}</b></span>` : ""}</div>` : ""}
        ${m.series.length ? `<table class="v-rec"><tbody>${shown.map((p) => `<tr><th>${esc(when(p.t))}</th><td class="${p.v == null ? "no" : ""}">${p.v == null ? "No reading" : esc(C.fmtStr(p.v, m.unit, m.decimals))}</td></tr>`).join("")}</tbody></table>${recs.length > 7 ? `<button class="v-more">${rowsAll ? "Show fewer" : `Show all ${recs.length}`}</button>` : ""}` : ""}
        ${[m.kind && `Measured as: ${m.kind}`, m.note, m.source && `Source: ${m.source}`, m.asOf && `As of ${when(m.asOf)}`].filter(Boolean).map((t) => `<p class="v-note">${esc(t)}</p>`).join("")}`;
      const read = host.querySelector(".v-read"), svg = host.querySelector(".v-chart");
      const show = (i) => { sel = i; const p = pts[i]; if (!p) return; read.innerHTML = p.v == null ? `<span>${esc(when(p.t))} · No reading</span>` : `<span>${esc(when(p.t))} · </span><b>${esc(C.fmtStr(p.v, m.unit, m.decimals))}</b>`;
        const mk = host.querySelector("#v-mk"), q = ch.pos[i]; if (mk) { if (p.v != null && q) { mk.setAttribute("cx", q.x); mk.setAttribute("cy", q.y); } else mk.setAttribute("cx", -9); }
        host.querySelectorAll(".bar").forEach((b) => b.classList.toggle("sel", +b.dataset.i === i)); };
      if (sel != null) show(sel); else read.innerHTML = `<span>No readings in this range</span>`;
      const at = (e) => { const r = svg.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * w; let best = 0, bd = Infinity; ch.pos.forEach((q, i) => { const d = Math.abs(q.x - x); if (d < bd) { bd = d; best = i; } }); return best; };
      let down = false; svg.addEventListener("pointerdown", (e) => { down = true; show(at(e)); }); svg.addEventListener("pointermove", (e) => { if (down || e.pointerType === "mouse") show(at(e)); }); addEventListener("pointerup", () => (down = false));
      host.querySelector(".v-chips")?.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; range = b.dataset.r === "all" ? "all" : +b.dataset.r; sel = null; paint(); });
      host.querySelector(".v-more")?.addEventListener("click", () => { rowsAll = !rowsAll; paint(); });
    };
    paint();
  }

  // ---- extra sections ----
  function sectionBody(s) {
    const t = s.type;
    if (t === "timeline") { const ev = s.items || []; return `<div class="v-tl">${ev.map((e, i) => `<div class="v-ev" data-tone="${esc(e.tone || "")}"><span class="rail"><i></i>${i < ev.length - 1 ? "<s></s>" : ""}</span><p>${esc(e.title)}</p><small>${esc(e.when ?? e.meta ?? "")}</small>${e.detail ? `<div class="dt">${esc(e.detail)}</div>` : ""}</div>`).join("")}</div>`; }
    if (t === "table") return `<div class="v-raw"><table><thead><tr>${(s.head || []).map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${(s.rows || []).map((r) => `<tr>${r.map((c) => `<td>${c == null || c === "" ? "—" : esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    if (t === "compare") return `<div class="v-cmp">${(s.options || []).map((o) => `<div class="v-opt${o.recommended ? " rec" : ""}"><h4>${esc(o.name)}${o.recommended ? "<em>Recommended</em>" : ""}</h4>${o.summary ? `<p>${esc(o.summary)}</p>` : ""}${o.metrics?.length ? `<dl>${o.metrics.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : ""}${o.pros?.length || o.cons?.length ? `<ul>${(o.pros || []).map((x) => `<li>${esc(x)}</li>`).join("")}${(o.cons || []).map((x) => `<li class="con">${esc(x)}</li>`).join("")}</ul>` : ""}</div>`).join("")}</div>`;
    if (t === "progress") return (s.items || []).map((p) => { const f = Math.max(0, Math.min(1, p.target ? p.value / p.target : p.value)); return `<div class="v-hb"><span>${esc(p.label)}</span><span>${p.target ? esc(C.fmtStr(p.value, p.unit)) + " of " + esc(C.fmtStr(p.target, p.unit)) : Math.round(f * 100) + "%"}</span><div class="v-bar" data-tone="${esc(p.tone || "")}"><i style="width:${Math.round(f * 100)}%"></i></div></div>`; }).join("");
    if (t === "bars") { const it = (s.items || []).slice(); if (s.sort !== false) it.sort((a, b) => b.value - a.value); const top = Math.max(...it.map((x) => Math.abs(x.value)), 1); return it.map((p) => `<div class="v-hb"><span>${esc(p.label)}</span><span>${esc(C.fmtStr(p.value, p.unit || s.unit))}</span><div class="v-bar" data-tone="${esc(p.tone || "")}"><i style="width:${Math.max(2, (Math.abs(p.value) / top) * 100)}%"></i></div></div>`).join(""); }
    return "";
  }
  function rawHtml(n) {
    const dates = [...new Set(n.metrics.flatMap((m) => m.series.map((p) => String(p.t))))];
    const hasSeries = dates.length > 0, rows = hasSeries ? dates.map((d) => `<tr><th>${esc(when(d))}</th>${n.metrics.map((m) => { const p = m.series.find((q) => String(q.t) === d); return `<td>${!p ? "" : p.v == null ? "—" : esc(C.fmtStr(p.v, m.unit, m.decimals))}</td>`; }).join("")}</tr>`).join("") : "";
    const src = n.source ? [n.source.name && `Source: ${n.source.name}`, n.fresh && `Synced ${new Date(n.fresh.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} (${n.fresh.ago})`, n.source.period && `Period: ${n.source.period}`, n.source.note].filter(Boolean) : [];
    return `${src.map((t) => `<p class="v-note">${esc(t)}</p>`).join("")}${n.issues.map((i) => `<div class="v-issue">${esc(i.text)}</div>`).join("")}${hasSeries ? `<div class="v-raw"><table><thead><tr><th></th>${n.metrics.map((m) => `<th>${esc(m.label)}${m.unit && !/^[$€£]$/.test(m.unit) ? ` (${esc(m.unit)})` : ""}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>` : ""}<p class="v-note">— means no reading was recorded. Missing readings are never estimated or carried forward.</p>`;
  }

  // ---- render ----
  const prev = new Map();
  function render(spec, host) {
    const n = C.normalize(spec), ly = C.layout(innerWidth);
    host.dataset.tier = ly.tier; host.dataset.split = ly.split ? "1" : "0"; host.style.setProperty("--v-min", ly.minTile + "px"); host.style.setProperty("--v-fs", ly.fontPx + "px");
    const sup = n.metrics.filter((m) => m !== n.primary && m.role === "supporting"), detail = n.metrics.filter((m) => m.role === "detail");
    const meta = [n.source?.name, n.source?.period, n.fresh && `<span class="${n.fresh.stale ? "stale" : ""}">${n.fresh.stale ? "Stale · " : "Synced "}${esc(new Date(n.fresh.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }))} · ${esc(n.fresh.ago)}</span>`].filter(Boolean).map((x) => (x.startsWith("<") ? x : `<span>${esc(x)}</span>`));
    const rel = n.relations.map((r, i) => `<button data-open="${esc(r.to || r.from || "")}" data-i="${i}">${esc(r.text)}</button>`).join("");
    host.innerHTML = `${n.title || meta.length ? `<header class="v-head">${n.title ? `<h2>${esc(n.title)}${n.subtitle ? ` <span style="font-weight:400;color:var(--muted)">· ${esc(n.subtitle)}</span>` : ""}</h2>` : ""}${meta.length ? `<p class="v-meta">${meta.join("")}</p>` : ""}</header>` : ""}
      <section class="v-hero${n.primary ? " has-primary" : ""}">
        ${n.insight ? `<div><div class="v-insight"><i class="v-dot" data-tone="${esc(n.insight.tone)}"></i><p>${esc(n.insight.text)}</p></div>${rel ? `<div class="v-rel">${rel}</div>` : ""}</div>` : rel ? `<div class="v-rel">${rel}</div>` : ""}
        ${n.primary ? `<div class="v-pgroup">${tileHtml(n.primary, true, 0)}<div class="v-panel"><div>${detailHtml(n.primary)}</div></div></div>` : ""}
      </section>
      ${sup.length ? `<div class="v-grid">${sup.map((m, i) => tileHtml(m, false, i + 1)).join("")}</div>` : ""}
      ${n.sections.map((s, i) => `<details class="v-sec"${s.open ? " open" : ""}><summary>${esc(s.title || s.type)}${s.hint ? ` <em>${esc(s.hint)}</em>` : ""}</summary><div class="v-sb">${sectionBody(s)}</div></details>`).join("")}
      ${detail.length ? `<details class="v-sec"><summary>More measurements <em>${detail.length}</em></summary><div class="v-sb"><div class="v-grid">${detail.map((m, i) => tileHtml(m, false, i)).join("")}</div></div></details>` : ""}
      <details class="v-sec"><summary>Data &amp; source${n.issues.length ? ` <em>${n.issues.length} note${n.issues.length > 1 ? "s" : ""}</em>` : ""}</summary><div class="v-sb">${rawHtml(n)}</div></details>`;
    // changed values flash once when the spec is updated
    host.querySelectorAll(".v-t").forEach((t) => { const id = t.dataset.id, v = t.querySelector(".v-val").dataset.v; if (prev.has(id) && prev.get(id) !== v) t.querySelector(".v-val").classList.add("v-upd"); prev.set(id, v); });
    wire(host, n, ly);
    return n;
  }

  function wire(host, n, ly) {
    const byId = new Map(n.metrics.map((m) => [m.id, m]));
    let openTile = null, openPanel = null;
    const closeCur = () => { if (openPanel) { const p = openPanel, t = openTile; p.classList.remove("open"); t.classList.remove("open"); t.setAttribute("aria-expanded", "false"); if (p.dataset.dyn) setTimeout(() => p.remove(), 450); } openPanel = openTile = null; };
    function toggle(tile) {
      if (!tile) return; const same = tile === openTile; closeCur(); if (same) return;
      const m = byId.get(tile.dataset.id); if (!m) return;
      let panel;
      if (tile.classList.contains("big")) panel = tile.parentNode.querySelector(".v-panel");
      else { // open under the last tile of this row so nothing above it moves
        const grid = tile.parentNode, row = grid.querySelectorAll(".v-t"); let last = tile; for (const t of row) if (t.offsetTop === tile.offsetTop) last = t;
        const anchor = last.nextElementSibling?.classList.contains("v-panel") ? last.nextElementSibling : last;
        panel = document.createElement("div"); panel.className = "v-panel"; panel.dataset.dyn = "1"; panel.innerHTML = `<div>${detailHtml(m)}</div>`; anchor.after(panel);
      }
      fillDetail(m, panel.querySelector(".v-pin"), ly); tile.classList.add("open"); tile.setAttribute("aria-expanded", "true"); requestAnimationFrame(() => requestAnimationFrame(() => panel.classList.add("open"))); openTile = tile; openPanel = panel;
    }
    host.addEventListener("click", (e) => { const t = e.target.closest(".v-t"); if (t) return toggle(t); const r = e.target.closest("[data-open]"); if (r) { const t = host.querySelector(`.v-t[data-id="${CSS.escape(r.dataset.open)}"]`); if (t) { toggle(t); t.scrollIntoView({ block: "nearest", behavior: "smooth" }); } return; } const ev = e.target.closest(".v-ev"); if (ev) ev.classList.toggle("open"); });
    host.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches(".v-t")) { e.preventDefault(); toggle(e.target); } });
  }

  /** kit.viz(spec) — render a structured visualization. Returns { update(spec), core } */
  kit.viz = (spec, opts = {}) => {
    const host = kit.html(`<div class="v k-viz"></div>`); let cur = spec, w = innerWidth;
    render(cur, host);
    if (spec?.know) kit.know(spec.know);
    let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (innerWidth !== w) { w = innerWidth; render(cur, host); } }, 150); });
    return { update(next) { cur = next; render(cur, host); }, core: C };
  };
  kit.vizCore = C;
}
