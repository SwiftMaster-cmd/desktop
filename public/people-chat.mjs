import { mountPeopleRich, peopleAgentMarkup } from "./people-rich.mjs";
import { createGiphyClient, GIPHY_ATTRIBUTION_URL } from "./people-giphy.mjs";
import { createChatGestures, REACTIONS as SHARED_REACTIONS } from "./chat-gestures.mjs";

// People tab: a live chat between real people (the owner and members with a book), with online/typing status.
// Approvals written here ("approve T-3f9a21") are applied as the writer and answered by a system message; "@ai …"
// brings in the Local model. Same surface interface as an AI chat so the dock and router treat it like any tab.
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" }); };

// Kalshi note → plain sentence. Only won/lost carry color; everything else is neutral.
const COINS = { BTC: "Bitcoin", ETH: "Ethereum", SOL: "Solana", XRP: "XRP", DOGE: "Dogecoin", BNB: "BNB", ZEC: "Zcash", NEAR: "NEAR", ADA: "Cardano", LTC: "Litecoin" };
const LEAGUES = { NCAAF: "College football", FTOTAL: "College football", F: "Football", NFL: "NFL", NBA: "NBA", NCAAMB: "College basketball", NCAAB: "College basketball", NHL: "NHL", MLB: "MLB", EPL: "Premier League", UCL: "Champions League" };
const TICKER = /(?:\bKX|…|\.\.\.)[A-Z0-9]+-[A-Z0-9]+(?:-[A-Z0-9.]+)?/g;
const money = (v) => { const n = Number(String(v).replace(/[^\d.]/g, "")); return Number.isFinite(n) ? "$" + n.toLocaleString("en-US", { maximumFractionDigits: n % 1 > 0.98 || n % 1 < 0.02 ? 0 : 2 }) : v; };
// Readable market name: the public title when the server attached it, else a decoded ticker.
export function marketName(ticker, markets) {
  const m = markets?.[ticker];
  if (m?.title) {
    const coin = /^(.+?) price\b/i.exec(m.title)?.[1];
    if (coin && m.sub) return `${coin} ${m.sub}`;
    const t = m.title.replace(/\?$/, "");
    return m.sub && !t.toLowerCase().includes(m.sub.toLowerCase()) ? `${t} · ${m.sub}` : t;
  }
  const sp = /^(?:KX|…|\.\.\.)?([A-Z]*?)(TOTAL|SPREAD|GAME|ML)-\d{2}[A-Z]{3}\d{2}[A-Z]*-?([A-Z0-9.]*)$/.exec(String(ticker));
  if (sp) { const lg = LEAGUES[sp[1]] ?? LEAGUES[Object.keys(LEAGUES).find((k) => sp[1].endsWith(k))] ?? "Game"; return sp[2] === "TOTAL" ? `${lg} total ${sp[3] ? "over " + sp[3] : "points"}` : sp[2] === "SPREAD" ? `${lg} spread${sp[3] ? " " + sp[3] : ""}` : `${lg} winner${sp[3] ? " " + sp[3] : ""}`; }
  const p = /^(?:KX|…|\.\.\.)([A-Z]+?)(15M)?D?-\d{2}[A-Z]{3}\d{2,6}[A-Z]*-?([A-Z0-9.]*)$/.exec(String(ticker));
  if (!p) return String(ticker);
  const [, code, quick, rest] = p, coin = COINS[code];
  if (quick) return `${coin ?? code} 15-min`;
  if (coin && /^T\d/.test(rest)) return `${coin} ${money(Math.round(Number(rest.slice(1))))} or above`;
  if (coin && /^B\d/.test(rest)) return `${coin} near ${money(rest.slice(1))}`;
  return coin ? `${coin} ${rest}`.trim() : `${code}${rest && !/^\d+$/.test(rest) ? " " + rest : ""}`;
}
const firstSentence = (s) => { s = String(s).trim(); const m = /^(.{20,160}?[.;])(\s|$)/.exec(s); return m ? m[1].replace(/;$/, ".") : s.length > 160 ? s.slice(0, 157) + "…" : s; };
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const REASONS = [[/daily cap \$([\d.]+)/i, (m) => `over today\'s $${m[1]} cap`], [/all bets together|over \d+% of/i, "over its share of the account"], [/rate limit/i, "Kalshi was busy"], [/price moved/i, "price moved"], [/no room|cap/i, "no room left today"], [/cash/i, "not enough cash"]];
const why = (r) => { for (const [re, out] of REASONS) { const m = re.exec(r); if (m) return typeof out === "function" ? out(m) : out; } return String(r).replace(/\.$/, ""); };
function betPart(part, nm) {
  part = part.trim();
  let m = /^(YES|NO) ((?:KX|…|\.\.\.)\S+) ([\d.]+)@(\d+)¢/.exec(part);
  if (m) return { kind: "buy", text: `Bought ${m[3]} ${m[1]} on ${nm(m[2])} at ${m[4]}¢` };
  if ((m = /^unfilled ((?:KX|…|\.\.\.)\S+) @(\d+)¢\s*\(([^)]*)\)/.exec(part))) return { kind: "skip", text: `Order on ${nm(m[1])} at ${m[2]}¢ didn't fill (${why(m[3])}), trying again` };
  if ((m = /^skipped ((?:KX|…|\.\.\.)\S+)\s*\(([^)]*)\)/.exec(part))) return { kind: "skip", text: `Skipped ${nm(m[1])} (${why(m[2])})` };
  return { kind: "info", text: part.replace(TICKER, (t) => nm(t)) };
}
// → { kind, text, lines? } kind ∈ won|lost|buy|sell|skip|pass|alert|watch|info
export function humanTrade(raw, markets) {
  const nm = (t) => marketName(t, markets);
  let t = String(raw ?? "").replace(/^[a-z]{2,20}:\s*/i, "").replace(/^[🎯🔍]\s*/u, "").trim();
  const who = /^(Claude|Antigravity|Grok|Codex)\b/.exec(t)?.[1];
  t = t.replace(/^(?:(?:Claude|Antigravity)\s*·\s*)?Kalshi(?: hunt)?\s*[—:-]\s*/i, "");
  let m;
  if ((m = /^(Won|Lost): ((?:KX|…|\.\.\.)\S+) (YES|NO) ([\d.]+) · cost (\$[\d.]+) → (\$[\d.]+) \(([+-]\$[\d.]+)\)/.exec(t))) return { kind: m[1].toLowerCase(), text: `${m[1]} ${m[7]} on ${nm(m[2])}`, lines: [`${m[4]} ${m[3]} · paid ${m[5]}, paid out ${m[6]}`] };
  if ((m = /^Filled: (buy|sell) ([\d.]+) (YES|NO) ((?:KX|…|\.\.\.)\S+) @ (\d+)¢/.exec(t))) return { kind: m[1], text: `${m[1] === "buy" ? "Bought" : "Sold"} ${m[2]} ${m[3]} on ${nm(m[4])} at ${m[5]}¢`, lines: [`${m[1] === "buy" ? "Cost" : "Got"} about $${((Number(m[2]) * Number(m[5])) / 100).toFixed(2)}`] };
  if ((m = /^((?:KX|…|\.\.\.)\S+) closes in (\d+) min/.exec(t))) return { kind: "alert", text: `${nm(m[1])} closes in ${m[2]} min` };
  if ((m = /^((?:KX|…|\.\.\.)\S+) is now determined \(result (\w+)\)/.exec(t))) return { kind: "info", text: `${nm(m[1])} settled ${m[2].toUpperCase()}` };
  if ((m = /^Auto (stop-loss|take-profit): sold ([\d.]+)(?:\/[\d.]+)? (YES|NO) ((?:KX|…|\.\.\.)\S+) @ (\d+)¢(?: \(avg (\d+)¢\))?/i.exec(t))) return { kind: /stop/i.test(m[1]) ? "lost" : "won", text: `${/stop/i.test(m[1]) ? "Stop-loss" : "Take-profit"} sold ${m[2]} ${m[3]} on ${nm(m[4])} at ${m[5]}¢${m[6] ? ` (bought at ${m[6]}¢)` : ""}` };
  if ((m = /^📈 Auto rule [\w-]+: (.*)/u.exec(t))) return { kind: "info", text: m[1].replace(/\.$/, "") };
  if ((m = /^((?:KX|…|\.\.\.)\S+) is now closed/.exec(t))) return { kind: "info", text: `${nm(m[1])} closed, waiting for the result` };
  if ((m = /^Stop hit on ((?:KX|…|\.\.\.)\S+)[^:]*: (YES|NO) (\d+)¢ vs avg (\d+)¢/.exec(t))) return { kind: "alert", text: `Stop-loss on ${nm(m[1])}: ${m[2]} fell to ${m[3]}¢ (bought at ${m[4]}¢)`, lines: [t.split(" — ")[1] ?? ""].filter(Boolean) };
  if ((m = /^(\w+) on watch — (HELD|ACTED): ([\s\S]*)/.exec(t))) return { kind: "watch", text: `${m[1]} ${m[2] === "HELD" ? "is holding" : "acted"}: ${firstSentence(m[3].replace(TICKER, (x) => nm(x)))}` };
  // Hunter run: optional "lane: " sections, each BET or PASS.
  const sections = t.split(/\s·\s(?=(?:crypto|sports|[a-z]+): (?:BET|PASS):)/).map((s) => s.trim());
  if (sections.some((s) => /^(?:[a-z]+: )?(?:BET|PASS):/.test(s))) {
    const parts = [];
    for (const s of sections) {
      const sm = /^(?:([a-z]+): )?(BET|PASS):\s*([\s\S]*)/.exec(s); if (!sm) continue;
      if (sm[2] === "PASS") parts.push({ kind: "pass", text: `No bet${sm[1] ? " in " + sm[1] : ""}: ${lower(firstSentence(sm[3].replace(TICKER, (x) => nm(x))))}` });
      else for (const p of sm[3].split(/\s·\s/)) parts.push(betPart(p, nm));
    }
    const lead = parts.find((p) => p.kind === "buy") ?? parts.find((p) => p.kind === "skip") ?? parts[0];
    return { kind: lead.kind, text: lead.text + (parts.length > 1 ? ` (+${parts.length - 1} more)` : ""), lines: parts.length > 1 ? parts.map((p) => p.text) : [] };
  }
  return { kind: who ? "watch" : "info", text: firstSentence(t.replace(TICKER, (x) => nm(x))) };
}
export const tradeKind = (t) => humanTrade(t).kind;
export function peoplePromptWithFiles(text, paths) {
  if (!paths.length) return text;
  const prompt = text || "Take a look at the attached file(s).";
  const mention = /^@(codex|claude|ai|grok)(?=[!\s:,.?]|$)/i.test(prompt) ? "" : "@codex ";
  return `${mention}${prompt}\n\nAttached files (on this laptop):\n${paths.map((path) => "- " + path).join("\n")}`;
}

