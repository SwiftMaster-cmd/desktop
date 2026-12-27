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
export function bookStats({ trades, history, balanceUSD, now = Date.now() }) {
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
  return { tried: hr.length, filled: filled.length, blocked: blocked.length, why, bands, flags };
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
  for (const b of books()) {
    const st = kalshi(b.home, "status"), usd = st ? Number(st.account?.balanceUSD ?? 0) + Number(st.account?.portfolioValueUSD ?? 0) : null;
    const s = bookStats({ trades: readJsonl(join(b.home, ".local/state/kalshi-bot/trades.jsonl")), history: kalshi(b.home, "history"), balanceUSD: st?.account?.balanceUSD ?? null, now });
    const prev = lastBalance(b.id);
    if (usd != null && !args.has("--dry")) fs.appendFileSync(BAL, JSON.stringify({ at: now, book: b.id, usd }) + "\n", { mode: 0o600 });
    rows.push({ ...b, usd, prev, ...s }); all.push(...s.flags.map((f) => `${b.id}: ${f}`));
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
    L.push(`${b.flags.length ? "⚠️" : "✅"} **${b.id}**${b.id === MAIN ? " (main — profit)" : TESTERS.includes(b.id) ? " (test)" : ""}: last hour ${b.filled} bought, ${b.blocked} skipped${b.tried ? "" : " (no tries)"} ${trend}${bands ? `\n  7d held-to-result per contract: ${bands}` : ""}`);
  }
  if (r.flags.length) L.push("**Needs attention**", ...r.flags.map((f) => `• ${f}`)); else L.push("Nothing flagged.");
  if (change) L.push(`**Changed**: ${change}`);
  return L.join("\n").slice(0, 1900);
}

// Method picker (owner, Dec 26: "determine what's best based on what's working… switch between or adjust them… not one will just
// work forever"): every saved setup + adjusted crypto lanes are replayed on the last 72h of settled markets (trading-methods.mjs).
// The best qualifying method's lanes go into the book's hunt-plan.json (rules.json, caps, floors untouched). None qualifies → the
// book sits out (lanes off) until one does. Hysteresis: a working method is kept 12h unless it stops qualifying.
const PICKS = join(STATE, "picks.json");
// Roles (owner, Dec 26: "focus on Dan profiting — the others are test grounds"): Dan gets the best method that qualifies; each test
// book runs a different promising method (positive over 20+ replayed bets, not Dan's, not another tester's) so live results show
// what Dan should switch to next. Other books keep the plain best-qualifying pick.
export const MAIN = "dan", TESTERS = ["gabe", "gabriel"];
export function rankedFor(id, ranked, taken) {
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
  const keep = { floorUSD: plan.floorUSD, excludeTickers: plan.excludeTickers, on: plan.on };
  return { method: best.name, plan: { ...best.plan, ...Object.fromEntries(Object.entries(keep).filter(([, v]) => v !== undefined)) }, why: `${best.name}: +${(100 * best.s.roi).toFixed(1)}% per $ over ${best.s.n} replayed bets, up in both halves` };
}

async function manage(r) {
  const { rank, loadRecords } = await import("./trading-methods.mjs");
  spawnSync(process.execPath, [join(import.meta.dirname, "kalshi-backtest/backfill.mjs"), "1", "1"], { timeout: 900000, stdio: "ignore" }); // fresh settled paths
  const records = loadRecords({ since: now - 72 * HOUR });
  let picks = {}; try { picks = JSON.parse(fs.readFileSync(PICKS, "utf8")); } catch {}
  const out = [], taken = new Set();
  for (const b of bookOrder(r.rows)) {
    const file = join(b.home, ".local/share/kalshi-bot/hunt-plan.json"); let plan; try { plan = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
    if (plan.mode !== "rule" || plan.on === false) continue;
    const ranked = rankedFor(b.id, rank({ current: plan, records, now }), taken);
    b.top = ranked.slice(0, 3).map((m) => `${m.name} ${m.s.roi >= 0 ? "+" : ""}${(100 * m.s.roi).toFixed(0)}%/$ (${m.s.n})${m.ok ? " ✓" : ""}`);
    let last = picks[b.id]; if (TESTERS.includes(b.id) && taken.has(last?.method)) last = null; // tester must differ from Dan/others
    const pk = pickFor({ book: b.id, plan, ranked, last, now });
    const held = pk?.method ?? last?.method; if (held && held !== "sit out" && (b.id === MAIN || TESTERS.includes(b.id))) taken.add(held);
    if (!pk) continue;
    fs.writeFileSync(join(STATE, `${b.id}-plan-before-${now}.json`), JSON.stringify(plan, null, 1), { mode: 0o600 });
    fs.writeFileSync(file, JSON.stringify(pk.plan, null, 1), { mode: 0o600 });
    picks[b.id] = { method: pk.method, at: now, why: pk.why };
    fs.appendFileSync(CHANGES, JSON.stringify({ at: now, book: b.id, what: `${pk.method}: ${pk.why}` }) + "\n", { mode: 0o600 });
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
