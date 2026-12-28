#!/usr/bin/env node
// Hourly trading check (owner, Dec 26: "check it every hour and make changes or manage it so it's operating properly and not constantly losing").
// Code part: every Kalshi book (owner + members with a hunter on) → balance, last-hour hunts (bought / skipped and why), 7-day
// hold-to-result cents per entry band from real fills + settlements, trading timers that failed. Flags what is wrong.
// --manage: method picker (below) — switches each book's hunt lanes to the saved/adjusted method that is earning on recent
// markets, or sits the book out. rules.json caps are never touched.
// --post: posts the report (+ any change) to #trading. Usage: node scripts/trading-check.mjs [--post] [--manage] [--dry]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const H = homedir(), args = new Set(process.argv.slice(2));
const KALSHI = join(H, ".local/bin/kalshi"), CLAUDE = join(H, ".local/bin/claude"), DISCORD = join(H, ".local/bin/discord");
const MEMBERS = join(H, ".local/state/desktop-members"), DATA = join(H, "Documents/Codex/2026-11-24/fir/work/desktop-local");
const STATE = join(H, ".local/state/trading-check"), CHANGES = join(STATE, "changes.jsonl"), BAL = join(STATE, "balances.jsonl");
const TRADING_CH = "1200845134686851184";
const now = Date.now(), HOUR = 3600e3, DAY = 24 * HOUR;

