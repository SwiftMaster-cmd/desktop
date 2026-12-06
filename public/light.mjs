// One light for the whole app: --lx/--ly on <html>, mirrored into every live view. Follows the pointer; tilts with the phone; eases home when idle.
const root = document.documentElement, HOME = { x: -0.55, y: -0.8 };
const cur = { ...HOME }, goal = { ...HOME };
let raf = 0, last = 0, idle = 0;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
function post() { document.querySelectorAll("iframe.ct-view-frame").forEach((f) => { try { f.contentWindow.postMessage({ ctLight: { x: cur.x, y: cur.y } }, "*"); } catch {} }); }
function apply() { root.style.setProperty("--lx", cur.x.toFixed(3)); root.style.setProperty("--ly", cur.y.toFixed(3)); const t = performance.now(); if (t - last > 60) { last = t; post(); } }
function tick() {
  cur.x += (goal.x - cur.x) * 0.12; cur.y += (goal.y - cur.y) * 0.12; apply();
  raf = Math.abs(goal.x - cur.x) + Math.abs(goal.y - cur.y) > 0.002 ? requestAnimationFrame(tick) : 0;
  if (!raf) { cur.x = goal.x; cur.y = goal.y; apply(); post(); }
}
function aim(x, y) { goal.x = clamp(x, -0.95, 0.95); goal.y = clamp(y, -1, -0.35); clearTimeout(idle); idle = setTimeout(() => aim(HOME.x, HOME.y), 6000); if (!raf) raf = requestAnimationFrame(tick); }
if (!reduce) {
  const fromPoint = (cx, cy) => aim((cx / innerWidth - 0.5) * 1.9, -1 + (cy / innerHeight) * 0.65);
  addEventListener("pointermove", (e) => fromPoint(e.clientX, e.clientY), { passive: true });
  addEventListener("touchmove", (e) => { const t = e.touches[0]; if (t) fromPoint(t.clientX, t.clientY); }, { passive: true });
  addEventListener("deviceorientation", (e) => { if (e.gamma == null) return; aim(HOME.x + clamp(e.gamma, -35, 35) / 35 * 0.5, HOME.y + clamp((e.beta ?? 45) - 45, -30, 30) / 30 * 0.3); }, { passive: true });
}
addEventListener("message", (e) => { if (e.data && e.data.ctLightAsk) { try { e.source.postMessage({ ctLight: { x: cur.x, y: cur.y } }, "*"); } catch {} } });
apply();
