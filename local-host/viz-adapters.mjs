// Adapters: turn existing data connections into the structured viz spec the chat renders (public/ct-viz.mjs).
// They only describe the data — what matters, what is a gap, where it came from. Layout is the renderer's job.
// Missing readings stay null; nothing is estimated, zero-filled or carried forward.
const num = (v) => (typeof v === "number" && isFinite(v) ? v : null);
const hm = (min) => (num(min) == null ? null : Math.round((min / 60) * 100) / 100); // hours, for charts
const series = (days, pick) => days.map((d) => [d.date, num(pick(d))]);

/** Ultrahuman ring + sleep, from /local/health/api/week (daily series) and /summary (today's live ring/sleep). */
export function healthViz(week, summary = {}) {
  const days = week.days ?? [], goals = week.goals ?? {}, ring = summary.ring ?? {}, sleep = summary.sleep ?? null;
  // The week endpoint fills today's resting HR from the ring even before the day has synced other metrics; keep that as-is (real reading).
  const rhr = series(days, (d) => d.restingHr), hrv = series(days, (d) => d.hrv), steps = series(days, (d) => d.steps), rec = series(days, (d) => d.recovery);
  const slp = days.map((d) => [d.date, hm(d.sleepMin)]), score = series(days, (d) => d.sleepScore);
  const last = (s) => s.filter((p) => p[1] != null).at(-1);
  const r0 = rhr.filter((p) => p[1] != null), first = r0[0], lastR = r0.at(-1);
  const sleepGood = last(slp), insight = first && lastR && first !== lastR && first[1] - lastR[1] >= 3 && sleepGood
    ? { text: `Resting heart rate fell ${first[1] - lastR[1]} bpm since ${shortDay(first[0])}, as sleep rose to ${sleepGood[1]} h.`, tone: "ok", metric: "rhr" }
    : { text: lastR ? `Resting heart rate is ${lastR[1]} bpm.` : "No heart data has synced yet.", tone: lastR ? "" : "warn", metric: "rhr" };
  const metrics = [
    { id: "rhr", label: "Resting heart rate", kind: "Daily lowest", unit: "bpm", series: rhr, good: "down", decimals: 0 },
    { id: "hrv", label: "HRV", kind: "Daily average", unit: "ms", series: hrv, good: "up", decimals: 0, note: "Different from sleep-only HRV below." },
    { id: "recovery", label: "Recovery", unit: "%", series: rec, good: "up", decimals: 0 },
    { id: "sleep", label: "Sleep", kind: "Time asleep", unit: "h", series: slp, goal: { target: (goals.sleepMin ?? 450) / 60, label: "goal" }, viz: "spark", decimals: 1 },
    { id: "steps", label: "Steps", unit: "steps", series: steps, agg: "count", goal: { target: goals.steps ?? 10000 }, viz: "bars", decimals: 0 },
    { id: "score", label: "Sleep score", unit: "/100", series: score, good: "up", role: "detail", decimals: 0 },
    ...(sleep && num(sleep.hrv) != null ? [{ id: "sleep-hrv", label: "HRV", kind: "Sleep-only, last night", unit: "ms", value: sleep.hrv, role: "detail", note: "Measured only while asleep, so it reads differently from the daily HRV." }] : []),
    ...(num(ring.vo2) != null ? [{ id: "vo2", label: "VO₂ max", unit: "ml/kg/min", value: ring.vo2, role: "detail" }] : []),
  ];
  const sections = [];
  if (sleep?.stages) {
    const st = sleep.stages;
    sections.push({ type: "bars", title: "Last night's sleep stages", hint: `${Math.round(((st.deep ?? 0) + (st.light ?? 0) + (st.rem ?? 0)) / 6) / 10} h asleep`, sort: false, unit: "min", items: [["Deep", st.deep], ["REM", st.rem], ["Light", st.light], ["Awake", st.awake]].filter((x) => num(x[1]) != null).map(([label, value]) => ({ label, value, unit: "min" })) });
  }
  return {
    title: "Heart & recovery", subtitle: `${shortDay(days[0]?.date)} – ${shortDay(days.at(-1)?.date)}`,
    source: ring.source === "watch"
      ? { name: "Galaxy Watch", syncedAt: num(ring.syncedAt), period: `${days.length} days`, staleAfterH: 3, note: "Samsung Health via Health Connect, pushed from the phone every 15 minutes. Days without watch data fall back to the Ultrahuman ring." }
      : { name: "Ultrahuman ring", syncedAt: num(ring.syncedAt), period: `${days.length} days`, staleAfterH: 24, note: "Peaks read lower than Apple Health; the ring reports one smoothed value per ~6 minutes." },
    insight, metrics,
    relations: [{ from: "rhr", to: "sleep", text: "Resting HR vs sleep" }, { from: "hrv", to: "recovery", text: "HRV drives recovery" }],
    sections,
  };
}
const shortDay = (d) => (d ? new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
