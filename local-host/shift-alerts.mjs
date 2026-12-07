// Shift alerts: Web Push timed only from facts — work shifts on the calendar, plus values the owner
// has confirmed in DATA_DIR/notify/day-facts.json. Nothing is guessed: an alert whose inputs are
// missing is not sent, and missingFacts() names what to ask the owner for instead.
// day-facts.json: { "commuteMin": 20, "readyMin": 45, "sleepHours": 8, "windDownMin": 60, "otBreak": "3-4 PM" }
export const WINDOW_MS = 15 * 60e3;          // an alert fires within 15 min after its time, never replayed later
export const CAFFEINE_CUTOFF_H = 6;          // Kaiser Permanente: no caffeine within 6h of sleep (stricter end of sources)
const MIN = 60e3, HOUR = 60 * MIN;

export const isShift = (ev) => !ev?.archived && /^walmart\b/i.test(ev?.title ?? "") && Number.isFinite(Date.parse(ev?.startAt)) && Number.isFinite(Date.parse(ev?.endAt));
export const isOt = (ev) => /\bOT\b|overtime/i.test(ev?.title ?? "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

export function clock(ms, timeZone = "America/Chicago") {
  return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
}
// Minutes since local midnight of an instant in a time zone.
function localMinutes(ms, timeZone) {
  const p = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone }).formatToParts(new Date(ms));
  return +p.find((x) => x.type === "hour").value * 60 + +p.find((x) => x.type === "minute").value;
}
// "Meal break 5–6 PM" / "3:30-4:30 PM" → absolute start/end on the shift's day; null when not stated.
export function parseBreak(text, startMs, timeZone) {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?\s*[–—-]\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/i.exec(String(text ?? ""));
  if (!m) return null;
  const to24 = (h, ap) => (h % 12) + (/pm/i.test(ap) ? 12 : 0);
  const a = to24(+m[1], m[3] ?? m[6]) * 60 + +(m[2] ?? 0), b = to24(+m[4], m[6]) * 60 + +(m[5] ?? 0);
  const base = startMs - localMinutes(startMs, timeZone) * MIN;
  return b > a ? { start: base + a * MIN, end: base + b * MIN } : null;
}

// Every alert one shift implies, given the facts on hand. `prevEnd` is the previous shift's end (or null).
export function planShift(ev, facts = {}, prevEnd = null) {
  const tz = ev.timeZone || "America/Chicago", start = Date.parse(ev.startAt), end = Date.parse(ev.endAt);
  const where = ev.location ? ` at ${ev.location}` : "", ot = isOt(ev), out = [];
  const add = (kind, at, title, body, extra = {}) => out.push({ key: `shift:${ev.id}:${kind}:${new Date(at).toISOString()}`, kind, at, payload: { title, body, tag: `shift-${kind}`, url: "/?view=calendar" }, ...extra });
  const commute = num(facts.commuteMin), ready = num(facts.readyMin), sleepH = num(facts.sleepHours);

  if (commute !== null && ready !== null) {
    const leave = start - commute * MIN, wake = leave - ready * MIN;
    add("ready", wake, "Time to get ready", `Leave by ${clock(leave, tz)} for ${clock(start, tz)}${where}.`);
    add("leave", leave, "Leave now", `${ot ? "OT shift" : "Shift"} starts ${clock(start, tz)}${where}.`);
    if (sleepH !== null) {                                       // bed / wind-down come from nudges.mjs (sleepNudge) using this wake time
      const bed = wake - sleepH * HOUR;
      if (prevEnd === null || bed > prevEnd) add("caffeine", bed - CAFFEINE_CUTOFF_H * HOUR, "Last caffeine", `Bed at ${clock(bed, tz)}, so nothing caffeinated after now.`);
    }
  } else {
    add("soon", start - HOUR, "Shift in 1 hour", `${ot ? "OT shift" : "Shift"} starts ${clock(start, tz)}${where}.`);
  }
  const brk = parseBreak(ev.details, start, tz) ?? (ot ? parseBreak(facts.otBreak, start, tz) : null);
  if (brk && brk.start > start && brk.end < end) add("break", brk.start, "Meal break", `Until ${clock(brk.end, tz)}.`);
  add("end", end, ot ? "OT shift done" : "Shift done",
    ot ? "Did you work the whole OT shift? Tell me and I'll log it." : `Off at ${clock(end, tz)}.`, ot ? { coach: true } : {});
  return out;
}

export function planAll(events, facts = {}) {
  const shifts = (events ?? []).filter(isShift).sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  return shifts.flatMap((ev, i) => planShift(ev, facts, i ? Date.parse(shifts[i - 1].endAt) : null));
}
export function dueShiftAlerts(events, facts, at = Date.now()) {
  return planAll(events, facts).filter((a) => at >= a.at && at - a.at <= WINDOW_MS);
}
// What can't be timed yet, in plain words, so the owner can be asked instead of guessed at.
export function missingFacts(events, facts = {}) {
  const need = [];
  if (num(facts.commuteMin) === null) need.push("commuteMin");
  if (num(facts.readyMin) === null) need.push("readyMin");
  if (num(facts.sleepHours) === null) need.push("sleepHours");
  if (num(facts.windDownMin) === null) need.push("windDownMin");
  const otNoBreak = (events ?? []).some((ev) => isShift(ev) && isOt(ev) && !parseBreak(ev.details, Date.parse(ev.startAt), ev.timeZone || "America/Chicago"));
  if (otNoBreak && !facts.otBreak) need.push("otBreak");
  return need;
}
// When the next shift needs you awake (its "Time to get ready" alert), if that's within 20 hours.
export function nextWake(events, facts = {}, at = Date.now()) {
  const r = planAll(events, facts).filter((a) => a.kind === "ready" && a.at > at && a.at - at < 20 * HOUR).sort((a, b) => a.at - b.at)[0];
  return r ? r.at : null;
}
// A shift starts within 20 hours (so the usual wake time doesn't apply, even if its wake time is unknown).
export const shiftSoon = (events, at = Date.now()) => (events ?? []).some((ev) => isShift(ev) && Date.parse(ev.startAt) > at && Date.parse(ev.startAt) - at < 20 * HOUR);
