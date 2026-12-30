// Daily coach check-ins sent as Web Push by the notifier. Config lives in DATA_DIR/notify/checkins.json:
// { "times": ["12:00", ...], "otDays": ["2026-12-07", ...], "done": ["2026-12-07", ...], "daysOff": [1, 2] }
// daysOff = weekdays (0=Sun) with no shift; default Mon/Tue (owner). An OT day on a day off still gets shift talk.
// Slots fire within WINDOW_MS after their time, so a restart never replays old ones.
const WINDOW_MS = 15 * 60e3;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const SLOT_TEXT = {
  "12:00": (c) => c.ot ? "OT day. Go get that $129. One shift at a time." : "Shift starts soon. Today's limit is about $18.",
  "15:00": () => "First break. You're already through the hard start. Drink some water.",
  "17:00": () => "Lunch. Eat from the food budget, about $11 for the day.",
  "20:00": (c) => `Second break. Two hours left. OT days done: ${c.done} of ${c.total}.`,
  "23:00": (c) => c.ot ? "Off work. Did you work OT today? Tell me and I'll log it." : c.tomorrowOt ? "Off work. OT tomorrow, so get to bed early." : "Off work. How did today go?",
};
const DAY_OFF_TEXT = {
  "12:00": () => "Day off. Today's limit is about $18. Rest up.",
  "15:00": () => "Day off. Drink some water and get outside for a bit.",
  "17:00": () => "Day off. Eat from the food budget, about $11 for the day.",
  "20:00": (c) => `Day off. OT days done: ${c.done} of ${c.total}.`,
  "23:00": (c) => c.tomorrowOt ? "OT tomorrow, so get to bed early." : "How did your day off go? Bed early helps.",
};
export function dueCheckins(cfg, at = new Date()) {
  const out = [], today = ymd(at), tomorrow = ymd(new Date(at.getTime() + 864e5));
  const otDays = cfg?.otDays ?? [], ctx = { ot: otDays.includes(today), tomorrowOt: otDays.includes(tomorrow), done: (cfg?.done ?? []).length, total: otDays.length };
  const dayOff = !ctx.ot && (cfg?.daysOff ?? [1, 2]).includes(at.getDay()), texts = dayOff ? DAY_OFF_TEXT : SLOT_TEXT;
  for (const t of cfg?.times ?? []) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t); if (!m) continue;
    const slot = new Date(at.getFullYear(), at.getMonth(), at.getDate(), +m[1], +m[2]).getTime(), age = at.getTime() - slot;
    if (age < 0 || age > WINDOW_MS) continue;
    const body = (texts[t] ?? (() => "Check-in. How are you doing?"))(ctx);
    out.push({ key: `checkin:${today}:${t}`, slot: t, payload: { title: "Check-in", body, tag: `checkin-${t}`, url: "/?view=claude" } });
  }
  return out;
}
