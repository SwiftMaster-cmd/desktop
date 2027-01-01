// Fresh data for every coach check-in (owner, Dec 26: "the reports ... all need my email, health, finances, etc included").
// The notifier gathers health, OnePay spending and email triage, and this turns them into a few plain lines placed in the
// check-in prompt, so the reply can use real numbers without tool calls. Stale or missing sources say so; nothing is guessed.
import { isSpend, whenOf } from "./nudges.mjs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
// The engine's cash-true day limit (owner Dec 31: "your assuming budget limit not spending limit"): what can really be spent
// today given cash, bills and pots. The static $18 is only a budget line; this is the number check-ins use when it is fresh.
const GLANCE = join(homedir(), "Documents/Codex/2026-11-24/fir/work/desktop-local/context/envelope-glance.json");
function dayLimit(at) { try { const g = JSON.parse(readFileSync(GLANCE, "utf8")), t = g.today; if (!t || t.plan == null || at - Date.parse(g.builtAt) > 3 * HOUR) return null;
  return { plan: t.plan, left: t.spendable, spent: t.spent, next: t.tight?.what ?? t.ahead?.what ?? null, nextAt: t.tight?.until ?? null, nextPerDay: t.ahead?.perDay ?? null }; } catch { return null; } }

export const CAPS = { week: 125, day: 18, gas: 200, food: 400, other: 100, betting: 0 };
const HOUR = 3600e3, DAY = 864e5;
const money = (n) => `$${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, "")}`;
const clock = (ms) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const ago = (ms, at) => { const h = (at - ms) / HOUR; return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)} days ago`; };

export function spendKind(t) {
  const s = `${t.category ?? ""} ${t.merchant_name ?? ""} ${t.description ?? ""}`;
  if (/draftkings|fanduel|betmgm|caesars sportsbook|prizepicks/i.test(s)) return "betting";
  if (/\bgas\b|fuel|casey'?s|shell|exxon|chevron|phillips 66|kwik|qt\b|quiktrip/i.test(s)) return "gas";
  if (/country guyz|vape|smoke/i.test(s)) return "vaping";
  if (/food|restaurant|dining|grocer|walmart|mcdonald|taco|burger|pizza|subway|sonic|wendy|kfc|starbucks|dollar general/i.test(s)) return "food";
  return "other";
}

// Numbers for the header island's money glance: same sums as the check-in lines, plus how old the data is (never hidden when stale).
export function moneyGlance(m, at) {
  if (!m) return null;
  const txs = (m.txs ?? []).filter(isSpend), when = (t) => { const w = whenOf(t); return Number.isFinite(w) ? w : Date.parse(t.date); };
  const d = new Date(at), dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const weekStart = dayStart - ((d.getDay() + 6) % 7) * DAY, monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const sum = (from, kind) => Math.round(txs.filter((t) => when(t) >= from && when(t) <= at && (!kind || spendKind(t) === kind)).reduce((a, t) => a + +t.amount, 0) * 100) / 100;
  // DraftKings is the bankroll (owner Dec 31: "23 spent of 18 is on different things"), so it never counts toward the day/week limit.
  const spendSum = (from) => Math.round((sum(from) - sum(from, "betting")) * 100) / 100;
  const days = []; for (let i = 0; i < 7; i++) { const s = weekStart + i * DAY; days.push(s > at ? null : Math.round(txs.filter((t) => when(t) >= s && when(t) < s + DAY).reduce((a, t) => a + +t.amount, 0) * 100) / 100); }
  const recent = txs.filter((t) => when(t) <= at).sort((a, b) => when(b) - when(a)).slice(0, 5).map((t) => ({ at: when(t), what: String(t.merchant_name || t.description || "?").slice(0, 40), amount: Math.round(+t.amount * 100) / 100, kind: spendKind(t) }));
  return { syncedAt: Number.isFinite(m.syncedAt) ? m.syncedAt : null, stale: !(Number.isFinite(m.syncedAt) && at - m.syncedAt < 12 * HOUR), caps: CAPS,
    today: spendSum(dayStart), week: spendSum(weekStart), bankrollToday: sum(dayStart, "betting"), days, month: { gas: sum(monthStart, "gas"), food: sum(monthStart, "food"), other: sum(monthStart, "other"), vaping: sum(monthStart, "vaping"), betting: sum(monthStart, "betting") }, recent };
}

function moneyLines(m, at) {
  if (!m) return ["Money: OnePay data unavailable."];
  const txs = (m.txs ?? []).filter(isSpend), when = (t) => { const w = whenOf(t); return Number.isFinite(w) ? w : Date.parse(t.date); };
  const d = new Date(at), dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const weekStart = dayStart - ((d.getDay() + 6) % 7) * DAY, monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const sum = (from, kind) => txs.filter((t) => when(t) >= from && when(t) <= at && (!kind || spendKind(t) === kind)).reduce((a, t) => a + +t.amount, 0);
  const fresh = Number.isFinite(m.syncedAt) && at - m.syncedAt < 12 * HOUR;
  const out = [`Money (OnePay, synced ${Number.isFinite(m.syncedAt) ? ago(m.syncedAt, at) : "never"}${fresh ? "" : ", STALE: may miss recent spending"}${m.notice ? `; ${m.notice}` : ""}):`];
  // DraftKings = bankroll, a separate pot (owner Dec 31), so the day/week limit counts spending only.
  const spend = (from) => sum(from) - sum(from, "betting");
  const dl = dayLimit(at);
  if (dl) out.push(`- Today's spending limit (engine, cash-true): ${money(dl.plan)}; spent ${money(spend(dayStart))}; left ${money(Math.max(0, dl.left ?? 0))}.${dl.next ? ` Next money: ${dl.next}${dl.nextAt ? ` ${new Date(dl.nextAt).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}` : ""}${dl.nextPerDay ? `, then ~${money(dl.nextPerDay)}/day` : ""}.` : ""} Use this limit, not the $${CAPS.day} budget line.`);
  else out.push(`- Today ${money(spend(dayStart))} spent (engine day limit unavailable; $${CAPS.day} is only the budget line, not cash).`);
  out.push(`- Week (Mon–Sun) ${money(spend(weekStart))} of the ${money(CAPS.week)} budget (spending only; DraftKings is the bankroll, reported separately).`);
  out.push(`- Month so far: gas ${money(sum(monthStart, "gas"))}/${money(CAPS.gas)}, food ${money(sum(monthStart, "food"))}/${money(CAPS.food)}, other ${money(sum(monthStart, "other"))}/${money(CAPS.other)}, vaping ${money(sum(monthStart, "vaping"))}.`);
  const bets = txs.filter((t) => when(t) >= monthStart && spendKind(t) === "betting");
  if (bets.length) out.push(`- Betting this month: ${bets.length} charge${bets.length === 1 ? "" : "s"}, ${money(bets.reduce((a, t) => a + +t.amount, 0))} (bankroll, separate from spending).`);
  const last = txs.filter((t) => when(t) >= at - DAY).sort((a, b) => when(b) - when(a)).slice(0, 3);
  if (last.length) out.push(`- Last 24h: ${last.map((t) => `${t.merchant_name || t.description || "?"} ${money(+t.amount)}`).join(", ")}.`);
  return out;
}

