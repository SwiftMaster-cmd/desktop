// Weekly profit fee for members (owner's rule: 10% of what the account made that week, checked once a week).
// Profit = settled bet results + change in open bets' paper gain. Deposits and withdrawals never count:
// money moved in or out isn't profit, and money taken out still counts if it was made this week.
//   value = cash + Kalshi portfolio value; transfers = (Δcash + Δopen cost) − settled results
//   profit = Δvalue − transfers  (same as settled results + Δ(portfolio value − open cost))
// Each Saturday (Central) the finished week is closed and its fee becomes that member's bill in member-dues.
// Fees under the $0.50 card minimum carry into the next week. Exempt people (family) are skipped.
// Owner's rule (Dec 22): what they put in is theirs; everything above it is profit, and profit is billed once.
//   contrib = net money put in (owner sets the start, e.g. "gabe put in 50"; detected deposits/withdrawals adjust it)
//   total profit = value − contrib; fee = 10% of (total profit − the highest total profit already billed), never below 0.
// So a withdrawal of old, never-billed profit is billed; profit already billed isn't billed again; losses must be won back.
import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { weekId } from "./member-dues.mjs";

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const usd = (v) => `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`;

/** Result of one settled market: matched yes/no pairs pay $1, plus revenue, minus everything paid in. */
export function settledPnl(r) {
  const pairs = Math.min(n(r.yes_count_fp ?? r.yes_count), n(r.no_count_fp ?? r.no_count));
  const rev = r.revenue_dollars != null ? n(r.revenue_dollars) : n(r.revenue) / 100;
  return pairs + rev - n(r.yes_total_cost_dollars) - n(r.no_total_cost_dollars) - n(r.fee_cost);
}

export function weekFee({ start, end, pnl, pct = 10 }) {
  const value0 = start.cash + start.pv, value1 = end.cash + end.pv;
  const profit = pnl + (end.pv - end.exp) - (start.pv - start.exp);
  const transfers = (end.cash - start.cash) + (end.exp - start.exp) - pnl;
  return { value0, value1, profit, transfers, feeCents: profit > 0 ? Math.round(profit * pct) : 0 };
}

/** Fee on total profit above contributions, only for the part above the high-water mark already billed. */
export function hwmFee({ value, contrib, hwm = 0, pct = 10 }) {
  const total = value - contrib, newProfit = Math.max(0, total - hwm);
  return { total, newProfit, feeCents: Math.round(newProfit * pct) };
}

