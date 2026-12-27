#!/usr/bin/env node
// book-check: one read-only call for "what's Dan at?" (owner, Dec 26: "quick check wouldn't take you as long as it does").
// Replaces the hand-run H=~/.local/state/desktop-members/<book> … kalshi-read … python3 -c chains agents kept typing.
// Reads: the book's hunt plan, rules, trades log, swing + live-watch state, hunters.json, and (unless --no-account) one
// `kalshi-read account` (read-only CLI). Members are shown only when agreements.json says they share with the owner.
// It never orders, sells, cancels, edits rules/plans or posts anywhere.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HELP = `book-check — one Kalshi book at a glance, JSON (read-only)

Usage: node scripts/agent-tools/book-check.mjs <book|owner|all> [--hours=24] [--no-account] [--trades=5]
  <book>        member book id (dan, gabe, gabriel, deeds …), "owner", or "all"
  --hours=N     activity window (default 24, max 168)
  --no-account  skip the live Kalshi read (local files only, instant)
  --trades=N    newest fills/sells to list (default 5)
Output: { book, shared, hunter, account{cashUSD,positionsValueUSD,positions[]}, plan, rules, window{buys,sells,spentUSD,
  soldUSD,skipped{why:n},ruleChanges[]}, recent[], swing, liveWatch, dayStart, flags[] }