const readJsonl = (f) => { try { return fs.readFileSync(f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const kalshi = (home, cmd) => { try { return JSON.parse(execFileSync(KALSHI, [cmd], { encoding: "utf8", timeout: 60000, env: { ...process.env, HOME: home } })); } catch { return null; } };
export const band = (p) => p < 0.35 ? "<35¢" : p < 0.65 ? "35–65¢" : p < 0.77 ? "65–77¢" : p <= 0.88 ? "77–88¢" : ">88¢";
export const skipKind = (s) => /second opinion/.test(s) ? "second opinion said no" : /insufficient|cash|floor|room/i.test(s) ? "no cash/room" : /history/i.test(s) ? "history gate" : "other guard";

/** One book's numbers from its trades log + Kalshi fills/settlements. */
/** Calibration (owner, Dec 27 research "build all 5"): 7-day Brier score of each filled buy's stated chance (prob, else price) vs the
 * result (0 = perfect, 0.25 = coin flip; it must beat the market's own price) and closing-line value: the side's last mid before
 * close minus the entry, in ¢ (positive = we bought before the price moved our way). closing: ticker → last YES mid (0–1). */
export function calibration(trades, result, closing = new Map(), now = Date.now()) {
  let n = 0, brier = 0, mkt = 0, cn = 0, clv = 0;
  for (const x of trades) {
    if (x.type !== "order" || x.action !== "buy" || !(Number(x.fillCount) > 0) || Date.parse(x.at) < now - 7 * DAY) continue;
    const r = result.get(x.ticker); if (!r) continue;
    const win = r === x.outcome ? 1 : 0, px = Number(x.price), p = Number(x.prob) > 0 && Number(x.prob) < 1 ? Number(x.prob) : px;
    n++; brier += (p - win) ** 2; mkt += (px - win) ** 2;
    const c = closing.get(x.ticker); if (c != null) { cn++; clv += 100 * ((x.outcome === "yes" ? c : 1 - c) - px); }
  }
  return n ? { n, brier: Math.round(1000 * brier / n) / 1000, market: Math.round(1000 * mkt / n) / 1000, clvN: cn, clv: cn ? Math.round(10 * clv / cn) / 10 : null } : null;
}

export function bookStats({ trades, history, balanceUSD, now = Date.now(), closing }) {
  const hr = trades.filter((x) => x.type === "order" && x.action === "buy" && Date.parse(x.at) > now - HOUR);
  const filled = hr.filter((x) => Number(x.fillCount) > 0), blocked = hr.filter((x) => x.blocked?.length);
  const why = {}; for (const x of blocked) { const k = skipKind(x.blocked[0]); why[k] = (why[k] ?? 0) + 1; }
  const result = new Map((history?.settlements?.rows ?? []).map((s) => [s.ticker, s.market_result]));
  const bands = {};
  for (const x of trades) {
    if (x.type !== "order" || x.action !== "buy" || !(Number(x.fillCount) > 0) || Date.parse(x.at) < now - 7 * DAY) continue;
    const r = result.get(x.ticker); if (!r) continue;
    const k = `${band(Number(x.price))} ${x.by === "swing" ? "swing" : "hunt"}`, win = r === x.outcome;
    const b = (bands[k] ??= { n: 0, won: 0, cents: 0 }); b.n++; b.won += win; b.cents += (win ? 100 : 0) - 100 * Number(x.price);
  }
  for (const b of Object.values(bands)) b.avg = Math.round(10 * b.cents / b.n) / 10;
  const flags = [];
  if (hr.length >= 10 && blocked.length / hr.length > 0.8) flags.push(`${blocked.length} of ${hr.length} buys skipped this hour (${Object.entries(why).map(([k, v]) => `${v} ${k}`).join(", ")})`);
  for (const [k, b] of Object.entries(bands)) if (b.n >= 30 && b.avg <= -3) flags.push(`${k} bets lose ${-b.avg}¢ each held to result over 7d (${b.won}/${b.n} won)`);
  if (balanceUSD != null && balanceUSD < 1 && hr.length) flags.push(`cash $${balanceUSD.toFixed(2)}: hunter is running with nothing to bet`);
  const cal = calibration(trades, result, closing, now);
  if (cal && cal.n >= 30 && cal.brier > cal.market + 0.01) flags.push(`stated chances are worse than the market's own prices (Brier ${cal.brier} vs ${cal.market}, ${cal.n} bets)`);
  return { tried: hr.length, filled: filled.length, blocked: blocked.length, why, bands, cal, flags };
}

function timers() {
  const out = [];
  for (const u of ["alpaca-payday", "alpaca-paper-books-auto", "alpaca-paper-books-agent", "alpaca-report"]) {
    const r = spawnSync("systemctl", ["--user", "show", `${u}.service`, "-p", "Result", "-p", "ExecMainStatus"], { encoding: "utf8" }).stdout ?? "";
    if (/Result=(?!success)/.test(r)) {
      const why = (spawnSync("journalctl", ["--user", "-u", `${u}.service`, "-n", "40", "--no-pager", "-o", "cat"], { encoding: "utf8" }).stdout ?? "").match(/"reasons":\s*\[\s*"([^"]+)/)?.[1];
      out.push(`${u} failed${why ? `: ${why.slice(0, 120)}` : ""}`);
    }
  }
  return out;
}

function books() {
  let on = {}; try { on = JSON.parse(fs.readFileSync(join(DATA, "members/hunters.json"), "utf8")).on ?? {}; } catch {}
  return [{ id: "owner", home: H }, ...Object.keys(on).filter((k) => on[k] && fs.existsSync(join(MEMBERS, k))).map((id) => ({ id, home: join(MEMBERS, id) }))];
}

function lastBalance(id) { return readJsonl(BAL).filter((x) => x.book === id && x.at < now - 23 * HOUR).at(-1)?.usd; }

export function report() {
  const rows = [], all = [];
  fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
  let closing = new Map();
  try { for (const l of fs.readFileSync(join(H, ".local/state/kalshi-bot/history/records.jsonl"), "utf8").split("\n")) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; } if (r.exp < now - 8 * DAY || !Array.isArray(r.p) || !r.p.length) continue; const last = r.p.reduce((a, b) => (b[0] < a[0] ? b : a)); if (last[0] <= 3) closing.set(r.tk, (last[1] + last[2]) / 200); } } catch {}
  for (const b of books()) {
    const st = kalshi(b.home, "status"), usd = st ? Number(st.account?.balanceUSD ?? 0) + Number(st.account?.portfolioValueUSD ?? 0) : null;
    const _trades = readJsonl(join(b.home, ".local/state/kalshi-bot/trades.jsonl")), _history = kalshi(b.home, "history");
    const s = bookStats({ trades: _trades, history: _history, balanceUSD: st?.account?.balanceUSD ?? null, now, closing });
    const prev = lastBalance(b.id);
    if (usd != null && !args.has("--dry")) fs.appendFileSync(BAL, JSON.stringify({ at: now, book: b.id, usd }) + "\n", { mode: 0o600 });
    rows.push({ ...b, usd, prev, ...s, _trades, _history }); all.push(...s.flags.map((f) => `${b.id}: ${f}`));
  }
  const t = timers(); all.push(...t);
  return { rows, flags: all, timers: t };
}