export function createFees({ file, dues, agreements, kalshiFor, pct = 10, minCents = 50, now = () => Date.now(), log = () => {} } = {}) {
  let db = { books: {} };
  const ready = readFile(file, "utf8").then((t) => { db = { books: {}, ...JSON.parse(t) }; }).catch(() => {})
    // One-off owner entries left while the server was down: {"gabe": 50} = what each person put in.
    .then(() => readFile(file + ".contrib", "utf8")).then(async (t) => {
      for (const [b, v] of Object.entries(JSON.parse(t))) if (db.books[b] && Number.isFinite(v)) db.books[b].contrib = v;
      await save(); await unlink(file + ".contrib");
    }).catch(() => {});
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(async () => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + ".tmp"; await writeFile(tmp, JSON.stringify(db, null, 1), { mode: 0o600 }); await rename(tmp, file);
  }));
  const books = () => Object.keys(agreements.list()).filter((k) => k.startsWith("book:") && !agreements.exempt?.(k)).map((k) => k.slice(5));

  async function read(book) {
    const { connection } = kalshiFor(book);
    const s = await connection.snapshot("live");
    if (!s?.connected) throw new Error("not connected");
    const exp = (s.positions?.rows ?? []).reduce((a, p) => a + Math.abs(n(p.market_exposure_dollars)), 0);
    return { snap: { at: now(), cash: n(s.account?.balanceUSD), pv: n(s.account?.portfolioValueUSD), exp }, settlements: s.settlements ?? { rows: [], complete: false } };
  }

  async function tickBook(book) {
    const { snap, settlements } = await read(book);
    const wk = weekId(now());
    let st = db.books[book];
    if (!st) { st = db.books[book] = { week: wk, start: snap, pnl: 0, wm: snap.at, seen: [], gap: false, carryCents: 0, history: [] }; }
    if (st.contrib == null) st.contrib = st.start.cash + st.start.pv; // until the owner says what they put in: no profit before tracking
    if (st.hwm == null) st.hwm = 0;
    // New settlements since the last check (one row per market).
    const seen = new Set(st.seen), rows = settlements.rows ?? [];
    const fresh = rows.filter((r) => { const t = Date.parse(r.settled_time); return t > st.wm && !seen.has(r.ticker); });
    const oldest = Math.min(...rows.map((r) => Date.parse(r.settled_time)).filter(Number.isFinite));
    if (!settlements.complete && rows.length && oldest > st.wm) st.gap = true; // missed some while offline: owner checks that week
    for (const r of fresh) { st.pnl += settledPnl(r); seen.add(r.ticker); }
    st.wm = Math.max(st.wm, ...fresh.map((r) => Date.parse(r.settled_time)));
    st.seen = [...seen].slice(-600);
    st.last = snap;
    if (wk !== st.week) await closeWeek(book, st, snap, wk);
    await save();
    return st;
  }

  async function closeWeek(book, st, snap, wk) {
    const f = weekFee({ start: st.start, end: snap, pnl: st.pnl, pct });
    const contrib = st.contrib + f.transfers, h = hwmFee({ value: f.value1, contrib, hwm: st.hwm, pct });
    const due = h.feeCents + (st.carryCents || 0);
    const row = { week: st.week, ...f, weekFeeCents: f.feeCents, feeCents: h.feeCents, contrib, total: h.total, hwmBefore: st.hwm, pnl: st.pnl, gap: st.gap, carryIn: st.carryCents || 0, billedCents: 0, note: "" };
    if (st.gap) row.note = "missed data while offline; not billed, check it";
    else if (due >= minCents) {
      const text = await dues.owe(book, due).catch((e) => e.message);
      if (/owes \$/.test(String(text))) { row.billedCents = due; st.carryCents = 0; } else { row.note = String(text).slice(0, 160); st.carryCents = due; }
    } else st.carryCents = due;
    if (!st.gap) { st.hwm = Math.max(st.hwm, h.total); st.contrib = contrib; }
    st.history = [...st.history, row].slice(-26);
    Object.assign(st, { week: wk, start: snap, pnl: 0, gap: false, seen: [] });
    log(`fees ${book} week ${row.week}: profit ${usd(row.profit)} fee ${usd(row.feeCents / 100)} billed ${usd(row.billedCents / 100)}`);
  }

  async function tick() {
    await ready; await agreements.ready;
    for (const b of books()) { try { await tickBook(b); } catch (e) { log(`fees ${b}: ${e.message}`); } }
  }

  function view() {
    return Object.fromEntries(books().map((b) => {
      const st = db.books[b]; if (!st) return [b, null];
      const end = st.last ?? st.start, f = weekFee({ start: st.start, end, pnl: st.pnl, pct }), contrib = (st.contrib ?? f.value0) + f.transfers, h = hwmFee({ value: f.value1, contrib, hwm: st.hwm ?? 0, pct });
      return [b, { week: st.week, since: new Date(st.start.at).toISOString(), ...f, weekFeeCents: f.feeCents, feeCents: h.feeCents, contrib, total: h.total, hwm: st.hwm ?? 0, pnl: st.pnl, carryCents: st.carryCents || 0, gap: st.gap, last: st.history.at(-1) ?? null }];
    }));
  }

  function summary() {
    const v = view(), lines = [];
    for (const [b, r] of Object.entries(v)) {
      if (!r) { lines.push(`${b}: not tracked yet`); continue; }
      const tr = Math.abs(r.transfers) >= 1 ? ` · ${r.transfers > 0 ? "deposits" : "withdrawals"} ${usd(Math.abs(r.transfers))} (not counted)` : "";
      const last = r.last ? ` · last week ${usd(r.last.profit)} → ${r.last.billedCents ? "billed " + usd(r.last.billedCents / 100) : r.last.note || "nothing due"}` : "";
      lines.push(`${b}: ${usd(r.value0)} → ${usd(r.value1)}, put in ${usd(r.contrib)}, profit above that ${usd(r.total)} (already billed up to ${usd(r.hwm)}), this week's bets ${usd(r.profit)}${tr} · fee so far ${usd(r.feeCents / 100)}${r.carryCents ? ` + ${usd(r.carryCents / 100)} carried` : ""}${r.gap ? " · data gap" : ""}${last}`);
    }
    return `Week of ${weekId(now())} (${pct}% of weekly profit, billed Saturday):\n` + (lines.join("\n") || "No members to track.");
  }

  async function command(text) {
    const t = String(text ?? "").trim().toLowerCase();
    if (/^\/?(fees|profit fees|what'?s owed|who owes what|weekly fees)\??$/.test(t)) { await ready; return summary(); }
    const put = /^\/?(\w+)\s+(?:put in|deposited|principal(?: is)?)\s+\$?(\d+(?:\.\d{1,2})?)$/.exec(t);
    if (put) { await ready; return setContrib(put[1], Number(put[2])); }
    return null;
  }

  /** Owner: what this person has put in so far (before this week's detected deposits/withdrawals). */
  async function setContrib(who, usdIn) {
    const b = books().find((x) => x === who.toLowerCase());
    if (!b) return `${who} isn't tracked for fees.`;
    const st = db.books[b]; if (!st) return `${b} isn't tracked yet; try again in a few minutes.`;
    st.contrib = usdIn; await save();
    const r = view()[b];
    return `${b}: put in ${usd(usdIn)}. Profit above that is ${usd(r.total)}; fee owed so far ${usd(r.feeCents / 100)} (billed Saturday).`;
  }

  let timer = null;
  return {
    ready, tick, tickBook, view, summary, command, setContrib,
    start(everyMs = 10 * 60_000) { if (timer) return; setTimeout(() => tick(), 30_000).unref?.(); timer = setInterval(tick, everyMs); timer.unref?.(); },
  };
}
