// Pattern nudges from real data only: OnePay transactions (when the sync is fresh) and Ultrahuman sleep.
// A nudge needs evidence: a spending time slot counts only after spend in it on MIN_DAYS different days;
// the sleep nudge uses the owner's stated goal and their own measured nights and wake times.
import { WINDOW_MS } from "./shift-alerts.mjs";
export const MIN_DAYS = 3, LEAD_MIN = 30, FRESH_MS = 12 * 3600e3;
const MIN = 60e3, DAY = 864e5;
const NOT_SPEND = /transfer|deposit|payment|refund|instapay|payroll|interest/i;

function parts(ms, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", minute: "numeric", weekday: "short", hourCycle: "h23", timeZone }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, weekday: p.weekday };
}
const hourLabel = (h) => `${h % 12 || 12} ${h < 12 || h === 24 ? "AM" : "PM"}`;
const money = (v) => `$${(Math.round(v * 100) / 100).toFixed(2).replace(/\.00$/, "")}`;
// Purchase time: posted rows carry it in user_transaction_date ("date" is the bank's posting time); pending rows' date is the swipe.
export const whenOf = (t) => Date.parse(t?.user_transaction_date ?? (/pending/i.test(t?.type ?? "") ? t?.date : "") ?? "");
export const isSpend = (t) => t?.is_debit === true && Number.isFinite(+t.amount) && +t.amount > 0 && !NOT_SPEND.test(`${t.category ?? ""} ${t.description ?? ""} ${t.type ?? ""}`) && Number.isFinite(Date.parse(t.date));

// Pending swipes are also kept in a log so purchases older than the 50-row snapshot still count.
export function mergeSwipeLog(log, txs, at, keepDays = 60) {
  const byId = new Map((log ?? []).map((t) => [t.trn_id, t]));
  for (const t of txs ?? []) if (/pending/i.test(t.type ?? "") && t.trn_id && isSpend(t) && !byId.has(t.trn_id))
    byId.set(t.trn_id, { trn_id: t.trn_id, date: t.date, amount: +t.amount, is_debit: true, merchant_name: t.merchant_name ?? "", description: t.description ?? "", category: t.category ?? "", type: t.type });
  return [...byId.values()].filter((t) => at - Date.parse(t.date) < keepDays * DAY).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}
// Two-hour slots where spending happened on at least MIN_DAYS different days.
export function spendPatterns(txs, timeZone = "America/Chicago") {
  const slots = new Map();
  for (const t of (txs ?? []).filter(isSpend)) {
    const at = whenOf(t); if (!Number.isFinite(at)) continue;     // no real purchase time: don't learn from it
    const { date, min } = parts(at, timeZone), h = Math.floor(min / 120) * 2;
    const s = slots.get(h) ?? { hour: h, days: new Set(), merchants: new Map(), total: 0 };
    s.days.add(date); s.total += +t.amount; const m = t.merchant_name || t.description || "?"; s.merchants.set(m, (s.merchants.get(m) ?? 0) + 1); slots.set(h, s);
  }
  return [...slots.values()].filter((s) => s.days.size >= MIN_DAYS)
    .map((s) => ({ hour: s.hour, days: s.days.size, total: s.total, top: [...s.merchants].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([m]) => m) }))
    .sort((a, b) => b.days - a.days);
}
export function spentSince(txs, fromMs, toMs) { return (txs ?? []).filter(isSpend).filter((t) => { const w = whenOf(t), d = Number.isFinite(w) ? w : Date.parse(t.date); return d >= fromMs && d <= toMs; }).reduce((a, t) => a + +t.amount, 0); }

// Local midnight of `at` and of that week's Monday (budget week = Mon–Sun).
function bounds(at, timeZone) {
  const { min, weekday } = parts(at, timeZone), dayStart = at - min * MIN - (at % MIN);
  const back = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(weekday);
  return { dayStart, weekStart: dayStart - back * DAY, date: parts(at, timeZone).date };
}

