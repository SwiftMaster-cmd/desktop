// Daily coach check-ins sent as Web Push by the notifier. Config lives in DATA_DIR/notify/checkins.json:
// { "times": ["12:00", ...], "otDays": ["2026-12-07", ...], "done": ["2026-12-07", ...] }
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
export function dueCheckins(cfg, at = new Date()) {
  const out = [], today = ymd(at), tomorrow = ymd(new Date(at.getTime() + 864e5));
  const otDays = cfg?.otDays ?? [], ctx = { ot: otDays.includes(today), tomorrowOt: otDays.includes(tomorrow), done: (cfg?.done ?? []).length, total: otDays.length };
  for (const t of cfg?.times ?? []) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t); if (!m) continue;
    const slot = new Date(at.getFullYear(), at.getMonth(), at.getDate(), +m[1], +m[2]).getTime(), age = at.getTime() - slot;
    if (age < 0 || age > WINDOW_MS) continue;
    const body = (SLOT_TEXT[t] ?? (() => "Check-in. How are you doing?"))(ctx);
    out.push({ key: `checkin:${today}:${t}`, slot: t, payload: { title: "Check-in", body, tag: `checkin-${t}`, url: "/?view=claude" } });
  }
  return out;
}
