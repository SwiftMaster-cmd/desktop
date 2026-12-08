// The TV wall: shown on the TV whenever no chat is active, so the screen adds something the chat doesn't:
// the clock, the next shift, what's coming in the next 24h, this week's money, sleep and OT progress.
// Data: GET /local/notify/wall (sections are null when their data is missing or stale; those tiles hide).
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const money = (v) => "$" + (Math.round(v * 100) / 100).toFixed(2).replace(/\.00$/, "");
const hm = (m) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m`;
export function until(ms, now = Date.now()) {
  const m = Math.max(0, Math.round((ms - now) / 60e3)); if (m < 1) return "now";
  return m < 60 ? `in ${m}m` : m < 48 * 60 ? `in ${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + "m" : ""}`.trim() : `in ${Math.round(m / 1440)} days`;
}
const tone = (spent, cap) => (spent >= cap ? "bad" : spent >= cap * 0.8 ? "warn" : "ok");
const bar = (spent, cap) => `<div class="tvw-bar" data-t="${tone(spent, cap)}"><i style="width:${Math.min(100, Math.round((spent / cap) * 100))}%"></i></div>`;

export function wallHtml(w, now = Date.now()) {
  const tz = w.tz || "America/Chicago", t = (iso, o) => new Date(iso).toLocaleString("en-US", { timeZone: tz, ...o });
  const day = (iso) => { const d = t(iso, { weekday: "short" }), today = t(new Date(now).toISOString(), { weekday: "short" }); return d === today ? "" : d + " "; };
  const tiles = [];
  if (w.cash) {
    const c = w.cash;
    tiles.push(`<section class="tvw-tile"><h3>This week</h3><div class="tvw-big" data-t="${tone(c.week, c.weekCap)}">${money(c.week)} <small>of ${money(c.weekCap)}</small></div>${bar(c.week, c.weekCap)}
      <div class="tvw-row"><span>Today</span><b data-t="${tone(c.today, c.dayCap)}">${money(c.today)} <small>of ${money(c.dayCap)}</small></b></div>
      ${c.lines.map((l) => `<div class="tvw-row"><span>${esc(l.name)}</span><b data-t="${tone(l.spent, l.cap)}">${money(l.spent)} <small>of ${money(l.cap)}</small></b></div>`).join("")}
      ${c.bets > 0 ? `<div class="tvw-row"><span>Bets</span><b data-t="bad">${money(c.bets)} <small>of $0</small></b></div>` : ""}</section>`);
  }
  if (w.sleep) {
    const s = w.sleep;
    tiles.push(`<section class="tvw-tile"><h3>Sleep</h3><div class="tvw-big" data-t="${s.avg >= s.goal ? "ok" : s.avg >= s.goal - 60 ? "warn" : "bad"}">${hm(s.avg)} <small>avg · need ${hm(s.goal)}</small></div>${bar(s.avg, s.goal).replace(/data-t="\w+"/, 'data-t="ok"')}
      <div class="tvw-row"><span>Last night</span><b>${hm(s.last)}</b></div><div class="tvw-row"><span>Nights measured</span><b>${s.nights}</b></div></section>`);
  }
  if (w.ot) {
    const o = w.ot;
    tiles.push(`<section class="tvw-tile"><h3>OT this month</h3><div class="tvw-big">${o.done} <small>of ${o.total} days</small></div><div class="tvw-dots">${Array.from({ length: o.total }, (_, i) => `<i class="${i < o.done ? "on" : ""}"></i>`).join("")}</div>
      ${o.next ? `<div class="tvw-row"><span>Next</span><b>${t(o.next + "T12:00:00", { weekday: "short", month: "short", day: "numeric" })}</b></div>` : ""}</section>`);
  }
  const n = w.next, shift = n ? `<div class="tvw-next"><span>${n.now ? "On shift until" : n.ot ? "Next OT shift" : "Next shift"}</span><b>${n.now ? t(n.end, { hour: "numeric", minute: "2-digit" }) : day(n.start) + t(n.start, { hour: "numeric", minute: "2-digit" })}</b><em>${n.now ? until(Date.parse(n.end), now) + " left" : until(Date.parse(n.start), now)}${n.where ? " · " + esc(n.where) : ""}</em></div>` : "";
  const up = (w.upcoming ?? []).length ? `<section class="tvw-up"><h3>Coming up</h3>${w.upcoming.map((u) => `<div class="tvw-item"><time>${day(u.at)}${t(u.at, { hour: "numeric", minute: "2-digit" })}</time><div><b>${esc(u.title)}</b><span>${esc(u.body)}</span></div><em>${until(Date.parse(u.at), now)}</em></div>`).join("")}</section>` : "";
  return `<div class="tvw-top"><div class="tvw-clock"><b data-clock>${t(new Date(now).toISOString(), { hour: "numeric", minute: "2-digit" })}</b><span>${t(new Date(now).toISOString(), { weekday: "long", month: "long", day: "numeric" })}</span></div>${shift}</div>
    <div class="tvw-main">${up}<div class="tvw-tiles">${tiles.join("")}</div></div>`;
}

export function mountWall({ get, everyMs = 30000 } = {}) {
  const root = document.createElement("div"); root.id = "tv-wall"; root.hidden = true; document.body.append(root);
  let data = null;
  const paint = () => { if (data) root.innerHTML = wallHtml(data); };
  const load = async () => { try { data = await get("/local/notify/wall"); paint(); } catch {} };
  load(); setInterval(load, everyMs); setInterval(paint, 20000);
  return { show(on) { if (root.hidden === !on) return; root.hidden = !on; if (on) load(); } };
}