const messageAt = (m) => { const t = Date.parse(m?.at); return Number.isFinite(t) ? t : 0; };
const messageStamp = (m) => JSON.stringify([m?.text, m?.reactions, m?.reactionVersion, m?.gif ?? null, m?.replyTo ?? null, m?.reply ?? null]);

// History is the newest 200 messages, not a delta. A catch-up adds what arrived while the phone was asleep,
// keeps a message the live stream already showed when this snapshot is older, and drops a message only when
// the window has scrolled past it.
export function syncRoomMessages(current, incoming) {
  const cur = Array.isArray(current) ? current.filter((m) => m && typeof m.id === "string") : [];
  const next = (Array.isArray(incoming) ? incoming : []).filter((m) => m && typeof m.id === "string");
  const ids = new Set(next.map((m) => m.id));
  const newest = next.reduce((n, m) => Math.max(n, messageAt(m)), 0);
  const pending = cur.filter((m) => !ids.has(m.id) && messageAt(m) >= newest);
  const merged = next.concat(pending);
  if (merged.length === cur.length && merged.every((m, i) => m.id === cur[i].id && messageStamp(m) === messageStamp(cur[i]))) {
    return { action: "none", messages: cur, appended: [], updated: [] };
  }
  const prefix = cur.length > 0 && merged.length >= cur.length && cur.every((m, i) => m.id === merged[i].id);
  if (prefix) {
    const updated = [];
    const messages = merged.map((m, i) => {
      if (i < cur.length && messageStamp(m) === messageStamp(cur[i])) return cur[i];
      if (i < cur.length) updated.push(m);
      return m;
    });
    return { action: "append", messages, appended: merged.slice(cur.length), updated };
  }
  return { action: "replace", messages: merged, appended: [], updated: [] };
}

export function createPeopleStoreClient({ base = "/local/people", accessEpoch, ownerEpoch = accessEpoch, request = (...args) => fetch(...args) }) {
  const queues = new Map();
  return ({ message, room, op, ns, key, value }) => {
    const epoch = ownerEpoch(), namespace = JSON.stringify([room, ns]);
    const current = () => { if (epoch == null || ownerEpoch() !== epoch) throw new Error("Agent view storage is unavailable in this room."); };
    const perform = async () => {
      current(); const query = new URLSearchParams({ message }); if (room) query.set("room", room);
      const endpoint = `${base}/view-store?${query}`; query.set("ns", ns); const readEndpoint = `${base}/view-store?${query}`;
      const response = await request(readEndpoint, { cache: "no-store" }), latest = await response.json();
      current(); if (!response.ok) throw new Error(latest.error ?? "Storage unavailable");
      if (op === "get") return latest.data ?? {};
      const write = await request(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ns, op, key, value, version: latest.version }) }), saved = await write.json();
      if (write.status === 409) { await request(readEndpoint, { cache: "no-store" }); throw new Error("The saved data changed. Try your action again."); }
      if (!write.ok) throw new Error(saved.error ?? "Save failed"); current(); return saved.data ?? {};
    };
    const task = (queues.get(namespace) ?? Promise.resolve()).catch(() => {}).then(perform);
    queues.set(namespace, task); task.finally(() => { if (queues.get(namespace) === task) queues.delete(namespace); }).catch(() => {}); return task;
  };
}

const ASK_LABEL = { claude: "Ask Claude", grok: "Ask Grok", codex: "Ask Codex", ai: "Ask Local AI" };