export function spendNudges({ txs, swipes = txs, syncedAt, at, facts = {} }) {
  const tz = facts.timeZone ?? "America/Chicago", out = [];
  if (!Number.isFinite(syncedAt) || at - syncedAt > FRESH_MS) return out;            // stale money data: say nothing
  const dayCap = facts.dayCap ?? 18, weekCap = facts.weekCap ?? 125, { dayStart, weekStart, date } = bounds(at, tz);
  const today = spentSince(txs, dayStart, at), week = spentSince(txs, weekStart, at);
  const seen = new Set((txs ?? []).map((t) => `${whenOf(t)}:${t.amount}`)), all = [...(txs ?? []), ...(swipes === txs ? [] : (swipes ?? []).filter((t) => !seen.has(`${whenOf(t)}:${t.amount}`)))];
  for (const p of spendPatterns(all, tz)) {
    const when = dayStart + (p.hour * 60 - LEAD_MIN) * MIN;
    if (at >= when && at - when <= WINDOW_MS) out.push({ key: `spend:${date}:${p.hour}`, payload: { title: "Spending time coming up",
      body: `You've spent around ${hourLabel(p.hour)}–${hourLabel(p.hour + 2)} on ${p.days} different days lately${p.top.length ? `, mostly ${p.top.join(" and ")}` : ""}. Today: ${money(today)} of ${money(dayCap)}. Skip it if you can.`, tag: "nudge-spend", url: "/?view=claude" } });
  }
  if (today >= dayCap) out.push({ key: `spend:day:${date}`, payload: { title: "Today's limit reached", body: `${money(today)} spent today, limit ${money(dayCap)}.`, tag: "nudge-day", url: "/?view=claude" } });
  for (const [cap, label] of [[weekCap, "over"], [weekCap * 0.8, "near"]]) if (week >= cap) {
    out.push({ key: `spend:week:${parts(weekStart, tz).date}:${label}`, payload: { title: label === "over" ? "Week's limit reached" : "80% of this week's limit", body: `${money(week)} of ${money(weekCap)} spent since Monday.`, tag: "nudge-week", url: "/?view=claude" } });
    break;
  }
  // Own-budget lines (facts.lines: [{ name, match, weekCap }]): matched by merchant, alerted once at the weekly cap.
  for (const l of Array.isArray(facts.lines) ? facts.lines : []) {
    let re; try { re = new RegExp(l.match, "i"); } catch { continue; }
    if (!(l.weekCap > 0)) continue;
    const spent = spentSince((txs ?? []).filter((t) => re.test(`${t.merchant_name ?? ""} ${t.description ?? ""}`)), weekStart, at);
    if (spent >= l.weekCap) out.push({ key: `spend:line:${l.name}:${parts(weekStart, tz).date}`, payload: { title: `${l.name}: week's budget used`, body: `${money(spent)} of ${money(l.weekCap)} since Monday.`, tag: `nudge-line-${l.name}`, url: "/?view=claude" } });
  }
  return out;
}

// nights: [{ start, end (unix s), asleepMin }] newest last. wakeAt: ms of the next required wake (from a shift), or null.
// Tonight's plan from the stated goal and measured nights: null without a goal or 3+ nights.
export function sleepPlan({ nights, at, facts = {}, wakeAt = null }) {
  const goal = typeof facts.sleepHours === "number" ? facts.sleepHours * 60 : null;
  const real = (nights ?? []).filter((n) => Number.isFinite(n?.asleepMin) && Number.isFinite(n?.end));
  if (goal === null || real.length < 3) return null;
  const tz = facts.timeZone ?? "America/Chicago", avg = real.reduce((a, n) => a + n.asleepMin, 0) / real.length;
  let wake = wakeAt, why = "your shift";
  if (!Number.isFinite(wake)) {                                    // no shift tomorrow: use your own usual wake time
    const mins = real.map((n) => parts(n.end * 1000, tz).min).sort((a, b) => a - b), med = mins[Math.floor(mins.length / 2)];
    const { dayStart } = bounds(at, tz); wake = dayStart + med * MIN; if (wake <= at) wake += DAY; why = "your usual wake time";
  }
  const lag = real.reduce((a, n) => a + Math.max(0, (n.end - n.start) / 60 - n.asleepMin), 0) / real.length;   // awake time in bed
  const bed = wake - (goal + lag) * MIN, wind = typeof facts.windDownMin === "number" ? bed - facts.windDownMin * MIN : null;
  return { tz, goal, avg, nights: real.length, last: real[real.length - 1].asleepMin, wake, why, bed, wind };
}
export function sleepNudge({ nights, at, facts = {}, wakeAt = null }) {
  const pl = sleepPlan({ nights, at, facts, wakeAt }); if (!pl) return [];
  const { tz, goal, avg, wake, why, bed, wind } = pl, real = { length: pl.nights };
  const h = (m) => `${Math.floor(m / 60)}h${Math.round(m % 60) ? ` ${Math.round(m % 60)}m` : ""}`;
  const clock = (ms) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
  const body = `You've averaged ${h(avg)} over ${real.length} nights; you need ${h(goal)}. Bed by ${clock(bed)} to be up at ${clock(wake)} (${why}).`;
  const out = [];
  const date = parts(bed, tz).date;
  if (wind !== null && at >= wind && at - wind <= WINDOW_MS) out.push({ key: `sleep:wind:${date}:${bed}`, payload: { title: "Wind down", body, tag: "nudge-sleep", url: "/local/health" } });
  if (at >= bed && at - bed <= WINDOW_MS) out.push({ key: `sleep:bed:${date}:${bed}`, payload: { title: "Bedtime", body, tag: "nudge-sleep", url: "/local/health" } });
  return out;
}