// Public channel: no balances or bet amounts (owner, Dec 26) — only counts, cents per contract and up/down arrows.
export function text(r, change) {
  const L = [`**Trading check** · ${new Date(now).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`];
  for (const b of bookOrder(r.rows)) {
    const trend = b.usd != null && b.prev != null ? (b.usd > b.prev * 1.01 ? "📈 up vs 24h ago" : b.usd < b.prev * 0.99 ? "📉 down vs 24h ago" : "➖ flat vs 24h") : "";
    const bands = Object.entries(b.bands).sort((a, c) => c[1].n - a[1].n).slice(0, 3).map(([k, v]) => `${k} ${v.avg > 0 ? "+" : ""}${v.avg}¢ (${v.n})`).join(", ");
    if (b.top) L.push(`  methods now: ${b.top.join(" · ")}`);
    L.push(`${b.flags.length ? "⚠️" : "✅"} **${b.id}**${b.id === MAIN ? " (main — profit)" : TESTERS.includes(b.id) ? " (test)" : ""}: last hour ${b.filled} bought, ${b.blocked} skipped${b.tried ? "" : " (no tries)"} ${trend}${bands ? `\n  7d held-to-result per contract: ${bands}` : ""}${b.cal ? `\n  7d calibration: Brier ${b.cal.brier} (market ${b.cal.market}, ${b.cal.n} bets)${b.cal.clv != null ? ` · closing-line ${b.cal.clv > 0 ? "+" : ""}${b.cal.clv}¢ (${b.cal.clvN})` : ""}` : ""}`);
  }
  if (r.lab) L.push(`**Market**: ${r.lab.regime.label}${r.lab.regime.move != null ? ` (odds move ${r.lab.regime.move}¢/min, last 6h, ${r.lab.regime.n} mkts)` : ""}`, ...(r.lab.lines.length ? ["**Lab** (live, per market type)", ...r.lab.lines.map((x) => "  " + x)] : []));
  if (change) L.push(`**Changed**: ${change}`); // before flags so the 1900-char cap never cuts it
  if (r.flags.length) L.push("**Needs attention**", ...r.flags.map((f) => `• ${f}`)); else L.push("Nothing flagged.");
  return L.join("\n").slice(0, 1900);
}

// Method picker (owner, Dec 26: "determine what's best based on what's working… switch between or adjust them… not one will just
// work forever"): every saved setup + adjusted crypto lanes are replayed on the last 72h of settled markets (trading-methods.mjs).
// The best qualifying method's lanes go into the book's hunt-plan.json (rules.json, caps, floors untouched). None qualifies → the
// book sits out (lanes off) until one does. Hysteresis: a working method is kept 12h unless it stops qualifying.
const PICKS = join(STATE, "picks.json");
// Roles (owner, Dec 26: "Methods that work go to [Dan], tests go to others… see what works and what doesn't during what type of
// market"): trading-lab.mjs labels the market type and scores every method live per type. Dan only moves to a method proven live in
// the current type (keeps his own while it isn't failed there); Gabe and Gabriel explore the least-tested promising methods, or run
// an experiment Claude pinned in experiments.json. Other books keep the plain best-qualifying pick.
export const MAIN = "dan", TESTERS = ["gabe", "gabriel"];
export function rankedFor(id, ranked, taken) { // replay-only roles (used before live data exists)
  if (!TESTERS.includes(id)) return ranked;
  return ranked.filter((m) => m.name !== "current" && !taken.has(m.name)).map((m) => ({ ...m, ok: m.s.n >= 20 && m.s.roi > 0 }))
    .sort((a, b) => (b.ok - a.ok) || (b.score - a.score));
}
export const bookOrder = (rows) => [...rows].sort((a, b) => (a.id === MAIN ? -1 : b.id === MAIN ? 1 : 0) || (TESTERS.includes(a.id) ? 1 : 0) - (TESTERS.includes(b.id) ? 1 : 0));
export function pickFor({ book, plan, ranked, last, now = Date.now() }) {
  const best = ranked.find((m) => m.ok) ?? null, cur = last?.method ?? null;
  const curRow = ranked.find((m) => m.name === cur);
  if (best && (cur === best.name || best.name === "current")) return null;
  if (best && cur && cur !== "sit out" && curRow?.ok && now - (last?.at ?? 0) < 12 * HOUR) return null; // keep a working method a while
  if (!best) {
    const lanes = Array.isArray(plan.lanes) ? plan.lanes : [];
    if (cur === "sit out" && lanes.every((l) => l.on === false)) return null;
    return { method: "sit out", plan: { ...plan, lanes: lanes.map((l) => ({ ...l, on: false })) }, why: `no method earned on both halves of the last 72h (best: ${ranked[0]?.name} ${(100 * (ranked[0]?.s.roi ?? 0)).toFixed(0)}%/$ over ${ranked[0]?.s.n ?? 0})` };
  }
  const keep = { floorUSD: plan.floorUSD, excludeTickers: plan.excludeTickers, on: plan.on, ddStopPct: plan.ddStopPct, ddHalvePct: plan.ddHalvePct, ddWindowH: plan.ddWindowH };
  return { method: best.name, plan: { ...best.plan, ...Object.fromEntries(Object.entries(keep).filter(([, v]) => v !== undefined)) }, why: `${best.name}: +${(100 * best.s.roi).toFixed(1)}% per $ over ${best.s.n} replayed bets, up in both halves` };
}

