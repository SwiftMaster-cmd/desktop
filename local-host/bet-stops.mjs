// Bet stop tracker (owner, Dec 29): DraftKings deposit / withdrawal emails → running net for the day, the day's peak, and
// trailing stop levels off that peak. The owner picks which level to honor; the coach only states facts mid-session.
//   Level 1 = 15% below peak (heads-up), Level 2 = 25% (usually the right stop), Level 3 = 40% (hard stop).
//   3 deposits in a row with no cash-out between = streak note (emails don't show bet results, so this stands in for a losing run).
// Net = withdrawals requested − deposits. Money still sitting in DraftKings is not visible, so net understates a live balance.
// Pure functions; email text is untrusted and only parsed for a dollar amount.
export const LEVELS = [0.15, 0.25, 0.40];
const MIN_PEAK = 100;     // below this, a "peak" is noise and no levels fire
const REARM = 1.2;        // levels re-arm only when the peak grows 20% past the one they last fired from
const STREAK = 3;
const money = (n) => `${n < 0 ? "−" : "+"}$${Math.abs(Math.round(n))}`;

export function parseDkEmail(m = {}) {
  const subject = String(m.subject ?? ""), text = String(m.text ?? m.body ?? "");
  const kind = /deposit confirmation/i.test(subject) ? "deposit" : /withdrawal request has been received/i.test(subject) ? "withdrawal" : null;
  if (!kind) return null;
  const hit = (kind === "deposit" ? text.match(/Deposit Amount:\s*\$([\d,]+(?:\.\d+)?)/i) : text.match(/amount of\s*\$([\d,]+(?:\.\d+)?)/i)) ?? text.match(/\$([\d,]+(?:\.\d+)?)/);
  const amount = hit ? Number(hit[1].replace(/,/g, "")) : NaN;
  if (!(amount > 0 && amount < 100000)) return null;
  return { uid: String(m.uid ?? ""), kind, amount, at: String(m.date ?? "") };
}

/** state = { date, seen: {uid:1}, net, peak, levelsSent: [1..3], inRow, streakSent }. Returns { state, events }. */
export function updateStops(prev = {}, moves = [], { date } = {}) {
  let st = prev.date === date ? { ...prev, seen: { ...(prev.seen ?? {}) }, levelsSent: [...(prev.levelsSent ?? [])] } : { date, seen: {}, net: 0, peak: 0, levelsSent: [], armedPeak: 0, inRow: 0, streakSent: false };
  const events = [];
  for (const mv of moves.filter(Boolean).sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    if (mv.uid && st.seen[mv.uid]) continue;
    if (mv.uid) st.seen[mv.uid] = 1;
    st.net = Math.round((st.net + (mv.kind === "withdrawal" ? mv.amount : -mv.amount)) * 100) / 100;
    if (mv.kind === "deposit") { st.inRow += 1; if (st.inRow >= STREAK && !st.streakSent) { st.streakSent = true; events.push({ type: "streak", count: st.inRow }); } }
    else { st.inRow = 0; st.streakSent = false; }
    if (st.net > st.peak) { st.peak = st.net; if (st.peak >= MIN_PEAK && st.peak >= (st.armedPeak || 0) * REARM) { st.armedPeak = st.peak; st.levelsSent = []; } }
    if (st.peak >= MIN_PEAK) LEVELS.forEach((p, i) => {
      const lvl = i + 1, line = st.peak * (1 - p);
      if (st.net <= line && !st.levelsSent.includes(lvl)) { st.levelsSent.push(lvl); events.push({ type: "level", level: lvl, line: Math.round(line) }); }
    });
  }
  // only report the deepest level crossed in one batch
  const lv = events.filter((e) => e.type === "level");
  return { state: st, events: [...events.filter((e) => e.type !== "level"), ...(lv.length ? [lv[lv.length - 1]] : [])].concat(lv.slice(0, -1).map((e) => ({ ...e, quiet: true }))) };
}

/** One neutral facts block for the coach prompt. */
export function stopLines(st = {}, events = []) {
  const peak = st.peak ?? 0, lines = LEVELS.map((p, i) => `Level ${i + 1} ${money(peak * (1 - p))}`).join(", ");
  const parts = [`DraftKings net today ${money(st.net ?? 0)} (cash-outs minus deposits; money still in the app not counted), peak ${money(peak)}.`];
  if (peak >= MIN_PEAK) parts.push(`Stop lines off the peak: ${lines}.`);
  for (const e of events.filter((x) => !x.quiet)) {
    if (e.type === "level") parts.push(`Just crossed Level ${e.level} (${money(e.line)}).`);
    if (e.type === "streak") parts.push(`${e.count} deposits in a row with no cash-out.`);
  }
  return parts.join(" ");
}
