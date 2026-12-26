// Automatic lite mode: the page measures its own freezes (main thread busy ≥50ms at a time) while it's on screen.
// If a device spends 10%+ of 20s+ on-screen time frozen, it switches itself to lite: no animations, transitions,
// blur or reply typing/descramble (the working orbit light stays). Remembered on that device for 7 days, then re-measured.
// No AI involved; the nightly run separately queues a real fix for the slow device (Usage → Devices).
export const LITE_FROZEN = 0.10, LITE_MIN_MS = 20000, LITE_DAYS = 7, KEY = "lite-mode";

export const shouldLite = ({ frozenMs = 0, visibleMs = 0 }) => visibleMs >= LITE_MIN_MS && frozenMs / visibleMs >= LITE_FROZEN;

// Saved state → on/off now. ?lite=1 / ?lite=0 force it (kept until ?lite=auto).
export function savedState(raw, now = Date.now()) {
  let s; try { s = JSON.parse(raw || "null"); } catch { s = null; }
  if (!s) return { on: false, forced: false };
  if (s.forced) return { on: Boolean(s.on), forced: true };
  return { on: Boolean(s.on) && now - (s.at ?? 0) < LITE_DAYS * 864e5, forced: false };
}

export const isLite = (doc = globalThis.document) => Boolean(doc?.documentElement?.classList?.contains("lite"));

export function startLiteMode({ win = globalThis.window, doc = globalThis.document, now = () => Date.now(), onChange = () => {}, everyMs = 5000 } = {}) {
  const store = win?.localStorage, root = doc?.documentElement;
  const read = () => { try { return store?.getItem(KEY); } catch { return null; } };
  const write = (v) => { try { v == null ? store?.removeItem(KEY) : store?.setItem(KEY, JSON.stringify(v)); } catch {} };
  const param = (() => { try { return new URL(win.location.href).searchParams.get("lite"); } catch { return null; } })();
  if (param === "1" || param === "0") write({ on: param === "1", forced: true, at: now() });
  else if (param === "auto") write(null);
  let state = savedState(read(), now());
  const apply = (on, why) => { root?.classList?.toggle("lite", on); if (root?.dataset) root.dataset.lite = on ? (state.forced ? "forced" : "auto") : ""; onChange(on, why); };
  apply(state.on, "saved");
  if (state.on || state.forced) return { get on() { return state.on; }, stop() {} };

  // Measure: freezes vs visible time since the page opened.
  let frozenMs = 0, spent = 0, shown = doc?.visibilityState === "hidden" ? null : now(), observer = null, timer = null;
  const visible = () => spent + (shown == null ? 0 : now() - shown);
  const onVis = () => { if (doc.visibilityState === "hidden") { if (shown != null) { spent += now() - shown; shown = null; } } else if (shown == null) shown = now(); };
  doc?.addEventListener?.("visibilitychange", onVis);
  try {
    const types = win?.PerformanceObserver?.supportedEntryTypes ?? [];
    const type = types.includes("long-animation-frame") ? "long-animation-frame" : types.includes("longtask") ? "longtask" : null;
    if (type) { observer = new win.PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.duration >= 50) frozenMs += e.duration; }); observer.observe({ type, buffered: true }); }
  } catch {}
  const stop = () => { observer?.disconnect(); if (timer) clearInterval(timer); doc?.removeEventListener?.("visibilitychange", onVis); };
  const check = () => {
    const m = { frozenMs, visibleMs: visible() };
    if (!shouldLite(m)) return false;
    state = { on: true, forced: false }; write({ on: true, at: now(), frozen: Math.round(100 * m.frozenMs / m.visibleMs) });
    apply(true, m); stop(); return true;
  };
  if (observer && everyMs > 0) { timer = setInterval(check, everyMs); timer.unref?.(); }
  return { get on() { return state.on; }, check, stop, _feed: (ms) => { frozenMs += ms; } };
}