async function manage(r) {
  const { rank, loadRecords } = await import("./trading-methods.mjs");
  const lab = await import("./trading-lab.mjs");
  spawnSync(process.execPath, [join(import.meta.dirname, "kalshi-backtest/backfill.mjs"), "1", "1"], { timeout: 900000, stdio: "ignore" }); // fresh settled paths
  try { const { refreshSpot } = await import("./kalshi-backtest/spot-cache.mjs"); await refreshSpot({ hours: 6 }); } catch {} // minute spot for fair-value replays
  const long = loadRecords({ since: now - 14 * DAY }), changes = readJsonl(CHANGES);
  let picks = {}; try { picks = JSON.parse(fs.readFileSync(PICKS, "utf8")); } catch {}
  const regime = lab.marketType(long, now, picks._type?.label);
  // replay on the last 14 days of markets of the current type (types persist for hours to a day), halves split at 7 days
  const typed = regime.label === "unknown" ? loadRecords({ since: now - 72 * HOUR }) : lab.recordsOfType(long, regime.label);
  const records = typed, windowH = regime.label === "unknown" ? 72 : 14 * 24;
  const cells = lab.ledger({ books: r.rows.map((b) => ({ id: b.id, trades: b._trades, settlements: b._history?.settlements?.rows ?? [] })), changes, records: long, typeFn: lab.marketType });
  r.lab = { regime, lines: lab.labLines(cells, regime.label) };
  // market-state method (owner, Dec 27 "based on where the market is… test, plan, execute, all automatic"): walk-forward on the last
  // 7 days of 15-min crypto (each day judged only by a table built from earlier days). It must earn on 5+ of 7 days and ≥ +1¢/bet
  // before any book may trade it; until then it is reported only.
  try {
    const S = await import("./kalshi-backtest/state.mjs"), { loadSpot, COINS } = await import("./kalshi-backtest/spot-cache.mjs");
    const recs = long.filter((x) => /15M-/.test(x.tk)), spot = Object.fromEntries(COINS.map((c) => [c, loadSpot(c)])), rc = new Map();
    const regimeOf = (t) => { const h = Math.floor(t / HOUR); if (!rc.has(h)) rc.set(h, lab.regimeAt(recs, h * HOUR).label); return rc.get(h); };
    const w = S.walkForward(recs, { spot, regimeOf, days: 7, trainDays: 7, now, minCents: 2 });
    const ready = w.upDays >= 5 && w.avg >= 1;
    r.lab.lines.push(`market-state method (walk-forward 7d): ${w.n} bets, ${w.avg >= 0 ? "+" : ""}${w.avg.toFixed(1)}¢/bet, up ${w.upDays}/7 days${ready ? " ✓ READY for a test book" : " — not trading"}`);
    if (ready) r.flags = [...(r.flags ?? []), "market-state method passed walk-forward: ready to wire live on a test book"];
    // speed regimes (owner, Dec 27 design: approach + size follow calm/chaos, all minutes open, never a -EV option): walk-forward per lookback
    const SP = await import("./kalshi-backtest/speed.mjs");
    for (const N of [15, 60]) { const v = SP.walkForward(recs, { N, now }); const go = v.tradedDays >= 4 && v.upDays >= Math.ceil(v.tradedDays * 0.7) && v.avg >= 1;
      r.lab.lines.push(`speed method (${N}-min lookback, walk-forward 7d): ${v.n} bets, ${v.avg >= 0 ? "+" : ""}${v.avg.toFixed(1)}¢/bet, up ${v.upDays}/${v.tradedDays} traded days${go ? " ✓ READY for a test book" : " — no profitable speed × approach cell, sitting out"}`);
      if (go) r.flags = [...(r.flags ?? []), `speed method (${N}-min) passed walk-forward: ready to wire live on a test book`]; }
  } catch (e) { r.lab.lines.push(`market-state method: check failed (${String(e.message).slice(0, 80)})`); }
  picks._type = { label: regime.label, move: regime.move, at: now };
  const out = [], taken = new Set();
  for (const b of bookOrder(r.rows)) {
    const file = join(b.home, ".local/share/kalshi-bot/hunt-plan.json"); let plan; try { plan = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
    if (plan.mode !== "rule" || plan.on === false) continue;
    const all = rank({ current: plan, records, now, windowH }), tester = TESTERS.includes(b.id);
    let last = picks[b.id]; if (tester && taken.has(last?.method)) last = null; // tester must differ from Dan/others
    let pk, ranked = all;
    const exp = tester ? lab.experimentFor(lab.EXPERIMENTS(STATE), b.id, now) : null;
    if (exp) {
      const method = `exp ${exp.name}`;
      pk = last?.method === method ? null : { method, plan: { ...exp.plan, floorUSD: plan.floorUSD ?? exp.plan.floorUSD }, why: `${method}: Claude's experiment until ${exp.until}` };
    } else {
      ranked = b.id === MAIN ? lab.danRanked({ ranked: all, cells, regime: regime.label, current: last?.method }) : tester ? lab.testerRanked({ ranked: all, cells, regime: regime.label, taken }) : all;
      pk = pickFor({ book: b.id, plan, ranked, last, now });
      if (pk && b.id === MAIN) { const c = cells[`${pk.method}|${regime.label}`]; pk.why = pk.method === "sit out" ? `sit out: ${last?.method ?? "current method"} loses in ${regime.label} markets (replay or live) and nothing is proven there yet` : `${pk.method}: proven on test books in ${regime.label} markets, ${c.avg > 0 ? "+" : ""}${c.avg}¢ over ${c.n} live buys`; }
      if (pk && tester && pk.method !== "sit out") pk.why = `${pk.method}: testing in ${regime.label} markets (${cells[`${pk.method}|${regime.label}`]?.n ?? 0} live buys so far; replay +${(100 * ranked.find((m) => m.name === pk.method).s.roi).toFixed(1)}%/$)`;
    }
    b.top = ranked.slice(0, 3).map((m) => `${m.name} ${m.s.roi >= 0 ? "+" : ""}${(100 * m.s.roi).toFixed(0)}%/$ (${m.s.n})${m.ok ? " ✓" : ""}`);
    const held = pk?.method ?? last?.method; if (held && held !== "sit out" && (b.id === MAIN || tester)) taken.add(held);
    if (!pk) continue;
    fs.writeFileSync(join(STATE, `${b.id}-plan-before-${now}.json`), JSON.stringify(plan, null, 1), { mode: 0o600 });
    fs.writeFileSync(file, JSON.stringify(pk.plan, null, 1), { mode: 0o600 });
    // hold-to-result methods (Dec 27): the book's live exits follow the method — testers on/off with it; Dan only ever turns it ON
    // (the owner chose hold for Dan on Dec 27 after the replay).
    const hold = (pk.plan.lanes ?? [pk.plan]).some((l) => l.on !== false && l.hold === true);
    try { const rf = join(b.home, ".local/share/kalshi-bot/rules.json"), R = JSON.parse(fs.readFileSync(rf, "utf8"));
      if ((hold || b.id !== MAIN) && (R.holdCrypto === true) !== hold) { R.holdCrypto = hold; fs.writeFileSync(rf, JSON.stringify(R, null, 2) + "\n", { mode: 0o600 }); fs.appendFileSync(join(b.home, ".local/state/kalshi-bot/trades.jsonl"), JSON.stringify({ at: new Date(now).toISOString(), type: "rules", by: "trading-check", key: "holdCrypto", from: !hold, to: hold }) + "\n"); } } catch {}
    picks[b.id] = { method: pk.method, at: now, why: pk.why };
    fs.appendFileSync(CHANGES, JSON.stringify({ at: now, book: b.id, method: pk.method, regime: regime.label, what: `${pk.method}: ${pk.why}` }) + "\n", { mode: 0o600 });
    out.push(`${b.id} → ${pk.why}`);
  }
  fs.writeFileSync(PICKS, JSON.stringify(picks, null, 1), { mode: 0o600 });
  return out.join(" · ").slice(0, 700) || null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = report();
  const change = args.has("--manage") && !args.has("--dry") ? await manage(r) : null;
  const t = text(r, change);
  process.stdout.write(t + "\n");
  if (args.has("--post") && !args.has("--dry")) execFileSync(DISCORD, ["send", TRADING_CH, t, "--confirm"], { encoding: "utf8", timeout: 60000 });
}