// Notes between two people, separate from the side chat. `epoch` drops a fetch from a room you already left.
function mountDm({ head, base, query, toast, epoch }) {
  const dm = el("button", "pc-dm", "DM"); dm.type = "button"; dm.hidden = true; dm.setAttribute("aria-expanded", "false"); dm.setAttribute("aria-label", "Private messages");
  const dot = el("i", "pc-dm-dot"); dot.hidden = true; dm.append(dot);
  const panel = el("section", "pc-dm-panel"); panel.hidden = true; panel.setAttribute("aria-label", "Private notes");
  let info = null, open = false, view = "list", threadId = null, ask = null, busy = false;
  const mailQuery = (extra) => { const params = new URLSearchParams(query().replace(/^\?/, "")); for (const [k, v] of Object.entries(extra ?? {})) if (v) params.set(k, v); const q = params.toString(); return q ? `?${q}` : ""; };
  const paintDot = (unread) => { const n = Number(unread) || 0; dot.hidden = n < 1; dm.setAttribute("aria-label", n ? `Private messages, ${n} unread` : "Private messages"); };
  const setOpen = (next) => {
    open = next; panel.hidden = !next; dm.setAttribute("aria-expanded", String(next));
    const root = panel.parentElement; if (!root) return;
    for (const node of root.children) {
      if (node === panel || node === head || node.classList.contains("pc-rooms")) continue;
      if (next) { if (!node.hidden) { node.dataset.dmHide = "1"; node.hidden = true; } }
      else if (node.dataset.dmHide) { node.hidden = false; delete node.dataset.dmHide; }
    }
  };
  async function call(path, body) {
    const response = await fetch(`${base}/mail${path}${mailQuery()}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Couldn't open notes");
    if (data.unread != null) paintDot(data.unread);
    return data;
  }
  const bar = (title, extra) => {
    const row = el("div", "pc-dm-bar"), heading = el("strong", "", title), close = el("button", "pc-dm-close", "Close");
    close.type = "button"; close.onclick = () => setOpen(false); row.append(heading, ...(extra ?? []), close); return row;
  };
  const asks = () => {
    const row = el("div", "pc-dm-asks");
    for (const id of info?.asks ?? []) {
      const button = el("button", "pc-dm-ask", ASK_LABEL[id] || id); button.type = "button";
      button.onclick = () => { ask = ask === id ? null : id; for (const node of row.children) node.setAttribute("aria-pressed", String(node === button && ask === id)); };
      row.append(button);
    }
    return row;
  };
  async function showList() {
    const stamp = epoch(); view = "list"; threadId = null;
    panel.replaceChildren(bar(`Notes${info?.with ? ` · ${info.with}` : ""}`), el("p", "pc-dm-status", "Opening…"));
    try {
      const data = await call("", null); if (!open || view !== "list" || stamp !== epoch()) return;
      const list = el("div", "pc-dm-list");
      if (!data.threads?.length) list.append(el("p", "pc-dm-empty", `No notes yet. Send ${info?.with || "them"} something short to open and answer.`));
      for (const thread of data.threads ?? []) {
        const button = el("button", "pc-dm-row"); button.type = "button"; if (thread.unread) button.classList.add("pc-dm-unread");
        button.append(el("strong", "", thread.subject || "Note"), el("span", "pc-dm-preview", thread.preview || ""), el("span", "pc-dm-meta", `${thread.name || ""} · ${ago(thread.at)}`));
        button.onclick = () => showThread(thread.id); list.append(button);
      }
      const fresh = el("button", "pc-dm-new", "New note"); fresh.type = "button"; fresh.onclick = () => showCompose();
      panel.replaceChildren(bar(`Notes${info?.with ? ` · ${info.with}` : ""}`, [fresh]), list);
    } catch (error) { if (stamp === epoch()) panel.replaceChildren(bar("Notes"), el("p", "pc-dm-status", error.message)); }
  }
  async function showThread(id, refresh = false) {
    const stamp = epoch(); view = "thread"; threadId = id;
    if (!refresh) panel.replaceChildren(bar("Note"), el("p", "pc-dm-status", "Opening…"));
    try {
      if (!refresh) await call("/read", { thread: id });
      const data = await fetch(`${base}/mail${mailQuery({ thread: id })}`, { cache: "no-store" }).then(async (response) => { const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(body.error || "Couldn't open that note"); return body; });
      if (!open || view !== "thread" || threadId !== id || stamp !== epoch()) return;
      if (data.unread != null) paintDot(data.unread);
      const list = el("div", "pc-dm-read");
      for (const message of data.messages ?? []) {
        const card = el("article", message.mine ? "pc-dm-card pc-dm-mine" : "pc-dm-card");
        card.append(el("span", "pc-dm-meta", `${message.name} · ${ago(message.at)}`), el("p", "pc-dm-body", message.body));
        list.append(card);
      }
      const reply = el("textarea", "pc-dm-input"); reply.rows = 3; reply.maxLength = 2000; reply.placeholder = "Reply"; reply.setAttribute("aria-label", "Reply");
      const send = el("button", "pc-dm-send", "Send"); send.type = "button";
      const back = el("button", "pc-dm-new", "Notes"); back.type = "button"; back.onclick = () => showList();
      send.onclick = async () => {
        const text = reply.value.trim(); if (!text || busy) return; busy = true; send.disabled = true;
        try { await call("", { thread: id, body: text, ...(ask ? { ask } : {}) }); ask = null; await showThread(id, true); }
        catch (error) { toast?.(error.message); }
        finally { busy = false; send.disabled = false; }
      };
      panel.replaceChildren(bar(data.thread?.subject || "Note", [back]), list, asks(), reply, send);
    } catch (error) { if (stamp === epoch()) panel.replaceChildren(bar("Note"), el("p", "pc-dm-status", error.message)); }
  }
  function showCompose() {
    view = "compose"; threadId = null; ask = null;
    const subject = el("input", "pc-dm-subject"); subject.maxLength = 80; subject.placeholder = "Subject"; subject.setAttribute("aria-label", "Subject");
    const body = el("textarea", "pc-dm-input"); body.rows = 5; body.maxLength = 2000; body.placeholder = `Write ${info?.with || "them"} a short note`; body.setAttribute("aria-label", "Note");
    const send = el("button", "pc-dm-send", "Send"); send.type = "button";
    const back = el("button", "pc-dm-new", "Notes"); back.type = "button"; back.onclick = () => showList();
    send.onclick = async () => {
      if (busy) return; busy = true; send.disabled = true;
      try { const saved = await call("", { subject: subject.value, body: body.value, ...(ask ? { ask } : {}) }); ask = null; await showThread(saved.thread.id, true); }
      catch (error) { toast?.(error.message); }
      finally { busy = false; send.disabled = false; }
    };
    panel.replaceChildren(bar("New note", [back]), subject, body, asks(), send);
    subject.focus();
  }
  dm.onclick = () => { if (open) return setOpen(false); setOpen(true); showList(); };
  return {
    panel, button: dm,
    setMail(mail) { info = mail || null; dm.hidden = !info; if (!info) return setOpen(false); paintDot(info.unread); dm.title = info.with ? `Notes with ${info.with}` : "Private messages"; },
    onEvent(event) { if (event.unread != null) paintDot(event.unread); if (!open || view === "compose") return; if (view === "thread" && threadId) showThread(threadId, true); else showList(); },
    lock() { info = null; ask = null; setOpen(false); dm.hidden = true; dot.hidden = true; panel.replaceChildren(); },
  };
}

// Options: base = API prefix (the public guest page uses "/door/api/chat"); rooms = show the owner's room bar
// (members + guests from the public door, and visitors waiting at the door with a "Let in" button).
export function mountPeopleChat({ root, toast, base = "/local/people", rooms = true, emptyText = "Say hi. Approvals like “approve T-3f9a21” and “@ai …” questions work here too." }) {
  // The owner's open room (Members, Gabe, a guest…) survives refreshes and updates.
  const ROOM_KEY = "pc.room:" + base, savedRoom = () => { try { return rooms ? localStorage.getItem(ROOM_KEY) || null : null; } catch { return null; } };
  let room = savedRoom(); const q = () => (room ? `?room=${encodeURIComponent(room)}` : "");
  let me = null, names = {}, messages = [], presence = {}, es = null, active = false, typingSent = 0, retry = null, generation = 0, running = null, runningSince = null, stopping = false, attachments = [], uploadController = null, sending = false, privateDraft = false, replyDraft = null, gifDraft = null, agentIds = [], activeAgent = null;
  let gifController = null, gifSearchTimer = null, gifRequest = 0, giphyClient = null, giphyBootstrap = null;
  const gifMedia = new Map(), gifResolving = new Set();
  const messageRows = new Map(), reactionBusy = new Set();
  const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉"];
  let permissions = { version: -1, pending: [], grants: [] };
  root.classList.add("pc");
  const head = el("header", "pc-head"), who = el("strong", "pc-who", "People"), status = el("span", "pc-status", "connecting…");
  head.append(who, status);
  const dm = mountDm({ head, base, query: () => q(), toast, epoch: () => generation });
  const work = el("span", "pc-work"), stop = el("button", "pc-stop", "Stop"); work.setAttribute("role", "status"); stop.type = "button"; stop.hidden = true; head.append(work, stop, dm.button);
  const log = el("div", "pc-log"); log.setAttribute("role", "log"); log.setAttribute("aria-live", "polite");
  const form = el("form", "pc-compose"), input = el("textarea", "pc-input"), send = el("button", "pc-send", "↑");
  const attach = el("button", "pc-attach", "+"), picker = el("input"), tray = el("div", "pc-attachments");
  const audience = el("button", "pc-audience", "Shared"), approvals = el("section", "pc-permissions");
  const mentionBar = el("div", "pc-mentions"); mentionBar.hidden = true; mentionBar.setAttribute("role", "listbox"); mentionBar.setAttribute("aria-label", "Bring in an assistant");
  const draftTray = el("div", "pc-draft-tray"), gifButton = el("button", "pc-gif-button", "GIF"), gifPanel = el("section", "pc-gif-panel");
  const gifSearch = el("input", "pc-gif-search"), gifResults = el("div", "pc-gif-results"), gifStatus = el("p", "pc-gif-status"), gifClose = el("button", "pc-gif-close", "×");
  draftTray.hidden = true; draftTray.setAttribute("aria-label", "Message selections");
  gifButton.type = "button"; gifButton.setAttribute("aria-label", "Choose a GIF"); gifButton.setAttribute("aria-expanded", "false");
  gifPanel.hidden = true; gifPanel.setAttribute("aria-label", "GIPHY GIF picker");
  gifSearch.type = "search"; gifSearch.placeholder = "Search GIPHY"; gifSearch.setAttribute("aria-label", "Search GIFs"); gifSearch.maxLength = 100;
  gifClose.type = "button"; gifClose.setAttribute("aria-label", "Close GIF picker"); gifStatus.setAttribute("role", "status");
  const gifHead = el("div", "pc-gif-head"); gifHead.append(gifSearch, gifClose); gifPanel.append(gifHead, gifStatus, gifResults, giphyCredit());
  audience.type = "button"; audience.hidden = true; audience.setAttribute("aria-label", "Message audience"); audience.setAttribute("aria-pressed", "false"); approvals.hidden = true; approvals.setAttribute("aria-label", "Agent permissions");
  attach.type = "button"; attach.hidden = true; attach.setAttribute("aria-label", "Attach photos or files");
  picker.type = "file"; picker.multiple = true; picker.hidden = true; tray.hidden = true; tray.setAttribute("aria-label", "Attachments");
  input.rows = 1; input.placeholder = "Message"; input.setAttribute("aria-label", "Message"); multiTapSelect(input); send.type = "submit"; send.setAttribute("aria-label", "Send");
  const composeTools = el("div", "pc-compose-tools"); composeTools.append(audience);
  const plusMenu = el("div", "pc-plus-menu"); plusMenu.hidden = true;
  const plus = el("button", "pc-plus", "+"); plus.type = "button"; plus.setAttribute("aria-label", "Add"); plus.setAttribute("aria-expanded", "false");
  const menuItem = (label, fn) => { const b = el("button", "pc-plus-item", label); b.type = "button"; b.onclick = () => { closePlus(); fn(); }; return b; };
  const closePlus = () => { plusMenu.hidden = true; plus.setAttribute("aria-expanded", "false"); document.removeEventListener("pointerdown", plusOutside, true); };
  const plusOutside = (e) => { if (!plusMenu.contains(e.target) && e.target !== plus) closePlus(); };
  plus.onclick = () => { if (!plusMenu.hidden) return closePlus(); plusMenu.replaceChildren(menuItem("GIF", () => gifButton.click()), ...(attach.hidden ? [] : [menuItem("Photo or file", () => attach.click())]));
    plusMenu.hidden = false; plus.setAttribute("aria-expanded", "true"); setTimeout(() => document.addEventListener("pointerdown", plusOutside, true), 0); };
  attach.classList.add("pc-offstage"); gifButton.classList.add("pc-offstage");
  form.append(plus, attach, picker, gifButton, input, audience, send);
  const bar = el("nav", "pc-rooms"); bar.hidden = true;
  root.replaceChildren(bar, head, dm.panel, approvals, log, tray, draftTray, mentionBar, gifPanel, plusMenu, composeTools, form);
  const sizeInput = () => { input.style.height = "auto"; input.style.height = Math.min(140, input.scrollHeight) + "px"; paintSend(); };
  const paintSend = () => form.classList.toggle("pc-has", !!input.value.trim() || !!gifDraft || attachments.length > 0);
  const richReplies = mountPeopleRich({ root, log,
    prefill(text, agent) {
      if (input.value.trim()) { toast?.("Your draft is still in the message box."); return; }
      input.value = (/^@(ai|claude|codex|grok)\b/i.test(text) || !agent ? "" : `@${agent} `) + String(text).slice(0, 8000);
      sizeInput(); input.focus({ preventScroll: true });
    },
    resize() { if (pinned) stickBottom(); },
    store: createPeopleStoreClient({ base, accessEpoch: () => me ? generation : null }),
  });
  const mountReplies = () => requestAnimationFrame(() => richReplies.mount());
  function setAudience(value) {
    privateDraft = me === "owner" && value === true;
    audience.innerHTML = privateDraft ? '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>' : '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.6-1.7"/></svg>';
    audience.setAttribute("aria-label", privateDraft ? "Only you — tap to share with the room" : "Shared with the room — tap for only you");
    audience.setAttribute("aria-pressed", String(privateDraft));
    audience.title = privateDraft ? "Only you can read this message and its agent reply" : "Everyone in this room can read this message and its agent reply";
  }
  audience.onclick = () => {
    if (replyDraft?.visibility === "owner" && privateDraft) { toast?.("A reply to a private message stays private."); return; }
    setAudience(!privateDraft);
  };
  function giphyCredit() {
    const credit = el("a", "pc-giphy-credit"), mark = el("img"); mark.src = GIPHY_ATTRIBUTION_URL; mark.alt = "Powered By GIPHY"; mark.width = 200; mark.height = 42; mark.referrerPolicy = "no-referrer"; credit.append(mark); credit.href = "https://giphy.com/"; credit.target = "_blank"; credit.rel = "noopener noreferrer"; return credit;
  }
  function safeGifImage(gif, animated = false) {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const image = el("img", "pc-gif-image"); image.alt = gif.title || "GIF"; image.loading = animated ? "eager" : "lazy"; image.decoding = "async"; image.referrerPolicy = "no-referrer";
    image.src = animated && !reduced ? gif.url : gif.previewUrl || gif.url;
    if (gif.width > 0 && gif.height > 0) { image.width = gif.width; image.height = gif.height; }
    return image;
  }
  function paintDraft() {
    paintSend();
    draftTray.replaceChildren(); draftTray.hidden = !replyDraft && !gifDraft;
    if (replyDraft) {
      const card = el("div", "pc-reply-draft"), quote = el("div", "pc-draft-quote"), cancel = el("button", "pc-selection-remove", "×");
      quote.append(el("strong", "", `↩︎ ${replyDraft.name || names[replyDraft.from] || "message"}`), el("span", "", replyDraft.text || (replyDraft.gif ? "GIF" : "Message")));
      cancel.type = "button"; cancel.setAttribute("aria-label", "Cancel reply"); cancel.disabled = sending; cancel.onclick = () => { if (!sending) { replyDraft = null; paintDraft(); } };
      card.append(quote, cancel); draftTray.append(card);
    }
    if (gifDraft) {
      const card = el("div", "pc-gif-draft"), remove = el("button", "pc-selection-remove", "×");
      remove.type = "button"; remove.setAttribute("aria-label", "Remove selected GIF"); remove.disabled = sending; remove.onclick = () => { if (!sending) { gifDraft = null; paintDraft(); } };
      card.append(safeGifImage(gifDraft), el("span", "", gifDraft.title || "GIF selected"), remove); draftTray.append(card);
    }
  }
  function chooseReply(message) {
    if (sending) return;
    replyDraft = message; if (message.visibility === "owner") setAudience(true);
    paintDraft(); input.focus({ preventScroll: true });
  }
  function closeGifs() {
    gifPanel.hidden = true; gifButton.setAttribute("aria-expanded", "false");
    clearTimeout(gifSearchTimer); gifController?.abort(); gifController = null; gifRequest++;
  }
  async function getGiphyClient() {
    if (giphyClient) return giphyClient;
    const epoch = generation;
    if (!giphyBootstrap) giphyBootstrap = (async () => {
      const response = await fetch(`${base}/gifs${q()}`, { cache: "no-store" }), config = await response.json();
      if (!response.ok) throw new Error(config.error || "Couldn't connect to GIPHY.");
      if (epoch !== generation) throw new DOMException("Room changed", "AbortError");
      if (!config.configured) return null;
      return giphyClient = createGiphyClient({ base, query: q() });
    })().catch((error) => { if (epoch === generation) giphyBootstrap = null; throw error; });
    return giphyBootstrap;
  }
  async function searchGifs() {
    const epoch = generation, requestId = ++gifRequest, query = gifSearch.value.trim();
    gifController?.abort(); gifController = new AbortController(); const signal = gifController.signal;
    gifStatus.textContent = "Loading GIFs…"; gifResults.replaceChildren();
    try {
      const client = await getGiphyClient();
      if (epoch !== generation || requestId !== gifRequest || gifPanel.hidden) return;
      if (!client) { gifStatus.textContent = "GIFs aren't connected yet."; return; }
      const result = await client.search(query, { signal });
      if (epoch !== generation || requestId !== gifRequest || gifPanel.hidden) return;
      const gifs = Array.isArray(result.gifs) ? result.gifs : [];
      gifStatus.textContent = gifs.length ? "" : "No GIFs found. Try another search.";
      for (const gif of gifs) {
        const button = el("button", "pc-gif-result"); button.type = "button"; button.setAttribute("aria-label", `Select ${gif.title || "GIF"}`); button.append(safeGifImage(gif));
        button.onclick = () => { if (sending) return; gifDraft = gif; paintDraft(); closeGifs(); input.focus({ preventScroll: true }); };
        gifResults.append(button);
      }
    } catch (error) { if (epoch === generation && requestId === gifRequest && error.name !== "AbortError") gifStatus.textContent = error.message; }
  }
  function paintGif(message, row = messageRows.get(message.id)) {
    const holder = row?.querySelector(".pc-gif-message"); if (!holder) return;
    const gif = gifMedia.get(message.gif.id); holder.replaceChildren();
    if (!gif) { holder.append(el("span", "pc-gif-status", "Loading GIF…")); return; }
    const image = safeGifImage(gif, true); holder.append(image);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const play = el("button", "pc-gif-play", "Play GIF"); play.type = "button"; play.setAttribute("aria-pressed", "false");
      play.onclick = () => { const playing = play.getAttribute("aria-pressed") === "true"; image.src = playing ? gif.previewUrl || gif.url : gif.url; play.textContent = playing ? "Play GIF" : "Pause GIF"; play.setAttribute("aria-pressed", String(!playing)); };
      holder.append(play);
    }
    holder.append(giphyCredit());
  }
  async function resolveVisibleGifs() {
    const ids = [...new Set(messages.map((message) => message.gif?.id).filter((id) => id && !gifMedia.has(id) && !gifResolving.has(id)))];
    if (!ids.length) return;
    const epoch = generation; ids.forEach((id) => gifResolving.add(id));
    try {
      const client = await getGiphyClient(); if (epoch !== generation) return;
      if (!client) throw new Error("GIFs aren't connected yet.");
      for (let start = 0; start < ids.length; start += 25) {
        const batch = ids.slice(start, start + 25), result = await client.resolve(batch);
        if (epoch !== generation) return;
        for (const gif of result.gifs || []) gifMedia.set(gif.id, gif);
        for (const message of messages.filter((item) => batch.includes(item.gif?.id))) {
          paintGif(message);
          if (!gifMedia.has(message.gif.id)) messageRows.get(message.id)?.querySelector(".pc-gif-message")?.replaceChildren(el("span", "pc-gif-status", "This GIF is unavailable."));
        }
      }
    } catch (error) {
      if (epoch !== generation) return;
      for (const message of messages.filter((item) => ids.includes(item.gif?.id))) {
        const holder = messageRows.get(message.id)?.querySelector(".pc-gif-message"); if (!holder) continue;
        const retry = el("button", "pc-message-action", "Retry GIF"); retry.type = "button"; retry.onclick = () => resolveVisibleGifs();
        holder.replaceChildren(el("span", "pc-gif-status", "GIF unavailable."), retry);
      }
    } finally { if (epoch === generation) ids.forEach((id) => gifResolving.delete(id)); }
  }
  gifButton.onclick = () => {
    if (sending) return;
    if (!gifPanel.hidden) { closeGifs(); return; }
    gifPanel.hidden = false; gifButton.setAttribute("aria-expanded", "true"); searchGifs(); gifSearch.focus({ preventScroll: true });
  };
  gifClose.onclick = () => { closeGifs(); gifButton.focus({ preventScroll: true }); };
  gifPanel.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); closeGifs(); gifButton.focus({ preventScroll: true }); } });
  gifSearch.addEventListener("input", () => { clearTimeout(gifSearchTimer); gifController?.abort(); gifRequest++; gifSearchTimer = setTimeout(searchGifs, 300); });
  async function permissionAction(id, version, action, button) {
    const epoch = generation;
    button.disabled = true;
    try {
      const response = await post(`${base}/permission${q()}`, { id, version, action });
      const result = await response.json();
      if (epoch !== generation) return;
      if (!response.ok) {
        if (response.status === 409) load();
        throw new Error(result.error ?? "Couldn't update permission");
      }
      if (result.permissions) setPermissions(result.permissions);
    } catch (error) { if (epoch === generation) toast?.(error.message); }
    finally { if (epoch === generation && button.isConnected) button.disabled = false; }
  }
  function setPermissions(value) {
    if (!value || !Number.isInteger(value.version) || value.version < permissions.version) return;
    permissions = { version: value.version, pending: Array.isArray(value.pending) ? value.pending : [], grants: Array.isArray(value.grants) ? value.grants : [] };
    approvals.replaceChildren();
    for (const proposal of permissions.pending.filter((p) => p.status === "pending").slice(0, 8)) {
      const card = el("article", "pc-permission"), title = el("strong", "", `${proposal.name || names[proposal.requester] || "Guest"} requested ${proposal.agent === "codex" ? "Codex" : proposal.agent === "grok" ? "Grok" : proposal.agent === "ai" ? "Local AI" : "Claude"}`);
      const question = el("p", "pc-permission-question", proposal.question);
      card.append(title, question);
      if (me === "owner") {
        const actions = el("div", "pc-permission-actions");
        const action = (label, actionName) => { const button = el("button", "", label); button.type = "button"; button.onclick = () => permissionAction(proposal.id, proposal.version, actionName, button); return button; };
        card.append(el("small", "pc-permission-scope", "Owner tools include laptop files and connected accounts. Replies are shared with this room."));
        actions.append(action("Approve once", "once"), action("Allow owner tools this session", "session"), action("Decline", "deny"));
        card.append(actions);
      } else card.append(el("small", "pc-permission-scope", `Waiting for ${names.owner || "the owner"} to approve.`));
      approvals.append(card);
    }
    for (const grant of permissions.grants) {
      const card = el("article", "pc-permission pc-grant");
      const label = el("span", "", `${grant.name || names[grant.requester] || "Guest"} · ${grant.agent === "codex" ? "Codex" : grant.agent === "grok" ? "Grok" : grant.agent === "ai" ? "Local AI" : "Claude"} owner tools this session`);
      if (grant.expiresAt) label.title = `Until ${new Date(grant.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, or when ended`;
      card.append(label);
      if (me === "owner") { const button = el("button", "", "End access"); button.type = "button"; button.onclick = () => permissionAction(grant.id, grant.version ?? permissions.version, "revoke", button); card.append(button); }
      approvals.append(card);
    }
    approvals.hidden = !approvals.children.length;
  }
  function paintFiles() {
    tray.replaceChildren(); tray.hidden = !attachments.length; paintSend();
    for (const attachment of attachments) {
      const chip = el("div", "pc-file");
      if (attachment.url) { const image = el("img"); image.src = attachment.url; image.alt = ""; chip.append(image); }
      chip.append(el("span", "pc-file-name", attachment.file.name));
      const remove = el("button", "pc-file-remove", "×"); remove.type = "button"; remove.setAttribute("aria-label", `Remove ${attachment.file.name}`);
      remove.onclick = () => { if (sending) return; if (attachment.url) URL.revokeObjectURL(attachment.url); attachments = attachments.filter((a) => a !== attachment); paintFiles(); };
      chip.append(remove); tray.append(chip);
    }
  }
  function clearFiles() { uploadController?.abort(); uploadController = null; attachments.forEach((a) => a.url && URL.revokeObjectURL(a.url)); attachments = []; picker.value = ""; paintFiles(); }
  function addFiles(files) {
    if (me !== "owner" || sending) return;
    for (const file of files) {
      if (file.size > 25 * 1024 * 1024) { toast?.(`${file.name} is over 25 MB.`); continue; }
      attachments.push({ file, url: file.type.startsWith("image/") ? URL.createObjectURL(file) : null });
    }
    paintFiles(); input.focus({ preventScroll: true });
  }
  attach.onclick = () => { if (me === "owner" && !sending) picker.click(); };
  picker.onchange = () => { addFiles([...picker.files]); picker.value = ""; };
  input.addEventListener("paste", (e) => { if (me !== "owner") return; const files = [...(e.clipboardData?.files ?? [])]; if (files.length) { e.preventDefault(); addFiles(files); } });
  let roomList = [], waiting = [], levelUps = [];
  async function paintRooms() {
    if (!rooms) return;
    try {
      const [g, w] = await Promise.all([fetch("/local/door/guests", { cache: "no-store" }), fetch("/local/door/pending", { cache: "no-store" })]);
      if (!g.ok) return; roomList = (await g.json()).guests; const wj = w.ok ? await w.json() : {}; waiting = (wj.pending ?? []).filter((k) => !k.approved); levelUps = wj.levelUps ?? [];
    } catch { return; }
    bar.hidden = !roomList.length && !waiting.length && !levelUps.length;
    const lvl = (u) => { const b = el("button", "pc-room pc-knock", `Level up ${u.name}`); b.type = "button"; b.onclick = async () => { b.disabled = true; const r = await post("/local/door/level", { id: u.id }); if (!r.ok) toast?.((await r.json()).error); paintRooms(); }; return b; };
    const chip = (label, id) => { const b = el("button", "pc-room"); b.append(el("span", "pc-room-av", id == null ? "★" : String(label).trim().slice(0, 1).toUpperCase()), el("span", "pc-room-name", label)); b.type = "button"; if ((id ?? null) === room) b.setAttribute("aria-current", "true"); b.onclick = () => switchRoom(id ?? null); return b; };
    const knock = (k) => { const b = el("button", "pc-room pc-knock", `Let ${k.code} in`); b.type = "button"; b.onclick = async () => { b.disabled = true; const r = await post("/local/door/approve", { code: k.code }); if (!r.ok) toast?.((await r.json()).error); paintRooms(); }; return b; };
    bar.replaceChildren(...waiting.map(knock), ...levelUps.map(lvl), ...(roomList.length ? [chip("Members"), ...roomList.map((g) => chip(g.name, g.id))] : []));
    const on = bar.querySelector('[aria-current="true"]'); if (on && (on.offsetLeft < bar.scrollLeft || on.offsetLeft + on.offsetWidth > bar.scrollLeft + bar.clientWidth)) bar.scrollLeft = on.offsetLeft - 12;
  }
  function switchRoom(id) { if (id === room) return; pinned = true; clearTimeout(catchTimer); clearTimeout(resumeTimer); try { if (rooms) id ? localStorage.setItem(ROOM_KEY, id) : localStorage.removeItem(ROOM_KEY); } catch {} generation++; clearFiles(); closeGifs(); closeSheet(); mentionBar.hidden = true; agentIds = []; activeAgent = null; replyDraft = null; gifDraft = null; paintDraft(); messageRows.clear(); reactionBusy.clear(); gifMedia.clear(); gifResolving.clear(); giphyClient = null; giphyBootstrap = null; input.value = ""; sizeInput(); room = id; me = null; attach.hidden = true; audience.hidden = true; setAudience(false); permissions = { version: -1, pending: [], grants: [] }; approvals.hidden = true; approvals.replaceChildren(); setRunning(null); messages = []; es?.close(); es = null; richReplies.cleanup(); log.replaceChildren(); load(); paintRooms(); }

  function setRunning(value) {
    const next = value && (value.visibility !== "owner" || me === "owner") ? value : null;
    if (next?.id !== running?.id) { runningSince = next ? Date.now() : null; stopping = false; }
    running = next; const suffix = running?.visibility === "owner" ? " · only you" : "";
    work.textContent = running ? stopping ? `Stopping${suffix}` : `${running.provider === "codex" ? "Codex" : running.provider === "grok" ? "Grok" : running.provider === "claude" ? "Claude" : "Local AI"} working${suffix}` : "";
    stop.hidden = !running || me !== "owner" || !running.ownerDirected; stop.disabled = stopping;
  }
  stop.onclick = async () => {
    if (!running || me !== "owner") return;
    const epoch = generation, id = running.id; stop.disabled = true;
    try { const response = await post(`${base}/stop${q()}`, { id }); const result = await response.json(); if (!response.ok) throw new Error(result.error ?? "Couldn't stop"); if (epoch === generation && running?.id === id) { stopping = true; setRunning(running); } }
    catch (error) { toast?.(error.message); }
    finally { if (epoch === generation && !stopping) stop.disabled = false; }
  };

  const BOTS = ["system", "ai", "claude", "codex", "grok"];
  const others = () => Object.keys(names).filter((k) => k !== me && !BOTS.includes(k));
  function paintStatus() {
    const o = others()[0]; if (!o) { who.textContent = "People"; status.textContent = ""; return; }
    const p = presence[o]; who.textContent = names[o] ?? o;
    status.textContent = p?.typing ? "typing…" : p?.online ? "online" : p?.lastSeen ? `last seen ${ago(p.lastSeen)}` : "offline";
    status.dataset.state = p?.online ? "on" : "off";
  }
  function bubble(m) {
    if (m.visibility === "owner" && me !== "owner") return null;
    const row = el("div", "pc-row pc-" + (m.from === me ? "me" : m.from === "system" ? "system" : BOTS.includes(m.from) ? "ai" : "them"));
    row.dataset.initial = String(m.from === "ai" ? "AI" : m.name || "?").trim().slice(0, m.from === "ai" ? 2 : 1).toUpperCase(); row.dataset.message = m.id; row.dataset.room = room ?? ""; row.dataset.agent = ["ai", "claude", "codex", "grok"].includes(m.from) ? m.from : ""; row.dataset.private = String(m.visibility === "owner" && me === "owner");
    row.dataset.store = String(m.kind === "ai" && (m.visibility === "owner" ? me === "owner" : m.ownerDirected === true));
    const at = messages.findIndex((x) => x.id === m.id), prev = at > 0 ? messages[at - 1] : null, gap = prev ? Date.parse(m.at) - Date.parse(prev.at) : Infinity;
    const grouped = prev && prev.from === m.from && gap < 5 * 60e3 && !m.reply;
    if (grouped) row.classList.add("pc-cont");
    else if (m.from !== me && m.from !== "system") row.append(el("span", "pc-name", m.from === "ai" ? "Local AI" : m.name));
    if (m.visibility === "owner" && m.kind !== "trading") row.append(el("span", "pc-private", "Only you"));
    const b = el("div", "pc-bubble", m.text); b.title = time(m.at);
    const markup = peopleAgentMarkup(m, me);
    if (markup != null) { b.classList.add("pc-rich", "ct-text"); b.innerHTML = markup; }
    // Kalshi notes (hunter, fills, exits) fold into one row: only the newest shows, "+N earlier" opens the rest.
    if (m.kind === "trading") {
      // Plain sentence; tap opens the details in place. Only won/lost are colored.
      const h = humanTrade(m.text, m.markets), raw = String(m.text ?? "");
      const tickers = [...new Set(raw.match(/\bKX[A-Z0-9]+-[A-Z0-9]+(?:-[A-Z0-9.]+)?/g) ?? [])];
      b.textContent = ""; b.title = "";
      const line = el("div", "pc-tk-line"); line.append(el("span", "pc-tk-time pc-tk-" + (["won", "buy"].includes(h.kind) ? "good" : h.kind === "lost" ? "bad" : "info"), time(m.at)), el("span", "pc-tk-text", h.text)); b.append(line);
      const more = el("div", "pc-tk-more");
      for (const l of h.lines ?? []) if (l && l !== h.text) more.append(el("div", "pc-tk-sub", l));
      for (const tk of tickers) { const mk = m.markets?.[tk]; more.append(el("div", "pc-tk-kv", `${mk?.title ? mk.title.replace(/\?$/, "") + (mk.sub ? " · " + mk.sub : "") + " — " : ""}${tk}`)); }
      more.append(el("div", "pc-tk-raw", raw.replace(/^[a-z]{2,20}:\s*/i, "").replace(/^[🎯🔍]\s*/u, "")), el("div", "pc-tk-kv", new Date(m.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" })));
      b.append(more);
      const kind = h.kind; row.classList.add("pc-trade");
      if (m.from !== "system") row.addEventListener("click", () => row.classList.toggle("pc-open"));
      row.classList.add("pc-trade-" + kind);
      const pr = prev?.kind === "trading" ? messageRows.get(prev.id) : null;
      // Same note again within 10 min (e.g. two "closes in 2 min") stays hidden and isn't counted.
      const dup = pr && prev.text === m.text && gap < 10 * 60e3;
      const n = pr ? Number(pr.dataset.trades || 1) + (dup ? 0 : 1) : 1, run = pr?.dataset.run || m.id;
      if (dup) row.classList.add("pc-trade-dup");
      row.dataset.trades = String(n); row.dataset.run = run;
      if (pr) { pr.classList.add("pc-trade-old"); log.querySelectorAll(`.pc-row[data-run="${run}"] .pc-trade-count`).forEach((x) => x.remove()); }
      if (n > 1) {
        const more = el("button", "pc-trade-count", `+${n - 1} earlier`); more.type = "button";
        more.onclick = (e) => { e.stopPropagation(); const open = more.classList.toggle("on"); log.querySelectorAll(`.pc-trade-old[data-run="${run}"]`).forEach((r) => r.classList.toggle("pc-trade-show", open)); more.textContent = open ? "Hide earlier" : `+${n - 1} earlier`; };
        row.append(more);
      }
    }
    // Keep the photos in view: system lines are one quiet line (tap to read), "(… couldn't answer)" notes are small,
    // and long agent replies fold to a preview with "More".
    if (m.from === "system") row.addEventListener("click", () => row.classList.toggle("pc-open"));
    else if (BOTS.includes(m.from) && (/^\([\s\S]{0,600}\)$/.test(String(m.text ?? "").trim()) || /^(Local AI|Claude|Codex) (is working|finished|couldn't finish|stopped)\.$/.test(String(m.text ?? "").trim()))) row.classList.add("pc-note");
    else if (BOTS.includes(m.from)) foldLong(row, b);
    row.addEventListener("click", () => { if (row.classList.contains("pc-note")) row.classList.toggle("pc-open"); });
    if (m.reply) {
      const quote = el("button", "pc-reply-quote"); quote.type = "button"; quote.setAttribute("aria-label", `View message from ${m.reply.name || "participant"}`);
      quote.append(el("strong", "", m.reply.name || names[m.reply.from] || "Message"), el("span", "", m.reply.text || "GIF"));
      quote.onclick = () => {
        const original = messageRows.get(m.replyTo || m.reply.id);
        if (!original) { toast?.("The original message is outside this loaded history."); return; }
        pinned = false;
        original.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
        original.classList.add("pc-highlight"); setTimeout(() => original.classList.remove("pc-highlight"), 1800);
      };
      row.append(quote);
    }
    if (m.text || !m.gif) row.append(b);
    if (m.gif) row.append(el("div", "pc-gif-message"));
    const reactionList = el("div", "pc-reactions"), stamp = el("span", "pc-time", time(m.at));
    row.append(reactionList, stamp); if (m.from !== "system") gestures(row, m.id);
    messageRows.set(m.id, row); paintReactions(m, row); if (m.gif) paintGif(m, row);
    if (gap < 15 * 60e3 || (m.kind === "trading" && prev?.kind === "trading")) return row;
    const d = new Date(m.at), today = new Date().toDateString() === d.toDateString(), frag = document.createDocumentFragment();
    frag.append(el("div", "pc-day", (today ? "" : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + " · ") + time(m.at)), row); return frag;
  }
  // Gestures: hold (or right-click) → actions · double-tap → ❤️ · swipe right → reply. Desktop hover shows a quiet ⋯.
  const current = (id) => messages.find((item) => item.id === id);
  // Gestures come from the shared chat-gestures module (the AI chats use the same one).
  const gestureKit = createChatGestures({ root, log, rowSelector: ".pc-row:not(.pc-system)",
    bubbleOf: (row) => row.querySelector(".pc-bubble, .pc-gif-message") ?? row, mine: (row) => row.classList.contains("pc-me"),
    reacted: (row) => (current(row.dataset.message)?.reactions ?? []).filter((r) => r.me).map((r) => r.emoji),
    react: (row, emoji, on) => setReaction(row.dataset.message, emoji, on), reply: (row) => chooseReply(current(row.dataset.message)),
    actions: (row) => { const m = current(row.dataset.message); if (!m?.text) return [];
      return [["Copy", async () => { try { await navigator.clipboard.writeText(m.text); toast?.("Copied"); } catch { toast?.("Couldn't copy"); } }],
        ...(m.from !== me ? [["Quote", () => { input.value = m.text.split("\n").map((l) => "> " + l).join("\n") + "\n" + input.value; sizeInput(); input.focus(); }]] : [])]; } });
  function gestures(row) {
    gestureKit.attach(row);
    const more = el("button", "pc-more", "⋯"); more.type = "button"; more.setAttribute("aria-label", "Message actions"); more.onclick = () => gestureKit.open(row);
    row.append(more);
  }
  const FOLD_PX = 340;
  function foldLong(row, b) {
    const more = el("button", "pc-fold", "More"); more.type = "button"; more.hidden = true;
    more.onclick = (e) => { e.stopPropagation(); const open = row.classList.toggle("pc-unfolded"); more.textContent = open ? "Less" : "More"; };
    const check = () => { if (row.classList.contains("pc-unfolded")) return; const long = b.scrollHeight > FOLD_PX + 80; row.classList.toggle("pc-folded", long); more.hidden = !long; };
    new ResizeObserver(check).observe(b); queueMicrotask(() => b.after(more));
  }
  const closeSheet = () => gestureKit.close();

  // "@" at the start of a message suggests the room's assistants. Picking one fills "@claude!" (bring it in to stay)
  // or "@claude!!" when it's already in the conversation (send it away).
  const AGENT_LABEL = { ai: "Local AI", claude: "Claude", codex: "Codex", grok: "Grok" };
  let mentionPick = 0;
  const mentionQuery = () => { const m = /^@(\w*)$/.exec(input.value.slice(0, input.selectionStart ?? input.value.length)); return m && !/\s/.test(input.value.slice(0, input.selectionStart)) ? m[1].toLowerCase() : null; };
  const mentionOptions = () => { const qy = mentionQuery(); return qy == null ? [] : agentIds.filter((id) => id.startsWith(qy) || AGENT_LABEL[id]?.toLowerCase().startsWith(qy)); };
  function paintMentions() {
    const opts = mentionOptions(); mentionBar.hidden = !opts.length; if (!opts.length) return mentionBar.replaceChildren();
    mentionPick = Math.min(mentionPick, opts.length - 1);
    mentionBar.replaceChildren(...opts.map((id, i) => {
      const on = activeAgent === id, b = el("button", "pc-mention"); b.type = "button"; b.setAttribute("role", "option"); b.setAttribute("aria-selected", String(i === mentionPick));
      b.append(el("span", "pc-mention-name", AGENT_LABEL[id] ?? id), el("span", "pc-mention-tag", on ? `@${id}!! · leave` : `@${id}! · join`));
      b.dataset.on = String(on); b.onpointerdown = (e) => e.preventDefault(); b.onclick = () => fillMention(id); return b;
    }));
  }
  function fillMention(id) {
    const caret = input.selectionStart ?? input.value.length, rest = input.value.slice(caret).replace(/^\w*/, "").replace(/^\s*/, "");
    const tag = `@${id}${activeAgent === id ? "!!" : "!"} `;
    input.value = tag + rest; input.setSelectionRange(tag.length, tag.length); mentionBar.hidden = true; sizeInput(); input.focus();
  }
  input.addEventListener("input", () => { mentionPick = 0; paintMentions(); });
  input.addEventListener("keydown", (e) => {
    if (mentionBar.hidden) return; const opts = mentionOptions(); if (!opts.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); mentionPick = (mentionPick + (e.key === "ArrowDown" ? 1 : opts.length - 1)) % opts.length; paintMentions(); }
    else if (e.key === "Tab" || e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.stopImmediatePropagation(); fillMention(opts[mentionPick]); }
    else if (e.key === "Escape") { mentionBar.hidden = true; }
  });
  function paintReactions(message, row = messageRows.get(message.id), pop = null) {
    const list = row?.querySelector(".pc-reactions"); if (!list) return; list.replaceChildren();
    for (const reaction of message.reactions || []) {
      if (!REACTIONS.includes(reaction.emoji) || !Number.isFinite(reaction.count) || reaction.count < 1) continue;
      const button = el("button", "pc-reaction" + (pop === reaction.emoji ? " pc-pop" : "")); button.type = "button"; button.setAttribute("aria-pressed", String(reaction.me === true));
      button.append(el("span", "pc-reaction-emoji", reaction.emoji)); if (reaction.count > 1) button.append(el("span", "pc-reaction-count", String(reaction.count)));
      button.setAttribute("aria-label", `${reaction.emoji}, ${reaction.count} reaction${reaction.count === 1 ? "" : "s"}${reaction.me ? ", including you" : ""}`);
      button.onclick = (e) => { e.stopPropagation(); setReaction(message.id, reaction.emoji, !reaction.me); }; list.append(button);
    }
    list.hidden = !list.children.length; row.classList.toggle("pc-reacted", !list.hidden);
  }
  function updateMessage(message) {
    if (!message || message.visibility === "owner" && me !== "owner") return;
    const index = messages.findIndex((m) => m.id === message.id); if (index < 0) return;
    messages[index] = message; paintReactions(message);
  }
  // Optimistic: the reaction shows (with a pop) the moment it's tapped; the server's answer then settles the counts.
  async function setReaction(id, emoji, isActive) {
    const key = `${id}:${emoji}`, epoch = generation; if (reactionBusy.has(key)) return;
    const local = messages.find((m) => m.id === id); if (!local) return;
    const before = structuredClone(local.reactions ?? []), list = structuredClone(before), hit = list.find((r) => r.emoji === emoji);
    if (isActive) { if (hit) { if (!hit.me) { hit.count++; hit.me = true; } } else list.push({ emoji, count: 1, me: true }); }
    else if (hit?.me) { hit.count--; hit.me = false; }
    local.reactions = list.filter((r) => r.count > 0).sort((a, b) => REACTIONS.indexOf(a.emoji) - REACTIONS.indexOf(b.emoji)); paintReactions(local, undefined, isActive ? emoji : null);
    reactionBusy.add(key);
    try {
      const response = await post(`${base}/react${q()}`, { id, emoji, active: isActive }), result = await response.json();
      if (epoch !== generation) return; if (!response.ok) throw new Error(result.error || "Couldn't save reaction"); updateMessage(result.message);
    } catch (error) { if (epoch === generation) { local.reactions = before; paintReactions(local); toast?.(error.message); } }
    finally { reactionBusy.delete(key); }
  }

  let pinned = true, pinning = 0, fromUser = false, userSettle = null, catchTimer = null, resumeTimer = null, catchDelay = 600;
  const sized = new WeakSet();
  const grown = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (pinned && active) stickBottom(); }) : null;
  const watchSize = () => { if (!grown) return; for (const node of log.children) if (!sized.has(node)) { sized.add(node); grown.observe(node); } };
  function nearBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 80; }
  function stickBottom() {
    if (!pinned) return;
    const go = () => {
      if (!pinned) return;
      const max = Math.max(0, log.scrollHeight - log.clientHeight);
      if (Math.abs(log.scrollTop - max) < 2) return;
      pinning++;
      log.scrollTop = log.scrollHeight;
      requestAnimationFrame(() => { pinning = Math.max(0, pinning - 1); });
    };
    go();
    requestAnimationFrame(() => { go(); requestAnimationFrame(go); });
  }
  const armUserScroll = () => {
    fromUser = true;
    clearTimeout(userSettle);
    userSettle = setTimeout(() => { fromUser = false; pinned = nearBottom(); }, 500);
  };
  const noteUserScroll = () => {
    if (!fromUser || pinning) return;
    pinned = nearBottom();
    clearTimeout(userSettle);
    userSettle = setTimeout(() => { fromUser = false; pinned = nearBottom(); }, 180);
  };
  log.style.overflowAnchor = "none";
  log.addEventListener("touchstart", armUserScroll, { passive: true });
  log.addEventListener("pointerdown", armUserScroll, { passive: true });
  log.addEventListener("wheel", armUserScroll, { passive: true });
  log.addEventListener("scroll", noteUserScroll, { passive: true });
  log.addEventListener("load", (e) => { if (pinned && e.target?.tagName === "IMG") stickBottom(); }, true);
  function add(m) {
    if (messages.some((x) => x.id === m.id) || m.visibility === "owner" && me !== "owner") return;
    if (m.from === me) pinned = true;
    messages.push(m);
    log.querySelector(".pc-empty")?.remove();
    const node = bubble(m);
    if (node) { (node.classList ? node : node.lastElementChild)?.classList.add("pc-new"); log.append(node); }
    mountReplies(); resolveVisibleGifs(); watchSize();
    if (pinned || m.from === me) stickBottom();
  }
  function paintAll() {
    const follow = pinned, top = log.scrollTop;
    richReplies.cleanup(); messageRows.clear();
    const visible = messages.map(bubble).filter(Boolean);
    log.replaceChildren(...(visible.length ? visible : [el("p", "pc-empty", emptyText)]));
    if (follow) stickBottom();
    else { pinning++; log.scrollTop = top; requestAnimationFrame(() => { pinning = Math.max(0, pinning - 1); }); }
    paintStatus(); mountReplies(); resolveVisibleGifs(); watchSize();
  }
  function applySync(result) {
    if (!result || result.action === "none") return;
    if (result.action === "append") {
      for (const message of result.updated) updateMessage(message);
      for (const message of result.appended) add(message);
      if (pinned) stickBottom();
      return;
    }
    messages = result.messages;
    paintAll();
  }
  async function catchUp() {
    if (!active || !me || !root.isConnected || root.hidden || document.hidden) return false;
    const epoch = generation;
    try {
      const r = await fetch(`${base}/history${q()}`, { cache: "no-store" });
      if (epoch !== generation) return false;
      if (!r.ok) return false;
      const d = await r.json();
      if (epoch !== generation || !d || d.me !== me) return false;
      const nextAgents = d.agents ?? agentIds, nextActive = d.active ?? null;
      const agentsChanged = nextActive !== activeAgent || nextAgents.length !== agentIds.length || nextAgents.some((id, i) => id !== agentIds[i]);
      names = d.names ?? names; agentIds = nextAgents; activeAgent = nextActive; presence = d.presence ?? presence;
      if (d.running?.id !== running?.id) setRunning(d.running);
      if (d.permissions && d.permissions.version !== permissions.version) setPermissions(d.permissions);
      dm.setMail(d.mail);
      applySync(syncRoomMessages(messages, d.messages));
      paintStatus();
      if (agentsChanged) paintMentions();
      return true;
    } catch { return false; }
  }
  function resumeNow() {
    if (!active || !root.isConnected || root.hidden || document.hidden) return;
    if (!me) return load();
    connect();
    catchUp();
  }
  function resumeSoon() { clearTimeout(resumeTimer); resumeTimer = setTimeout(resumeNow, 200); }
  function scheduleCatchUp() {
    clearTimeout(catchTimer);
    catchTimer = setTimeout(async () => {
      const ok = await catchUp();
      catchDelay = ok ? 600 : Math.min(10_000, catchDelay * 2);
    }, catchDelay);
  }

  async function load() {
    const epoch = generation;
    try {
      const r = await fetch(`${base}/history${q()}`, { cache: "no-store" }); if (!r.ok && room && [403, 404].includes(r.status)) { room = null; try { localStorage.removeItem(ROOM_KEY); } catch {} paintRooms(); return load(); } // that room is gone: back to Members
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "unavailable");
      const d = await r.json(); if (epoch !== generation) return; me = d.me; attach.hidden = me !== "owner"; audience.hidden = me !== "owner"; setAudience(privateDraft); names = d.names; agentIds = d.agents ?? []; activeAgent = d.active ?? null; messages = d.messages; presence = d.presence; setRunning(d.running); setPermissions(d.permissions); dm.setMail(d.mail); paintAll(); connect();
    } catch (e) { if (epoch !== generation) return; status.textContent = "can't connect · " + e.message; clearTimeout(retry); retry = setTimeout(load, 10_000); }
  }
  function connect() {
    const epoch = generation;
    const prev = es; es = null; prev?.close();
    const stream = new EventSource(`${base}/stream${q()}`);
    es = stream;
    stream.onmessage = (e) => { if (epoch !== generation) return; let ev; try { ev = JSON.parse(e.data); } catch { return; } if (ev.type === "message") { add(ev.message); if (ev.message.from !== me && document.hidden && (ev.message.visibility !== "owner" || me === "owner")) toast?.(`${ev.message.name}: ${ev.message.text.slice(0, 60)}`); } if (ev.type === "message-update") updateMessage(ev.message); if (ev.type === "agents") { agentIds = ev.agents ?? agentIds; activeAgent = ev.active ?? null; paintMentions(); } if (ev.type === "presence") { presence = ev.presence; paintStatus(); } if (ev.type === "agent-state") setRunning(ev.running); if (ev.type === "permissions") setPermissions(ev.permissions); if (ev.type === "mail") dm.onEvent(ev); };
    stream.onerror = () => { if (epoch !== generation || es !== stream) return; status.textContent = "reconnecting…"; scheduleCatchUp(); if (stream.readyState === 2) connect(); };
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) resumeSoon(); });
  window.addEventListener("pageshow", () => resumeSoon());
  window.addEventListener("online", () => resumeSoon());
  setInterval(() => { if (active && me && root.isConnected && !root.hidden && !document.hidden) catchUp(); }, 12_000);
  input.addEventListener("input", () => {
    sizeInput();
    if (Date.now() - typingSent > 3000 && input.value.trim()) { typingSent = Date.now(); post(`${base}/presence${q()}`, { typing: true }).catch(() => {}); }
  });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer:fine)").matches) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); const text = input.value.trim(); if (sending || !text && !attachments.length && !gifDraft) return;
    const epoch = generation, sentReply = replyDraft, sentGif = gifDraft, sentPrivate = privateDraft;
    const target = `${base}/send${q()}`; sending = true; send.disabled = true; attach.disabled = true; gifButton.disabled = true; paintDraft(); closeGifs();
    try {
      const paths = [];
      if (attachments.length) {
        if (me !== "owner") throw new Error("Private attachments require the owner.");
        uploadController = new AbortController();
        for (const attachment of attachments) {
          if (!attachment.path) {
            const response = await fetch(`/local/upload?name=${encodeURIComponent(attachment.file.name || "image.png")}`, { method: "POST", body: attachment.file, signal: uploadController.signal });
            const result = await response.json(); if (!response.ok) throw new Error(result.error ?? "Upload failed");
            if (epoch !== generation) return;
            if (typeof result.path !== "string" || !result.path.startsWith("/") || /[\r\n]/.test(result.path)) throw new Error("Upload returned an invalid path");
            attachment.path = result.path;
          }
          paths.push(attachment.path);
        }
      }
      if (epoch !== generation) return;
      const r = await post(target, { text: peoplePromptWithFiles(text, paths), ...(sentReply ? { replyTo: sentReply.id } : {}), ...(sentGif ? { gif: { id: sentGif.id } } : {}), ...(me === "owner" && sentPrivate ? { visibility: "owner" } : {}) }); const d = await r.json(); if (!r.ok) throw new Error(d.error);
      if (epoch === generation) { if (input.value.trim() === text) input.value = ""; sizeInput(); clearFiles(); if (replyDraft === sentReply) replyDraft = null; if (gifDraft === sentGif) gifDraft = null; if (sentGif) gifMedia.set(sentGif.id, sentGif); paintDraft(); add(d.message); }
    }
    catch (err) { if (epoch === generation && err.name !== "AbortError") toast?.("Didn't send: " + err.message); }
    finally { sending = false; send.disabled = false; attach.disabled = false; gifButton.disabled = false; if (epoch === generation) { paintDraft(); input.focus(); } }
  });
  setInterval(() => { if (active && me) paintStatus(); }, 30_000);
  setInterval(() => { if (active) paintRooms(); }, 8000);

  return {
    send(text) { input.value = text; form.requestSubmit(); },
    show() { root.hidden = false; root.style.display = "flex"; active = true; paintRooms(); if (!me) load(); else resumeSoon(); mountReplies(); richReplies.visibility(); if (pinned) stickBottom(); },
    hide() { closeGifs(); closeSheet(); active = false; root.hidden = true; root.style.display = "none"; richReplies.visibility(); },
    isWorking: () => !!running,
    hasPendingInput: () => !!input.value.trim() || !!attachments.length || !!replyDraft || !!gifDraft || sending,
    currentTab: () => "people",
    pagerInfo: () => ({ n: 0, at: -1 }),
    page() {}, openPanel() {},
    status: () => ({ working: !!running, label: running ? `${running.provider} working` : "", since: runningSince, steps: 0, title: names[others()[0]] ?? "People" }),
    lock() { generation++; closeGifs(); closeSheet(); dm.lock(); mentionBar.hidden = true; replyDraft = null; gifDraft = null; paintDraft(); messageRows.clear(); reactionBusy.clear(); gifMedia.clear(); gifResolving.clear(); giphyClient = null; giphyBootstrap = null; es?.close(); es = null; clearTimeout(retry); clearTimeout(catchTimer); clearTimeout(resumeTimer); me = null; attach.hidden = true; audience.hidden = true; setAudience(false); permissions = { version: -1, pending: [], grants: [] }; approvals.hidden = true; approvals.replaceChildren(); setRunning(null); messages = []; clearFiles(); input.value = ""; sizeInput(); richReplies.cleanup(); log.replaceChildren(); root.hidden = true; root.style.display = "none"; },
  };
}

// Lives here (not its own file) because the guest door serves only its allowlisted modules.
// Three quick taps in a message box select its whole draft, the same on a phone (where the browser's own triple-tap
// is unreliable in a one-line box) and with a mouse (where the browser selects only one line or paragraph).
// The owner's rage taps on "Message Claude" (Dec 20–26) were all 3–4 taps ~130ms apart, mostly followed by Send:
// replacing a kept draft. data-multitap tells the ux tracker the burst is this gesture, not frustration.
const MULTITAP_GAP = 400, MULTITAP_TAPS = 3;

export function multiTapSelect(field, { now = () => Date.now(), later = (f) => setTimeout(f, 0) } = {}) {
  let count = 0, last = -Infinity;
  field.dataset.multitap = "select";
  field.addEventListener("click", () => {
    const t = now();
    count = t - last < MULTITAP_GAP ? count + 1 : 1; last = t;
    if (count < MULTITAP_TAPS) return;
    count = 0;
    if (!field.value) return;
    // after the browser's own tap handling, which would otherwise move the caret back or keep a one-line selection
    later(() => { if (document.activeElement !== field) field.focus({ preventScroll: true }); field.setSelectionRange(0, field.value.length, "forward"); });
  });
  return field;
}
