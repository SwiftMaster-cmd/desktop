import { mountPeopleRich, peopleAgentMarkup } from "./people-rich.mjs";

// People tab: a live chat between real people (the owner and members with a book), with online/typing status.
// Approvals written here ("approve T-3f9a21") are applied as the writer and answered by a system message; "@ai …"
// brings in the Local model. Same surface interface as an AI chat so the dock and router treat it like any tab.
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" }); };

export function peoplePromptWithFiles(text, paths) {
  if (!paths.length) return text;
  const prompt = text || "Take a look at the attached file(s).";
  const mention = /^@(codex|claude|ai)(?=[!\s:,.?]|$)/i.test(prompt) ? "" : "@codex ";
  return `${mention}${prompt}\n\nAttached files (on this laptop):\n${paths.map((path) => "- " + path).join("\n")}`;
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

// Options: base = API prefix (the public guest page uses "/door/api/chat"); rooms = show the owner's room bar
// (members + guests from the public door, and visitors waiting at the door with a "Let in" button).
export function mountPeopleChat({ root, toast, base = "/local/people", rooms = true, emptyText = "Say hi. Approvals like “approve T-3f9a21” and “@ai …” questions work here too." }) {
  let room = null; const q = () => (room ? `?room=${encodeURIComponent(room)}` : "");
  let me = null, names = {}, messages = [], presence = {}, es = null, active = false, typingSent = 0, retry = null, generation = 0, running = null, runningSince = null, stopping = false, attachments = [], uploadController = null, sending = false, privateDraft = false;
  let permissions = { version: -1, pending: [], grants: [] };
  root.classList.add("pc");
  const head = el("header", "pc-head"), who = el("strong", "pc-who", "People"), status = el("span", "pc-status", "connecting…");
  head.append(who, status);
  const work = el("span", "pc-work"), stop = el("button", "pc-stop", "Stop"); work.setAttribute("role", "status"); stop.type = "button"; stop.hidden = true; head.append(work, stop);
  const log = el("div", "pc-log"); log.setAttribute("role", "log"); log.setAttribute("aria-live", "polite");
  const form = el("form", "pc-compose"), input = el("textarea", "pc-input"), send = el("button", "pc-send", "↑");
  const attach = el("button", "pc-attach", "+"), picker = el("input"), tray = el("div", "pc-attachments");
  const audience = el("button", "pc-audience", "Shared"), approvals = el("section", "pc-permissions");
  audience.type = "button"; audience.hidden = true; audience.setAttribute("aria-label", "Message audience"); audience.setAttribute("aria-pressed", "false"); approvals.hidden = true; approvals.setAttribute("aria-label", "Agent permissions");
  attach.type = "button"; attach.hidden = true; attach.setAttribute("aria-label", "Attach photos or files");
  picker.type = "file"; picker.multiple = true; picker.hidden = true; tray.hidden = true; tray.setAttribute("aria-label", "Attachments");
  input.rows = 1; input.placeholder = "Message"; input.setAttribute("aria-label", "Message"); send.type = "submit"; send.setAttribute("aria-label", "Send");
  const composeTools = el("div", "pc-compose-tools"); composeTools.append(audience);
  form.append(attach, picker, input, send);
  const bar = el("nav", "pc-rooms"); bar.hidden = true;
  root.replaceChildren(bar, head, approvals, log, tray, composeTools, form);
  const sizeInput = () => { input.style.height = "auto"; input.style.height = Math.min(140, input.scrollHeight) + "px"; };
  const richReplies = mountPeopleRich({ root, log,
    prefill(text, agent) {
      if (input.value.trim()) { toast?.("Your draft is still in the message box."); return; }
      input.value = (/^@(ai|claude|codex)\b/i.test(text) || !agent ? "" : `@${agent} `) + String(text).slice(0, 8000);
      sizeInput(); input.focus({ preventScroll: true });
    },
    resize() { if (nearBottom()) log.scrollTop = log.scrollHeight; },
    store: createPeopleStoreClient({ base, accessEpoch: () => me ? generation : null }),
  });
  const mountReplies = () => requestAnimationFrame(() => richReplies.mount());
  function setAudience(value) {
    privateDraft = me === "owner" && value === true;
    audience.textContent = privateDraft ? "Only you" : "Shared";
    audience.setAttribute("aria-pressed", String(privateDraft));
    audience.title = privateDraft ? "Only you can read this message and its agent reply" : "Everyone in this room can read this message and its agent reply";
  }
  audience.onclick = () => setAudience(!privateDraft);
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
      const card = el("article", "pc-permission"), title = el("strong", "", `${proposal.name || names[proposal.requester] || "Guest"} requested ${proposal.agent === "codex" ? "Codex" : proposal.agent === "ai" ? "Local AI" : "Claude"}`);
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
      const label = el("span", "", `${grant.name || names[grant.requester] || "Guest"} · ${grant.agent === "codex" ? "Codex" : grant.agent === "ai" ? "Local AI" : "Claude"} owner tools this session`);
      if (grant.expiresAt) label.title = `Until ${new Date(grant.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, or when ended`;
      card.append(label);
      if (me === "owner") { const button = el("button", "", "End access"); button.type = "button"; button.onclick = () => permissionAction(grant.id, grant.version ?? permissions.version, "revoke", button); card.append(button); }
      approvals.append(card);
    }
    approvals.hidden = !approvals.children.length;
  }
  function paintFiles() {
    tray.replaceChildren(); tray.hidden = !attachments.length;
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
    const chip = (label, id) => { const b = el("button", "pc-room", label); b.type = "button"; if ((id ?? null) === room) b.setAttribute("aria-current", "true"); b.onclick = () => switchRoom(id ?? null); return b; };
    const knock = (k) => { const b = el("button", "pc-room pc-knock", `Let ${k.code} in`); b.type = "button"; b.onclick = async () => { b.disabled = true; const r = await post("/local/door/approve", { code: k.code }); if (!r.ok) toast?.((await r.json()).error); paintRooms(); }; return b; };
    bar.replaceChildren(...waiting.map(knock), ...levelUps.map(lvl), ...(roomList.length ? [chip("Members"), ...roomList.map((g) => chip(g.name, g.id))] : []));
  }
  function switchRoom(id) { if (id === room) return; generation++; clearFiles(); input.value = ""; sizeInput(); room = id; me = null; attach.hidden = true; audience.hidden = true; setAudience(false); permissions = { version: -1, pending: [], grants: [] }; approvals.hidden = true; approvals.replaceChildren(); setRunning(null); messages = []; es?.close(); es = null; richReplies.cleanup(); log.replaceChildren(); load(); paintRooms(); }

  function setRunning(value) {
    const next = value && (value.visibility !== "owner" || me === "owner") ? value : null;
    if (next?.id !== running?.id) { runningSince = next ? Date.now() : null; stopping = false; }
    running = next; const suffix = running?.visibility === "owner" ? " · only you" : "";
    work.textContent = running ? stopping ? `Stopping${suffix}` : `${running.provider === "codex" ? "Codex" : running.provider === "claude" ? "Claude" : "Local AI"} working${suffix}` : "";
    stop.hidden = !running || me !== "owner" || !running.ownerDirected; stop.disabled = stopping;
  }
  stop.onclick = async () => {
    if (!running || me !== "owner") return;
    const epoch = generation, id = running.id; stop.disabled = true;
    try { const response = await post(`${base}/stop${q()}`, { id }); const result = await response.json(); if (!response.ok) throw new Error(result.error ?? "Couldn't stop"); if (epoch === generation && running?.id === id) { stopping = true; setRunning(running); } }
    catch (error) { toast?.(error.message); }
    finally { if (epoch === generation && !stopping) stop.disabled = false; }
  };

  const BOTS = ["system", "ai", "claude", "codex"];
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
    row.dataset.message = m.id; row.dataset.room = room ?? ""; row.dataset.agent = ["ai", "claude", "codex"].includes(m.from) ? m.from : ""; row.dataset.private = String(m.visibility === "owner" && me === "owner");
    row.dataset.store = String(m.kind === "ai" && (m.visibility === "owner" ? me === "owner" : m.ownerDirected === true));
    if (m.from !== me && m.from !== "system") row.append(el("span", "pc-name", m.from === "ai" ? "Local AI" : m.name));
    if (m.visibility === "owner") row.append(el("span", "pc-private", "Only you"));
    const b = el("div", "pc-bubble", m.text); b.title = time(m.at);
    const markup = peopleAgentMarkup(m, me);
    if (markup != null) { b.classList.add("pc-rich", "ct-text"); b.innerHTML = markup; }
    row.append(b, el("span", "pc-time", time(m.at)));
    return row;
  }
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  function add(m) { if (messages.some((x) => x.id === m.id) || m.visibility === "owner" && me !== "owner") return; messages.push(m); const follow = nearBottom() || m.from === me; log.querySelector(".pc-empty")?.remove(); log.append(bubble(m)); mountReplies(); if (follow) log.scrollTop = log.scrollHeight; }
  function paintAll() { richReplies.cleanup(); const visible = messages.map(bubble).filter(Boolean); log.replaceChildren(...(visible.length ? visible : [el("p", "pc-empty", emptyText)])); log.scrollTop = log.scrollHeight; paintStatus(); mountReplies(); }

  async function load() {
    const epoch = generation;
    try {
      const r = await fetch(`${base}/history${q()}`, { cache: "no-store" }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "unavailable");
      const d = await r.json(); if (epoch !== generation) return; me = d.me; attach.hidden = me !== "owner"; audience.hidden = me !== "owner"; setAudience(privateDraft); names = d.names; messages = d.messages; presence = d.presence; setRunning(d.running); setPermissions(d.permissions); paintAll(); connect();
    } catch (e) { if (epoch !== generation) return; status.textContent = "can't connect · " + e.message; clearTimeout(retry); retry = setTimeout(load, 10_000); }
  }
  function connect() {
    const epoch = generation;
    es?.close(); es = new EventSource(`${base}/stream${q()}`);
    es.onmessage = (e) => { if (epoch !== generation) return; let ev; try { ev = JSON.parse(e.data); } catch { return; } if (ev.type === "message") { add(ev.message); if (ev.message.from !== me && document.hidden && (ev.message.visibility !== "owner" || me === "owner")) toast?.(`${ev.message.name}: ${ev.message.text.slice(0, 60)}`); } if (ev.type === "presence") { presence = ev.presence; paintStatus(); } if (ev.type === "agent-state") setRunning(ev.running); if (ev.type === "permissions") setPermissions(ev.permissions); };
    es.onerror = () => { status.textContent = "reconnecting…"; };
  }
  input.addEventListener("input", () => {
    sizeInput();
    if (Date.now() - typingSent > 3000 && input.value.trim()) { typingSent = Date.now(); post(`${base}/presence${q()}`, { typing: true }).catch(() => {}); }
  });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer:fine)").matches) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); const text = input.value.trim(); if (sending || !text && !attachments.length) return;
    const epoch = generation;
    const target = `${base}/send${q()}`; sending = true; send.disabled = true; attach.disabled = true;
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
      const r = await post(target, { text: peoplePromptWithFiles(text, paths), ...(me === "owner" && privateDraft ? { visibility: "owner" } : {}) }); const d = await r.json(); if (!r.ok) throw new Error(d.error);
      if (epoch === generation) { if (input.value.trim() === text) input.value = ""; sizeInput(); clearFiles(); add(d.message); }
    }
    catch (err) { if (epoch === generation && err.name !== "AbortError") toast?.("Didn't send: " + err.message); }
    finally { sending = false; send.disabled = false; attach.disabled = false; if (epoch === generation) input.focus(); }
  });
  setInterval(() => { if (active && me) paintStatus(); }, 30_000);
  setInterval(() => { if (active) paintRooms(); }, 8000);

  return {
    send(text) { input.value = text; form.requestSubmit(); },
    show() { root.hidden = false; root.style.display = "flex"; active = true; paintRooms(); if (!me) load(); else if (!es || es.readyState === 2) connect(); mountReplies(); richReplies.visibility(); setTimeout(() => (log.scrollTop = log.scrollHeight), 0); },
    hide() { active = false; root.hidden = true; root.style.display = "none"; richReplies.visibility(); },
    isWorking: () => !!running,
    hasPendingInput: () => !!input.value.trim() || !!attachments.length || sending,
    currentTab: () => "people",
    pagerInfo: () => ({ n: 0, at: -1 }),
    page() {}, openPanel() {},
    status: () => ({ working: !!running, label: running ? `${running.provider} working` : "", since: runningSince, steps: 0, title: names[others()[0]] ?? "People" }),
    lock() { generation++; es?.close(); es = null; clearTimeout(retry); me = null; attach.hidden = true; audience.hidden = true; setAudience(false); permissions = { version: -1, pending: [], grants: [] }; approvals.hidden = true; approvals.replaceChildren(); setRunning(null); messages = []; clearFiles(); input.value = ""; sizeInput(); richReplies.cleanup(); log.replaceChildren(); root.hidden = true; root.style.display = "none"; },
  };
}
