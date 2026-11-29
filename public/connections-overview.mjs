// Connections overview: one tile per connection with a consistent status badge,
// last-update time and a jump to its detailed section below.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

const ago = (value) => {
  if (!value) return null;
  const s = Math.max(0, Math.round((Date.now() - Date.parse(value)) / 1000));
  if (!Number.isFinite(s)) return null;
  if (s < 45) return "just now";
  if (s < 90) return "1 min ago";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const ICONS = {
  cloud: "M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 9.2 4.5 4.5 0 0 0 7 18Z",
  hub: "M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6",
  monitor: "M3 5h18v11H3zM8 20h8M12 16v4",
  wallet: "M3 7h15a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H3zM3 7l12-3v3M16 13.5h2",
  image: "M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v5M16 3v5",
  spark: "M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z",
  note: "M5 4h14v16H5zM9 9h6M9 13h6M9 17h3",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
};
function svgIcon(name) {
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "22"); svg.setAttribute("height", "22");
  for (const [k, v] of Object.entries({ fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(k, v);
  path.setAttribute("d", ICONS[name] ?? ICONS.spark); svg.append(path); return svg;
}

// tone: ok | warn | bad | off | wait
const LABEL = { ok: "Connected", warn: "Attention", bad: "Problem", off: "Not connected", wait: "Checking" };

const DEFS = [
  { id: "firebase", name: "Firebase sync", icon: "cloud", group: "core", target: "#laptop-data-hub", blurb: "Private account storage for every device" },
  { id: "hub", name: "Laptop data hub", icon: "hub", group: "core", target: "#laptop-data-hub", blurb: "Source host running on this laptop" },
  { id: "system", name: "Laptop system", icon: "monitor", group: "core", target: "#connections-system", blurb: "CPU, memory, storage and battery reports" },
  { id: "onepay", name: "OnePay", icon: "wallet", group: "sources", target: "#laptop-data-hub", blurb: "Accounts and spending summaries" },
  { id: "immich", name: "Immich Photos", icon: "image", group: "sources", target: "#laptop-data-hub", blurb: "Photo library on this laptop" },
  { id: "icloud", name: "iCloud Calendar & Contacts", icon: "calendar", group: "sources", target: "#connections-icloud", blurb: "Direct Apple access from this site" },
  { id: "chatgpt", name: "ChatGPT", icon: "spark", group: "sources", target: null, view: "settings", blurb: "Notes, contacts and Harvest in ChatGPT" },
  { id: "apple-bridge", name: "Apple Notes & Reminders", icon: "note", group: "later", blurb: "Needs an iPhone bridge", fixed: { tone: "off", text: "Not set up", detail: "Requires a separate iPhone bridge." } },
  { id: "notifications", name: "Background notifications", icon: "bell", group: "later", blurb: "Alerts when the site is closed", fixed: { tone: "off", text: "Not available", detail: "Not implemented yet." } },
];

function sourceStatus(source, hub) {
  if (!source) return { tone: "off", text: "Not reported", detail: "Waiting for the laptop hub." };
  const when = ago(source.lastSuccessAt);
  const base = { when, detail: source.notice ?? null };
  if (source.refreshRequest) return { ...base, tone: "wait", text: "Refreshing", detail: "Refresh requested from the laptop." };
  if (hub && hub.state === "paused") return { ...base, tone: "warn", text: "Paused", detail: "The laptop hub is paused." };
  switch (source.status) {
    case "available":
      return source.stale ? { ...base, tone: "warn", text: "Stale", detail: source.notice ?? "No fresh data recently." } : { ...base, tone: "ok", text: "Connected" };
    case "authorization-required":
      return { ...base, tone: "warn", text: "Sign-in needed", detail: source.notice ?? "Sign in from the laptop control panel." };
    case "disconnected":
      return { ...base, tone: "off", text: "Disconnected" };
    case "not-reported":
      return { ...base, tone: "off", text: "Not reported", detail: source.notice ?? "Waiting for the first report." };
    case "failed": case "unavailable": case "error":
      return { ...base, tone: "bad", text: "Failing", detail: source.notice ?? "The last refresh failed." };
    default:
      return { ...base, tone: source.stale ? "warn" : "ok", text: String(source.status).replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase()) };
  }
}

export function mountConnectionsOverview({ api, onRefreshAll, navigate }) {
  const root = document.querySelector("#connections-overview");
  const state = Object.fromEntries(DEFS.map((d) => [d.id, d.fixed ?? { tone: "wait", text: "Checking…" }]));
  let checkedAt = null, epoch = 0, refreshing = false;

  const summary = el("div", "conn-summary");
  const summaryText = el("div", "conn-summary-text");
  const headline = el("h2", "", "Checking connections…");
  const sub = el("p", "muted", "");
  summaryText.append(headline, sub);
  const meter = el("div", "conn-meter");
  meter.setAttribute("aria-hidden", "true");
  const refresh = el("button", "button secondary", "Refresh all");
  refresh.type = "button";
  summary.append(summaryText, meter, refresh);
  const groups = { core: el("div", "conn-grid"), sources: el("div", "conn-grid"), later: el("div", "conn-grid conn-grid-later") };
  const groupTitle = (t) => el("h3", "conn-group-title", t);
  root.replaceChildren(summary, groupTitle("Your desktop"), groups.core, groupTitle("Accounts & sources"), groups.sources, groupTitle("Not set up yet"), groups.later);

  const tiles = {};
  for (const def of DEFS) {
    const tile = el(def.target || def.view ? "button" : "div", "conn-tile");
    if (tile.tagName === "BUTTON") {
      tile.type = "button";
      tile.onclick = () => {
        if (def.view) return navigate?.(def.view);
        const target = document.querySelector(def.target);
        target?.scrollIntoView({ behavior: "smooth", block: "start" });
        target?.classList.add("conn-flash");
        setTimeout(() => target?.classList.remove("conn-flash"), 1200);
      };
    }
    const icon = el("span", "conn-icon");
    icon.append(svgIcon(def.icon));
    icon.setAttribute("aria-hidden", "true");
    const body = el("div", "conn-body");
    const name = el("strong", "conn-name", def.name);
    const badge = el("span", "conn-badge");
    const detail = el("span", "conn-detail");
    const when = el("span", "conn-when");
    const top = el("div", "conn-top");
    top.append(name, badge);
    body.append(top, detail, when);
    tile.append(icon, body);
    groups[def.group].append(tile);
    tiles[def.id] = { tile, badge, detail, when, def };
  }

  function paint() {
    let ok = 0, attention = 0, total = 0;
    const order = [];
    for (const def of DEFS) {
      const s = state[def.id], t = tiles[def.id];
      t.tile.dataset.tone = s.tone;
      t.badge.textContent = s.text ?? LABEL[s.tone];
      t.detail.textContent = s.detail ?? def.blurb;
      t.when.textContent = s.when ? `Updated ${s.when}` : "";
      t.when.hidden = !s.when;
      t.tile.setAttribute("aria-label", `${def.name}: ${s.text ?? LABEL[s.tone]}. ${s.detail ?? def.blurb}`);
      if (def.group === "later") continue;
      total++;
      if (s.tone === "ok") ok++;
      if (s.tone === "warn" || s.tone === "bad") attention++;
      order.push(s.tone);
    }
    meter.replaceChildren(...order.map((tone) => { const seg = el("span", "conn-meter-seg"); seg.dataset.tone = tone; return seg; }));
    const checking = order.includes("wait") && !checkedAt;
    headline.textContent = checking ? "Checking connections…" : attention ? `${attention} need${attention === 1 ? "s" : ""} attention` : ok === total ? "Everything is connected" : `${ok} of ${total} connected`;
    summary.dataset.tone = checking ? "wait" : attention ? (order.includes("bad") ? "bad" : "warn") : "ok";
    sub.textContent = `${ok} of ${total} connected${checkedAt ? ` · Checked ${new Date(checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}`;
  }

  const set = (id, value) => { state[id] = value; checkedAt = Date.now(); paint(); };

  async function loadChatGPT() {
    const generation = epoch;
    try {
      const response = await fetch("/api/chatgpt-link", { cache: "no-store" });
      const result = await response.json();
      if (generation !== epoch) return;
      if (!response.ok) throw new Error(result.error ?? "Could not check ChatGPT.");
      set("chatgpt", result.linked
        ? { tone: result.ready === false ? "warn" : "ok", text: result.ready === false ? "Finish linking" : "Linked", detail: result.message }
        : { tone: "off", text: "Not linked", detail: "Link your account in Settings → ChatGPT connection." });
    } catch (e) {
      if (generation === epoch) set("chatgpt", { tone: "bad", text: "Check failed", detail: e.message });
    }
  }

  refresh.onclick = async () => {
    if (refreshing) return;
    refreshing = true; refresh.disabled = true; refresh.textContent = "Refreshing…";
    try { await Promise.allSettled([onRefreshAll?.(), loadChatGPT()]); }
    finally { refreshing = false; refresh.disabled = false; refresh.textContent = "Refresh all"; }
  };

  // Keep "Updated x min ago" labels current without refetching.
  setInterval(() => { if (!root.closest("[hidden]")) paint(); }, 30000);
  paint();

  return {
    activate() { loadChatGPT(); },
    hub(result) {
      const hub = result.hub;
      set("firebase", { tone: "ok", text: "Synced", detail: "Signed in · private Firebase account", when: "just now" });
      if (!hub) set("hub", { tone: "off", text: "Not enrolled", detail: "Start the laptop data hub to report sources." });
      else if (hub.state === "paused" || hub.runtimeState === "paused") set("hub", { tone: "warn", text: "Paused", detail: "Resume it from the laptop control panel.", when: ago(hub.lastSeenAt) });
      else if (hub.state === "running" && hub.online !== false) set("hub", { tone: "ok", text: "Online", detail: "Reporting from this laptop", when: ago(hub.lastSeenAt) });
      else set("hub", { tone: "bad", text: "Offline", detail: "Laptop or hub stopped. Saved data may be stale.", when: ago(hub.lastSeenAt) });
      for (const id of ["onepay", "immich"]) set(id, sourceStatus(result.sources?.find((s) => s.id === id), hub));
    },
    hubError(message) {
      const firebaseDown = /firebase/i.test(message ?? "");
      set("firebase", firebaseDown ? { tone: "bad", text: "Unavailable", detail: message } : { tone: "warn", text: "Unknown", detail: "Could not confirm sync." });
      for (const id of ["hub", "onepay", "immich"]) set(id, { tone: "bad", text: "Check failed", detail: message ?? "Could not reach the data hub." });
    },
    system(latest, origin) {
      if (!latest) return set("system", { tone: "off", text: "No reports", detail: "Waiting for the first report from this laptop." });
      const age = (Date.now() - Date.parse(latest.receivedAt)) / 1000;
      const cpu = Number.isFinite(latest.cpuPercent) ? `CPU ${latest.cpuPercent.toFixed(0)}%` : null;
      const mem = latest.memoryTotal ? `Memory ${Math.round(latest.memoryUsed / latest.memoryTotal * 100)}%` : null;
      set("system", age < 90
        ? { tone: "ok", text: "Live", detail: [cpu, mem].filter(Boolean).join(" · ") || origin, when: ago(latest.receivedAt) }
        : { tone: "warn", text: "Stale", detail: "Laptop offline or reporter stopped.", when: ago(latest.receivedAt) });
    },
    systemError(message) { set("system", { tone: "bad", text: "Check failed", detail: message }); },
    icloud(result) {
      if (result.error) return set("icloud", { tone: "bad", text: "Check failed", detail: result.error });
      set("icloud", result.connected
        ? { tone: "ok", text: "Connected", detail: "Calendar & Contacts · editing enabled", when: ago(result.verifiedAt ?? result.checkedAt) }
        : { tone: "off", text: "Not connected", detail: "Add an app-specific password below." });
    },
    lock() {
      epoch++; checkedAt = null;
      for (const def of DEFS) state[def.id] = def.fixed ?? { tone: "wait", text: "Checking…" };
      paint();
    },
  };
}
