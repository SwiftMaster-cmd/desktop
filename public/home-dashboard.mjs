import { syncReminderSchedule } from "./notifications.mjs";
// Home dashboard: greeting, quick actions, today's plan, pinned & recent items,
// connection health and favourite tools. Search lives in its own tool ("search").
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const time = (v) => new Date(v).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const ago = (v) => {
  const s = (Date.now() - Date.parse(v)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return new Date(v).toLocaleDateString([], { month: "short", day: "numeric" });
};
const FAVORITES = ["claude", "codex", "harvest", "calendar", "contacts", "photos", "finance", "connections", "radar"];

export function mountHome({ api, firebaseMode, icon, navigate, getItems, getTools, openEditor, openItem }) {
  const root = document.querySelector("#home-dashboard");
  let plan = null, planError = null, planAt = 0, health = null, healthAt = 0, epoch = 0;

  function card(title, { action, actionLabel, cls = "" } = {}) {
    const c = el("section", `home-card ${cls}`.trim());
    const head = el("header", "home-card-head");
    head.append(el("h2", "", title));
    if (action) { const b = el("button", "home-link", actionLabel); b.type = "button"; b.onclick = action; head.append(b); }
    c.append(head);
    return c;
  }
  const empty = (text) => el("p", "home-empty", text);

  function itemRow(item) {
    const b = el("button", "home-row");
    b.type = "button";
    const mark = el("span", "home-row-icon");
    mark.innerHTML = icon(item.kind === "link" ? "link" : "note");
    const text = el("span", "home-row-text");
    text.append(el("strong", "", item.title || "Untitled"), el("small", "", [item.workspace, item.updatedAt ? ago(item.updatedAt) : ""].filter(Boolean).join(" · ")));
    b.append(mark, text);
    b.onclick = () => openItem(item);
    return b;
  }

  function header() {
    const now = new Date(), h = now.getHours();
    const greet = h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
    const wrap = el("header", "home-hero");
    const text = el("div", "home-hero-text");
    text.append(el("p", "eyebrow", now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }).toUpperCase()), el("h1", "", `${greet}, Bossman.`));
    const search = el("button", "home-search-launch");
    search.type = "button";
    search.innerHTML = icon("search");
    search.append(el("span", "", "Search everything"), el("kbd", "", "/"));
    search.onclick = () => navigate("search");
    wrap.append(text, search);
    return wrap;
  }

  function quickActions() {
    const row = el("div", "home-actions");
    const actions = [
      ["note", "New note", () => openEditor(null, "note")],
      ["link", "New shortcut", () => openEditor(null, "link")],
      ...(firebaseMode ? [["check", "Reminders", () => navigate("reminders")], ["people", "Contacts", () => navigate("contacts")]] : []),
      ["grid", "All tools", () => navigate("tools")],
    ];
    for (const [ic, label, fn] of actions) {
      const b = el("button", "home-action");
      b.type = "button";
      const m = el("span", "home-action-icon");
      m.innerHTML = icon(ic);
      b.append(m, el("span", "", label));
      b.onclick = fn;
      row.append(b);
    }
    return row;
  }

  function todayCard() {
    const c = card("Today", { action: () => navigate("calendar"), actionLabel: "Open plan" });
    if (!firebaseMode) { c.append(empty("Planning is available in the synced desktop.")); return c; }
    if (planError && !plan) { c.append(empty("Couldn't load your plan. " + planError)); return c; }
    if (!plan) { c.append(empty("Loading your plan…")); return c; }
    const today = dayKey(new Date()), endOfDay = new Date(); endOfDay.setHours(23, 59, 59, 999);
    const events = (plan.events ?? []).filter((e) => !e.archived && new Date(e.startAt) <= endOfDay && new Date(e.endAt) > new Date(`${today}T00:00:00`)).sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
    const open = (plan.reminders ?? []).filter((r) => !r.archived && !r.completed);
    const overdue = open.filter((r) => r.dueAt && new Date(r.dueAt) < new Date());
    const dueToday = open.filter((r) => r.dueAt && new Date(r.dueAt) >= new Date() && new Date(r.dueAt) <= endOfDay);
    const stats = el("div", "home-stats");
    for (const [n, label, tone] of [[events.length, events.length === 1 ? "event" : "events", ""], [dueToday.length, "due today", ""], [overdue.length, "overdue", overdue.length ? "warn" : ""]]) {
      const s = el("div", "home-stat"); if (tone) s.dataset.tone = tone;
      s.append(el("strong", "", String(n)), el("span", "", label)); stats.append(s);
    }
    c.append(stats);
    const list = el("ul", "home-agenda");
    for (const e of events.slice(0, 4)) {
      const li = el("li");
      li.append(el("span", "home-agenda-time", e.allDay ? "All day" : time(e.startAt)), el("span", "home-agenda-title", e.title));
      list.append(li);
    }
    for (const r of [...overdue, ...dueToday].slice(0, Math.max(0, 5 - Math.min(events.length, 4)))) {
      const li = el("li"); if (new Date(r.dueAt) < new Date()) li.dataset.tone = "warn";
      li.append(el("span", "home-agenda-time", new Date(r.dueAt) < new Date() ? "Overdue" : time(r.dueAt)), el("span", "home-agenda-title", r.title));
      list.append(li);
    }
    c.append(list.children.length ? list : empty("Nothing scheduled for the rest of today."));
    return c;
  }

  function foldedList(rows, keep = 3) {
    const list = el("div", "home-list"); list.append(...rows.slice(0, keep).map(itemRow));
    if (rows.length > keep) {
      const more = el("details", "home-more"), sum = el("summary", "", `Show ${rows.length - keep} more`);
      const rest = el("div", "home-list"); rest.append(...rows.slice(keep).map(itemRow));
      more.append(sum, rest);
      more.addEventListener("toggle", () => { sum.textContent = more.open ? "Show less" : `Show ${rows.length - keep} more`; });
      list.append(more);
    }
    return list;
  }
  function pinnedCard(items) {
    const pinned = items.filter((i) => i.pinned).slice(0, 6);
    const c = card("Pinned", { action: () => navigate("pinned"), actionLabel: "See all" });
    if (!pinned.length) c.append(empty("Pin notes or shortcuts to keep them here."));
    else c.append(foldedList(pinned));
    return c;
  }

  function recentCard(items) {
    const recent = [...items].filter((i) => i.updatedAt).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 6);
    const c = card("Recently edited", { action: () => navigate("notes"), actionLabel: "All notes" });
    if (!recent.length) c.append(empty("Your latest notes and shortcuts will show up here."));
    else c.append(foldedList(recent));
    return c;
  }

  function healthCard() {
    const c = card("Connections", { action: () => navigate("connections"), actionLabel: "Details" });
    if (!firebaseMode) { c.append(empty("Connections are available in the synced desktop.")); return c; }
    if (!health) { c.append(empty("Checking…")); return c; }
    if (health.error) { c.append(empty("Couldn't check connections. " + health.error)); return c; }
    const pills = el("div", "home-pills"), tones = [], problems = [];
    const pill = (label, tone, detail) => { tones.push(tone); if (tone === "bad" || tone === "warn") problems.push(label); const p = el("span", "home-pill"); p.dataset.tone = tone; p.title = detail ?? ""; p.append(el("span", "home-pill-dot"), el("span", "", label)); pills.append(p); };
    const hub = health.hub;
    pill("Laptop hub", !hub ? "off" : hub.state === "running" && hub.online !== false ? "ok" : hub.state === "paused" ? "warn" : "bad");
    const sys = health.systemReport?.latest;
    pill(sys ? `Laptop · CPU ${Math.round(sys.cpuPercent)}%` : "Laptop", !sys ? "off" : (Date.now() - Date.parse(sys.receivedAt)) / 1000 < 90 ? "ok" : "warn");
    for (const s of health.sources ?? []) if (s.id !== "system") pill(s.name, s.status === "available" ? (s.stale ? "warn" : "ok") : s.status === "not-reported" ? "off" : s.status === "authorization-required" ? "warn" : "bad", s.notice);
    if (health.icloud) pill("iCloud", health.icloud.connected ? "ok" : "off");
    // One line says how things are; the individual connections are a tap away.
    const bad = tones.filter((t) => t === "bad" || t === "warn").length, ok = tones.filter((t) => t === "ok").length;
    const box = el("details", "home-health"), sum = el("summary", "home-health-sum");
    const dot = el("span", "home-pill-dot"); dot.dataset.tone = bad ? "warn" : ok ? "ok" : "off";
    sum.append(dot, el("span", "", bad ? `${problems.slice(0, 2).join(", ")}${problems.length > 2 ? ` +${problems.length - 2}` : ""} need${bad === 1 ? "s" : ""} attention` : ok ? "All connected" : "Not connected yet"), el("small", "", `${tones.length} sources`));
    box.append(sum, pills);
    c.append(box);
    return c;
  }

  function toolsCard() {
    const tools = getTools();
    const byView = Object.fromEntries(tools.map((t) => [t.view, t]));
    const favs = FAVORITES.map((v) => byView[v]).filter(Boolean);
    const c = card("Your tools", { action: () => navigate("tools"), actionLabel: "All tools" });
    const grid = el("div", "home-tools");
    for (const t of favs) {
      const b = el("button", "home-tool");
      b.type = "button"; b.dataset.view = t.view;
      const m = el("span", "home-tool-icon"); m.innerHTML = icon(t.icon);
      b.append(m, el("span", "", t.name));
      grid.append(b);
    }
    c.append(grid);
    return c;
  }

  function paint() {
    if (!root) return;
    const items = getItems().filter((i) => !i.archived);
    const grid = el("div", "home-grid");
    const today = todayCard(); today.classList.add("home-card-tall");
    grid.append(today, healthCard(), toolsCard(), pinnedCard(items), recentCard(items));
    root.replaceChildren(header(), quickActions(), grid);
  }

  async function refreshData() {
    if (!firebaseMode) return;
    const generation = epoch, now = Date.now();
    const jobs = [];
    if (now - planAt > 60000) {
      planAt = now;
      jobs.push(api("/api/organizer").then((r) => { syncReminderSchedule(r?.reminders ?? []).catch(() => {}); if (generation === epoch) { plan = r; planError = null; } }).catch((e) => { if (generation === epoch) planError = e.message; }));
    }
    if (now - healthAt > 60000) {
      healthAt = now;
      jobs.push(Promise.allSettled([api("/api/data-hub?args=" + encodeURIComponent(JSON.stringify({ includeSystemReport: true }))), api("/api/icloud")]).then(([hubR, icloudR]) => {
        if (generation !== epoch) return;
        health = hubR.status === "fulfilled" ? { ...hubR.value, icloud: icloudR.status === "fulfilled" ? icloudR.value : null } : { error: hubR.reason?.message ?? "Unavailable." };
      }));
    }
    if (jobs.length) { await Promise.allSettled(jobs); if (generation === epoch) paint(); }
  }

  return {
    render() { paint(); refreshData(); },
    lock() { epoch++; plan = null; planError = null; planAt = 0; health = null; healthAt = 0; root?.replaceChildren(); },
  };
}
