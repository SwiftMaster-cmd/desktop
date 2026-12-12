// People tab: a live chat between real people (the owner and members with a book), with online/typing status.
// Approvals written here ("approve T-3f9a21") are applied as the writer and answered by a system message; "@ai …"
// brings in the Local model. Same surface interface as an AI chat so the dock and router treat it like any tab.
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" }); };

// Options: base = API prefix (the public guest page uses "/door/api/chat"); rooms = show the owner's room bar
// (members + guests from the public door, and visitors waiting at the door with a "Let in" button).
export function mountPeopleChat({ root, toast, base = "/local/people", rooms = true, emptyText = "Say hi. Approvals like “approve T-3f9a21” and “@ai …” questions work here too." }) {
  let room = null; const q = () => (room ? `?room=${encodeURIComponent(room)}` : "");
  let me = null, names = {}, messages = [], presence = {}, es = null, active = false, typingSent = 0, retry = null;
  root.classList.add("pc");
  const head = el("header", "pc-head"), who = el("strong", "pc-who", "People"), status = el("span", "pc-status", "connecting…");
  head.append(who, status);
  const log = el("div", "pc-log"); log.setAttribute("role", "log"); log.setAttribute("aria-live", "polite");
  const form = el("form", "pc-compose"), input = el("textarea", "pc-input"), send = el("button", "pc-send", "↑");
  input.rows = 1; input.placeholder = "Message"; input.setAttribute("aria-label", "Message"); send.type = "submit"; send.setAttribute("aria-label", "Send");
  form.append(input, send);
  const bar = el("nav", "pc-rooms"); bar.hidden = true;
  root.replaceChildren(bar, head, log, form);
  let roomList = [], waiting = [], levelUps = [];
  async function paintRooms() {
    if (!rooms) return;
    try {
      const [g, w] = await Promise.all([fetch("/local/door/guests", { cache: "no-store" }), fetch("/local/door/pending", { cache: "no-store" })]);
      if (!g.ok) return; roomList = (await g.json()).guests; const wj = w.ok ? await w.json() : {}; waiting = (wj.pending ?? []).filter((k) => !k.approved); levelUps = wj.levelUps ?? [];
    } catch { return; }
    bar.hidden = !roomList.length && !waiting.length && !levelUps.length;
    const lvl = (u) => { const b = el("button", "pc-room pc-knock", `Level up ${u.name}`); b.type = "button"; b.onclick = async () => { b.disabled = true; const r = await post("/local/door/level", { id: u.id }); if (!r.ok) toast?.((await r.json()).error); paintRooms(); }; return b; };
    const chip = (label, id) => { const b = el("button", "pc-room", label); b.type = "button"; if ((id ?? null) === room) b.setAttribute("aria-current", "true"); b.onclick = () => switchRoom(id ?? null); return b; };
    const knock = (k) => { const b = el("button", "pc-room pc-knock", `Let ${k.code} in`); b.type = "button"; b.onclick = async () => { b.disabled = true; const r = await post("/local/door/approve", { code: k.code }); if (!r.ok) toast?.((await r.json()).error); paintRooms(); }; return b; };
    bar.replaceChildren(...waiting.map(knock), ...levelUps.map(lvl), ...(roomList.length ? [chip("Members"), ...roomList.map((g) => chip(g.name, g.id))] : []));
  }
  function switchRoom(id) { if (id === room) return; room = id; me = null; messages = []; es?.close(); es = null; log.replaceChildren(); load(); paintRooms(); }

  const BOTS = ["system", "ai", "claude", "codex"];
  const others = () => Object.keys(names).filter((k) => k !== me && !BOTS.includes(k));
  function paintStatus() {
    const o = others()[0]; if (!o) { who.textContent = "People"; status.textContent = ""; return; }
    const p = presence[o]; who.textContent = names[o] ?? o;
    status.textContent = p?.typing ? "typing…" : p?.online ? "online" : p?.lastSeen ? `last seen ${ago(p.lastSeen)}` : "offline";
    status.dataset.state = p?.online ? "on" : "off";
  }
  function bubble(m) {
    const row = el("div", "pc-row pc-" + (m.from === me ? "me" : m.from === "system" ? "system" : BOTS.includes(m.from) ? "ai" : "them"));
    if (m.from !== me && m.from !== "system") row.append(el("span", "pc-name", m.from === "ai" ? "Local AI" : m.name));
    const b = el("div", "pc-bubble", m.text); b.title = time(m.at);
    row.append(b, el("span", "pc-time", time(m.at)));
    return row;
  }
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  function add(m) { if (messages.some((x) => x.id === m.id)) return; messages.push(m); const follow = nearBottom() || m.from === me; log.append(bubble(m)); if (follow) log.scrollTop = log.scrollHeight; }
  function paintAll() { log.replaceChildren(...(messages.length ? messages.map(bubble) : [el("p", "pc-empty", emptyText)])); log.scrollTop = log.scrollHeight; paintStatus(); }

  async function load() {
    try {
      const r = await fetch(`${base}/history${q()}`, { cache: "no-store" }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "unavailable");
      const d = await r.json(); me = d.me; names = d.names; messages = d.messages; presence = d.presence; paintAll(); connect();
    } catch (e) { status.textContent = "can't connect · " + e.message; clearTimeout(retry); retry = setTimeout(load, 10_000); }
  }
  function connect() {
    es?.close(); es = new EventSource(`${base}/stream${q()}`);
    es.onmessage = (e) => { const ev = JSON.parse(e.data); if (ev.type === "message") { add(ev.message); if (ev.message.from !== me && document.hidden) toast?.(`${ev.message.name}: ${ev.message.text.slice(0, 60)}`); } if (ev.type === "presence") { presence = ev.presence; paintStatus(); } };
    es.onerror = () => { status.textContent = "reconnecting…"; };
  }
  input.addEventListener("input", () => {
    input.style.height = "auto"; input.style.height = Math.min(140, input.scrollHeight) + "px";
    if (Date.now() - typingSent > 3000 && input.value.trim()) { typingSent = Date.now(); post(`${base}/presence${q()}`, { typing: true }).catch(() => {}); }
  });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer:fine)").matches) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); const text = input.value.trim(); if (!text) return;
    input.value = ""; input.style.height = "auto"; send.disabled = true;
    try { const r = await post(`${base}/send${q()}`, { text }); const d = await r.json(); if (!r.ok) throw new Error(d.error); add(d.message); }
    catch (err) { input.value = text; toast?.("Didn't send: " + err.message); }
    finally { send.disabled = false; input.focus(); }
  });
  setInterval(() => { if (active && me) paintStatus(); }, 30_000);
  setInterval(() => { if (active) paintRooms(); }, 8000);

  return {
    send(text) { input.value = text; form.requestSubmit(); },
    show() { root.hidden = false; root.style.display = "flex"; active = true; paintRooms(); if (!me) load(); else if (!es || es.readyState === 2) connect(); setTimeout(() => (log.scrollTop = log.scrollHeight), 0); },
    hide() { active = false; root.hidden = true; root.style.display = "none"; },
    isWorking: () => false,
    hasPendingInput: () => !!input.value.trim(),
    currentTab: () => "people",
    pagerInfo: () => ({ n: 0, at: -1 }),
    page() {}, openPanel() {},
    status: () => ({ working: false, label: "", since: null, steps: 0, title: names[others()[0]] ?? "People" }),
    lock() { es?.close(); es = null; clearTimeout(retry); me = null; messages = []; log.replaceChildren(); root.hidden = true; root.style.display = "none"; },
  };
}