Cash is the main subaccount only (shard transfers can park some elsewhere).`;

const H = homedir();
const DATA = join(H, "Documents/Codex/2026-11-24/fir/work/desktop-local");
export const paths = (book, { home = H, members = join(H, ".local/state/desktop-members") } = {}) => {
  const root = book === "owner" ? home : join(members, book);
  return { root, plan: join(root, ".local/share/kalshi-bot/hunt-plan.json"), rules: join(root, ".local/share/kalshi-bot/rules.json"),
    trades: join(root, ".local/state/kalshi-bot/trades.jsonl"), day: join(root, ".local/state/kalshi-bot/day-start.json"),
    swing: join(root, ".local/state/kalshi-swing/kalshi-swing.json"), live: join(root, ".local/state/kalshi-live/kalshi-live.json") };
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const readJsonl = (f) => { try { return fs.readFileSync(f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const r2 = (n) => Math.round(n * 100) / 100;
export const skipKind = (s) => /second opinion/.test(s) ? "second opinion said no" : /insufficient|cash|floor|room/i.test(s) ? "no cash/room" : /history/i.test(s) ? "history gate" : "other guard";

/** Owner always; family (exempt) books and members who accepted the 2026-12-21+ agreement. Mirrors member-agreement.mjs. */
export function sharesWithOwner(book, agreements) {
  if (book === "owner") return true;
  if (!agreements) return false;
  return (agreements.exempt ?? []).includes(`book:${book}`) || String(agreements.people?.[`book:${book}`]?.version ?? "") >= "2026-12-21";
}

export const chicagoDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });

/** Pure summary of a book's local files. */
export function summarize({ book, plan, rules, trades, swing, live, day, hunters, account, hours = 24, recentN = 5, now = Date.now() }) {
  const since = now - hours * 3600e3, win = trades.filter((t) => Date.parse(t.at) >= since);
  const buys = win.filter((t) => t.type === "order" && t.action === "buy"), sells = win.filter((t) => t.type === "order" && t.action === "sell");
  const filled = (t) => Number(t.fillCount) > 0, px = (t) => Number(t.avgYesFillPrice ?? t.price ?? 0);
  const cost = (t) => Number(t.fillCount) * (t.outcome === "no" ? 1 - px(t) : px(t));
  const skipped = {}; for (const t of buys) if (t.blocked?.length) { const k = skipKind(String(t.blocked[0])); skipped[k] = (skipped[k] ?? 0) + 1; }
  const sellBy = {}; for (const t of sells.filter(filled)) sellBy[t.by ?? "?"] = (sellBy[t.by ?? "?"] ?? 0) + 1;
  const fb = buys.filter(filled), fs_ = sells.filter(filled);
  const window = { hours, buysTried: buys.length, buysFilled: fb.length, spentUSD: r2(fb.reduce((a, t) => a + cost(t), 0)),
    sellsFilled: fs_.length, sellsBy: sellBy, soldUSD: r2(fs_.reduce((a, t) => a + cost(t), 0)), skipped,
    byLane: Object.fromEntries(Object.entries(fb.reduce((m, t) => { const k = t.by === "swing" ? "swing" : t.sleeve ?? t.by ?? "?"; m[k] = (m[k] ?? 0) + 1; return m; }, {}))),
    ruleChanges: win.filter((t) => t.type === "rules").map((t) => ({ at: t.at, by: t.by, key: t.key, from: t.from, to: t.to })) };
  const recent = trades.filter((t) => t.type === "order" && filled(t)).slice(-recentN).reverse()
    .map((t) => ({ at: t.at, by: t.by, action: t.action, ticker: t.ticker, outcome: t.outcome, count: Number(t.fillCount), price: px(t) }));
  const flags = [];
  if (plan && !plan.on) flags.push("hunt plan is off");
  if (hunters && book !== "owner" && !hunters.on?.[book]) flags.push("hunter is off in hunters.json");
  if (buys.length >= 10 && buys.filter((t) => t.blocked?.length).length / buys.length > 0.8) flags.push(`most buys skipped: ${Object.entries(skipped).map(([k, v]) => `${v} ${k}`).join(", ")}`);
  if (plan?.on && (plan.lanes ?? []).length && !plan.lanes.some((l) => l.on !== false)) flags.push("plan is on but every lane is off (sitting out)");
  if (day?.tripped && day.day === chicagoDay(now)) flags.push(`day loss stop tripped today (start $${r2(Number(day.startUSD))})`);
  if (rules && rules.approved === false) flags.push("rules.approved=false blocks all orders");
  if (account?.cashUSD != null && account.cashUSD < 1 && buys.length) flags.push(`cash $${account.cashUSD}: hunter has nothing to bet`);
  if (account?.error) flags.push(`account read failed: ${account.error}`);
  return {
    book, shared: true,
    hunter: book === "owner" ? null : { on: !!hunters?.on?.[book], last: hunters?.last?.[book] ?? null },
    account: account ?? null,
    plan: plan ? { on: !!plan.on, mode: plan.mode, everyMin: plan.everyMin, maxPicks: plan.maxPicks, floorUSD: plan.floorUSD, excluded: (plan.excludeTickers ?? []).length,
      lanes: (plan.lanes ?? []).map((l) => ({ name: l.name, sleeve: l.sleeve, price: [l.minPrice, l.maxPrice], closeMin: [l.minCloseMin, l.maxCloseMin], on: l.on !== false })) } : null,
    rules: rules ? Object.fromEntries(["approved", "agentsAct", "wakeActs", "stopLossPct", "takeProfitPct", "exitMode", "maxOrderUSD", "maxDayUSD", "maxWeekUSD", "maxOpenMarkets", "maxTotalPct", "swing"]
      .filter((k) => k in rules).map((k) => [k, rules[k]])) : null,
    window, recent,
    swing: swing ? { open: Object.keys(swing.open ?? {}).length, trades: swing.stats?.trades ?? 0, pnlCents: swing.stats?.pnl ?? null, last: (swing.history ?? []).at(-1) ?? null } : null,
    liveWatch: live ? { active: !!live.active, at: live.at, lastEvent: (live.events ?? []).at(-1)?.text?.slice(0, 200) ?? null } : null,
    dayStart: day, flags,
  };
}

export function readAccount(root, run = (env) => execFileSync(join(H, ".local/bin/kalshi-read"), ["account"], { encoding: "utf8", timeout: 45000, env, stdio: ["ignore", "pipe", "ignore"] })) {
  try {
    const s = JSON.parse(run({ ...process.env, HOME: root }));
    const positions = (s.positions?.rows ?? []).filter((r) => Number(r.position_fp ?? r.position)).map((r) => ({ ticker: r.ticker, count: Number(r.position_fp ?? r.position), exposureUSD: Number(r.market_exposure_dollars ?? 0) }));
    return { connected: !!s.connected, cashUSD: s.account?.balanceUSD != null ? r2(Number(s.account.balanceUSD)) : null,
      positionsValueUSD: s.account?.portfolioValueUSD != null ? r2(Number(s.account.portfolioValueUSD)) : null, positions, checkedAt: s.checkedAt ?? null };
  } catch (e) { return { connected: false, error: "kalshi-read unavailable (no key or no network)" }; }
}

export function check(book, { hours = 24, account = true, recentN = 5, home = H, members, data = DATA, agreements, hunters, runAccount, now = Date.now() } = {}) {
  agreements ??= readJson(join(data, "agreements.json"));
  hunters ??= readJson(join(data, "members/hunters.json"));
  if (!sharesWithOwner(book, agreements)) return { book, shared: false, note: "member has not accepted the sharing agreement; nothing shown" };
  const p = paths(book, { home, ...(members ? { members } : {}) });
  if (!fs.existsSync(p.root)) return { book, error: "no such book" };
  return summarize({ book, plan: readJson(p.plan), rules: readJson(p.rules), trades: readJsonl(p.trades), swing: readJson(p.swing), live: readJson(p.live),
    day: readJson(p.day), hunters, account: account ? readAccount(p.root, runAccount) : undefined, hours, recentN, now });
}

export function listBooks({ members = join(H, ".local/state/desktop-members") } = {}) {
  try { return ["owner", ...fs.readdirSync(members).filter((b) => /^[a-z]{2,20}$/.test(b) && b !== "owner")]; } catch { return ["owner"]; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2), flag = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
  const book = argv.find((a) => !a.startsWith("--"));
  if (!book || argv.includes("--help") || argv.includes("-h")) { console.log(HELP); process.exit(book || argv.includes("--help") || argv.includes("-h") ? 0 : 1); }
  if (!/^[a-z]{2,20}$/.test(book)) { console.error("book must be a lowercase id, owner or all"); process.exit(1); }
  const opts = { hours: Math.min(168, Math.max(1, Number(flag("hours")) || 24)), account: !argv.includes("--no-account"), recentN: Math.min(50, Math.max(0, Number(flag("trades") ?? 5))) };
  const out = book === "all" ? listBooks().map((b) => check(b, opts)) : check(book, opts);
  console.log(JSON.stringify(out, null, 1));
}
