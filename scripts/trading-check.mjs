#!/usr/bin/env node
// Hourly trading check (owner, Dec 26: "check it every hour and make changes or manage it so it's operating properly and not constantly losing").
// Code part: every Kalshi book (owner + members with a hunter on) → balance, last-hour hunts (bought / skipped and why), 7-day
// hold-to-result cents per entry band from real fills + settlements, trading timers that failed. Flags what is wrong.
// --manage: when something is flagged, a headless Claude (sonnet) gets the report and may edit hunt-plan.json lanes only
// (pause or narrow a losing / always-vetoed lane), at most one change per book per 24h. rules.json caps are never touched.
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
  for (const b of r.rows) {
    const trend = b.usd != null && b.prev != null ? (b.usd > b.prev * 1.01 ? "📈 up vs 24h ago" : b.usd < b.prev * 0.99 ? "📉 down vs 24h ago" : "➖ flat vs 24h") : "";
    const bands = Object.entries(b.bands).sort((a, c) => c[1].n - a[1].n).slice(0, 3).map(([k, v]) => `${k} ${v.avg > 0 ? "+" : ""}${v.avg}¢ (${v.n})`).join(", ");
    L.push(`${b.flags.length ? "⚠️" : "✅"} **${b.id}**: last hour ${b.filled} bought, ${b.blocked} skipped${b.tried ? "" : " (no tries)"} ${trend}${bands ? `\n  7d held-to-result per contract: ${bands}` : ""}`);
  }
  if (r.flags.length) L.push("**Needs attention**", ...r.flags.map((f) => `• ${f}`)); else L.push("Nothing flagged.");
  if (change) L.push(`**Changed**: ${change}`);
  return L.join("\n").slice(0, 1900);
}

function manage(r) {
  const recent = readJsonl(CHANGES).filter((c) => c.at > now - DAY);
  const blockedBooks = new Set(recent.map((c) => c.book));
  const editable = r.rows.filter((b) => b.flags.length && !blockedBooks.has(b.id)).map((b) => ({ id: b.id, plan: join(b.home, ".local/share/kalshi-bot/hunt-plan.json") })).filter((b) => fs.existsSync(b.plan));
  if (!editable.length) return null;
  const prompt = [
    "You manage Kalshi hunters for the laptop owner, who asked: check trading every hour, make changes so it operates properly and is not constantly losing.",
    "Report (numbers are real, from fills and settlements):", JSON.stringify(r.rows.map(({ home, ...b }) => b)), "Flags:", ...r.flags,
    "Changes made in the last 24h:", JSON.stringify(recent),
    `You may edit ONLY these hunt-plan.json files: ${editable.map((b) => `${b.id} → ${b.plan}`).join("; ")}. Read the file first.`,
    "Allowed changes: set a lane's \"on\": false (pause it) or narrow its minPrice/maxPrice/minCloseMin/maxCloseMin, when the report shows that lane's band losing over >=30 settled bets, or that lane being skipped by the second opinion nearly every try (a rule the reviewer always rejects only wastes reviews).",
    "Never touch rules.json, money caps, stop-loss, maxPerBetPct, floors, or blocked coins. Never widen a lane or raise size. At most ONE change per book. If nothing clearly qualifies, change nothing.",
    "Keep valid JSON. End with one line per book you changed: CHANGED <book>: <lane> <what> because <numbers>. Or a single line: NO CHANGE: <why>.",
  ].join("\n");
  const allow = editable.flatMap((b) => [`Edit(/${b.plan})`, `Read(/${b.plan})`]);
  const p = spawnSync(CLAUDE, ["-p", "--model", "sonnet", "--tools", "Read,Edit", "--allowedTools", ...allow, "--", prompt], { encoding: "utf8", timeout: 300000 });
  const lines = (p.stdout ?? "").trim().split("\n").filter((l) => /^(CHANGED|NO CHANGE)/.test(l.trim()));
  for (const l of lines.filter((x) => x.startsWith("CHANGED"))) { const book = /^CHANGED (\S+?):/.exec(l)?.[1]; fs.appendFileSync(CHANGES, JSON.stringify({ at: now, book, what: l.slice(0, 300) }) + "\n", { mode: 0o600 }); }
  for (const b of editable) { try { JSON.parse(fs.readFileSync(b.plan, "utf8")); } catch { lines.push(`⚠️ ${b.id} hunt-plan.json is not valid JSON after the edit — check it`); } }
  return lines.join(" · ").slice(0, 600) || null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = report();
  const change = args.has("--manage") && r.flags.length && !args.has("--dry") ? manage(r) : null;
  const t = text(r, change);
  process.stdout.write(t + "\n");
  if (args.has("--post") && !args.has("--dry")) execFileSync(DISCORD, ["send", TRADING_CH, t, "--confirm"], { encoding: "utf8", timeout: 60000 });
}