function healthLines(h, at) {
  if (!h || (!h.ring && !h.sleep)) return ["Health: no data today."];
  const r = h.ring ?? {}, s = h.sleep ?? {}, out = [];
  const synced = Number.isFinite(r.syncedAt) ? r.syncedAt * 1000 : null;
  out.push(`Health (${r.source === "ring" ? "Ultrahuman ring" : "Galaxy Watch"}, synced ${synced ? ago(synced, at) : "unknown"}${r.stale ? ", STALE" : ""}):`);
  const now = [r.steps != null && `${r.steps.toLocaleString("en-US")} steps`, r.hrLast != null && `heart ${r.hrLast} bpm (avg ${r.hrAvg ?? "?"})`, r.activeKcal != null && `${r.activeKcal} active kcal`, r.spo2 != null && `SpO2 ${r.spo2}%`].filter(Boolean);
  if (now.length) out.push(`- Today: ${now.join(", ")}.`);
  if (s.asleepMin != null && s.end) {
    const sameDay = !s.day || s.day === h.date;
    out.push(`- Sleep${sameDay ? " last night" : ` (from ${s.day}, not last night)`}: ${Math.floor(s.asleepMin / 60)}h ${s.asleepMin % 60}m, ${clock(s.start * 1000)}–${clock(s.end * 1000)}${s.stale ? " (stale)" : ""}; goal 7.5h.`);
  } else out.push("- Sleep: no night recorded yet.");
  return out;
}

const mask = (s) => String(s ?? "").replace(/\d{4,}/g, "••••").slice(0, 80);
function emailLines(e) {
  if (!e?.ok) return ["Email: inbox check unavailable."];
  const c = e.counts ?? {}, items = (e.items ?? []).filter((x) => x.actionable && !x.seen && !/verification code|one-time code|sign-in code/i.test(x.subject ?? ""));
  const out = [`Email (last 24h): ${e.scanned ?? 0} scanned; ${c.bill ?? 0} bill, ${c.bank ?? 0} bank, ${c.security ?? 0} security, ${c.receipt ?? 0} receipt.`];
  if (items.length) out.push(`- Unread to look at: ${items.slice(0, 4).map((x) => `${x.categoryLabel ?? x.category}: "${mask(x.subject)}"`).join("; ")}.`);
  return out;
}

export function briefText({ health, money: m, email, at = Date.now() }) {
  return [`Data as of ${clock(at)}:`, ...healthLines(health, at), ...moneyLines(m, at), ...emailLines(email)].join("\n");
}

export const briefPrompt = (slot, title, body, brief) =>
  `Automatic coach check-in (${slot}). Reply to the user now in your usual short kit format, warm and brief, no tool calls. Check-in: ${title}. ${body}\n` +
  `Weave in what matters right now from the fresh data below: caps close or over, a bill or security email, low sleep or very low steps. Say plainly when a source is stale or missing; never invent numbers.\n\n${brief}`;
