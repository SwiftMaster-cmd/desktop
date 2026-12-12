// Made-up data for the public twin. Every value here is invented; dates are relative to "now" so the
// demo always looks current. Writes are kept in memory for the visit only.
const now = Date.now();
const H = 36e5, D = 24 * H;
const iso = (t) => new Date(t).toISOString();
const at = (dayOffset, hour, min = 0) => { const d = new Date(now + dayOffset * D); d.setHours(hour, min, 0, 0); return d.toISOString(); };
const fence = (lang, body) => "```" + lang + "\n" + body.trim() + "\n```";

// ---------- notes & shortcuts ----------
let items = [
  { id: "n1", kind: "note", title: "Devlog ideas", workspace: "Personal", pinned: true, color: "blue", content: "- Two AIs share one laptop\n- The overnight queue\n- Sleep graph from the ring\n- TV mode on the big monitor", updatedAt: iso(now - 2 * H), createdAt: iso(now - 9 * D), version: 3 },
  { id: "n2", kind: "note", title: "Groceries", workspace: "Personal", pinned: true, color: "blue", content: "Eggs, rice, chicken thighs, frozen veg, coffee", updatedAt: iso(now - 26 * H), createdAt: iso(now - 3 * D), version: 2 },
  { id: "n3", kind: "note", title: "Car: oil change at 62k", workspace: "Personal", color: "blue", content: "Last change at 57,200. Due around 62k.", updatedAt: iso(now - 3 * D), createdAt: iso(now - 20 * D), version: 1 },
  { id: "n4", kind: "note", title: "Gift ideas", workspace: "People", color: "blue", content: "Mom: photo book. Sam: climbing day pass.", updatedAt: iso(now - 5 * D), createdAt: iso(now - 12 * D), version: 4 },
  { id: "l1", kind: "link", title: "Work schedule", workspace: "Work", color: "teal", content: "https://example.com/schedule", pinned: true, updatedAt: iso(now - 4 * D), createdAt: iso(now - 30 * D), version: 1 },
  { id: "l2", kind: "link", title: "Project repo", workspace: "Personal", color: "teal", content: "https://example.com/repo", updatedAt: iso(now - 6 * H), createdAt: iso(now - 15 * D), version: 1 },
];

// ---------- plan ----------
const events = [
  { id: "e1", title: "Shift · Store", startAt: at(0, 13), endAt: at(0, 22), version: 1 },
  { id: "e2", title: "Gym", startAt: at(1, 10), endAt: at(1, 11), version: 1 },
  { id: "e3", title: "Shift · Store", startAt: at(1, 13), endAt: at(1, 22), version: 1 },
  { id: "e4", title: "Record devlog", startAt: at(4, 11), endAt: at(4, 12), version: 1 },
  { id: "e5", title: "Dinner with Sam", startAt: at(2, 18, 30), endAt: at(2, 20), version: 1 },
];
const reminders = [
  { id: "r1", title: "Pay phone bill", dueAt: at(0, 23), completed: false, version: 1 },
  { id: "r2", title: "Return library book", dueAt: at(-1, 17), completed: false, version: 1 },
  { id: "r3", title: "Post Thursday Short", dueAt: at(1, 9), completed: false, version: 1 },
];

// ---------- chats ----------
const v1 = fence("view", `<script>
kit.checks([["ok","Twin builds","same code"],["ok","Privacy scan","clean"],["ok","Fake data","everywhere"]]);
kit.flow(["Private Desktop -> real data, stays home","Every ship -> twin rebuild","Twin -> public link + YouTube"]);
kit.know({"Should know":["**One codebase:** the twin is the real app with every server call answered by made-up data in the browser."],"Can know":["**Scan:** the build fails if it finds an email, a home folder, a key or a private word."]});
</script>`);
const v2 = fence("view", `<script>
kit.stats([["6h 48m","avg sleep","warn"],["7h 30m","goal"],["58","resting HR","ok"]]);
kit.chart("bar","Sleep per night",[["Fri","6.2h"],["Sat","7.9h"],["Sun","7.4h"],["Mon","6.1h"],["Tue","6.5h"],["Wed","6.9h"],["Thu","6.6h"]]);
kit.know({"Should know":["**Pattern:** work nights run about an hour short. Lights out by 12:30 closes most of the gap."],"Can know":["**Source:** the ring's sleep stages, synced every morning."]});
</script>`);
const v3 = fence("view", `<script>
kit.title("This week","Mon–Sun");
kit.stats([["$86","spent of $125","ok"],["4","shifts"],["1","day off left"]]);
kit.rows([{title:"Thu · Shift 1–10pm",meta:"Store"},{title:"Fri · Gym 10am, Shift 1–10pm"},{title:"Sat · Dinner with Sam 6:30",tone:"ok"},{title:"Mon · Record devlog",meta:"day off"}]);
kit.know({"Should know":["**Money:** $39 left this week, about $13 a day."],"Can know":["**Plan:** pulled from your calendar and card history."]});
</script>`);
const conversations = {
  "demo-twin": { title: "Build a public twin of this site", updatedAt: iso(now - 40 * 60e3), messages: [
    { role: "user", text: "I want to publish the development of this site. Can we make a public copy with fake data?" },
    { role: "tool", name: "Bash", input: { command: "git log --oneline | wc -l", description: "Count commits" } },
    { role: "tool", name: "Write", input: { file_path: "twin/shim.mjs" } },
    { role: "tool", name: "Bash", input: { command: "node scripts/build-twin.mjs", description: "Build twin and run privacy scan" } },
    { role: "assistant", text: "The twin is built: the same app, with every server call answered by made-up data.\n\n" + v1 },
  ] },
  "demo-sleep": { title: "How did I sleep this week?", updatedAt: iso(now - 9 * H), messages: [
    { role: "user", text: "How did I sleep this week?" },
    { role: "tool", name: "Bash", input: { command: "curl localhost/health/sleep?days=7", description: "Read 7 nights of sleep" } },
    { role: "assistant", text: "A bit short: 6h 48m on average against your 7h 30m goal, mostly on work nights.\n\n" + v2 },
  ] },
  "demo-week": { title: "Plan my week", updatedAt: iso(now - 30 * H), messages: [
    { role: "user", text: "Plan my week" },
    { role: "tool", name: "Read", input: { file_path: "calendar/this-week.json" } },
    { role: "assistant", text: "Four shifts, one day off left, and you're under budget so far.\n\n" + v3 },
  ] },
};

// Live replies: a short scripted run so visitors can try the chat without a real AI behind it.
function demoReply(prompt) {
  const p = String(prompt).toLowerCase();
  if (/sleep|tired|rest/.test(p)) return { steps: [["Bash", "Read 7 nights of sleep"]], text: conversations["demo-sleep"].messages.at(-1).text };
  if (/week|plan|schedule|money|budget|spend/.test(p)) return { steps: [["Read", "calendar/this-week.json"]], text: conversations["demo-week"].messages.at(-1).text };
  return { steps: [["Read", "README.md"], ["Bash", "Check the demo"]], text: "This is the public demo, so there's no AI connected here. In the real Desktop this message goes to Claude on the laptop, which can read files, run commands and reply with live views like this one.\n\n" + fence("view", `<script>
kit.checks([["ok","Demo","made-up data"],["wait","Real AI","private Desktop only"]]);
kit.steps(["Try: How did I sleep?","Try: Plan my week","Open the TV view at ?tv=1"]);
kit.know({"Should know":["**Why no live AI:** it would cost money per visitor and could be abused, so the demo answers from a script."],"Can know":["**Built in public:** new episodes twice a week."]});
</script>`) };
}
function streamReply(prompt, sessionId) {
  const r = demoReply(prompt), enc = new TextEncoder();
  const lines = [{ type: "local_run", runId: "demo-" + now }, { type: "system", session_id: sessionId }];
  r.steps.forEach(([name, label], i) => {
    const input = name === "Bash" ? { command: "…", description: label } : { file_path: label };
    lines.push({ type: "assistant", message: { content: [{ type: "tool_use", id: "t" + i, name, input }] } });
    lines.push({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t" + i }] } });
  });
  for (const chunk of r.text.match(/[\s\S]{1,40}/g)) lines.push({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: chunk } } });
  lines.push({ type: "result", result: r.text, duration_ms: 2400 });
  const convo = conversations[sessionId] ??= { title: String(prompt).slice(0, 60), updatedAt: iso(Date.now()), messages: [] };
  convo.messages.push({ role: "user", text: prompt }, ...r.steps.map(([name, label]) => ({ role: "tool", name, input: { description: label } })), { role: "assistant", text: r.text });
  convo.updatedAt = iso(Date.now());
  let i = 0;
  return new Response(new ReadableStream({
    async pull(c) {
      if (i >= lines.length) return c.close();
      await new Promise((ok) => setTimeout(ok, lines[i].type === "stream_event" ? 25 : 450));
      c.enqueue(enc.encode(JSON.stringify(lines[i++]) + "\n"));
    },
  }), { headers: { "content-type": "application/x-ndjson" } });
}
const sessions = () => Object.entries(conversations).map(([id, c]) => ({ id, title: c.title, running: false, updatedAt: c.updatedAt })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

// The fourth chat has its own conversations and no file/tool access. Its scripted stream uses
// the same lifecycle as the private Ollama bridge, including Stop and transcript recovery.
const localConversations = new Map(), localRuns = new Map();
const localJson = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const localWait = (ms, signal) => new Promise((resolve) => {
  const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
  const timer = setTimeout(finish, ms);
  if (signal.aborted) finish(); else signal.addEventListener("abort", finish, { once: true });
});
function localStream(prompt, givenSessionId, viewerSignal) {
  const text = String(prompt ?? "").trim();
  if (!text) return localJson({ error: "Type a message first." }, 400);
  const sessionId = /^[0-9a-f-]{36}$/i.test(givenSessionId ?? "") ? givenSessionId : crypto.randomUUID();
  if (localRuns.has(sessionId)) return localJson({ error: "Still answering the last message." }, 409);
  const convo = localConversations.get(sessionId) ?? { title: text.replace(/\s+/g, " ").slice(0, 60), updatedAt: iso(Date.now()), messages: [] };
  localConversations.set(sessionId, convo);
  convo.messages.push({ role: "user", text });
  const answer = "This is a scripted Local AI reply in the public demo. The private chat uses your configured Ollama model. I can help explore an idea or draft a message using the text you share here.";
  const runId = crypto.randomUUID(), abort = new AbortController();
  const run = { runId, sessionId, abort, controller: null };
  localRuns.set(runId, run); localRuns.set(sessionId, run);
  const enc = new TextEncoder();
  const send = (value) => { if (run.controller) try { run.controller.enqueue(enc.encode(JSON.stringify(value) + "\n")); } catch { run.controller = null; } };
  const detach = () => { if (run.controller) try { run.controller.error(new DOMException("Viewer disconnected", "AbortError")); } catch {} run.controller = null; };
  return new Response(new ReadableStream({
    start(controller) {
      run.controller = controller;
      if (viewerSignal?.aborted) detach(); else viewerSignal?.addEventListener("abort", detach, { once: true });
      send({ type: "local_run", runId }); send({ type: "system", session_id: sessionId });
      void (async () => {
        let received = "";
        try {
          for (const piece of answer.match(/[\s\S]{1,24}/g) ?? []) {
            await localWait(160, abort.signal);
            if (abort.signal.aborted) break;
            received += piece;
            send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } });
          }
          if (received) convo.messages.push({ role: "assistant", text: received });
          convo.updatedAt = iso(Date.now());
          if (abort.signal.aborted) send({ type: "local_error", error: "Stopped." });
          send({ type: "result", result: received, is_error: abort.signal.aborted && !received, duration_ms: 1600 });
        } finally {
          localRuns.delete(runId); localRuns.delete(sessionId);
          viewerSignal?.removeEventListener("abort", detach);
          if (run.controller) try { run.controller.close(); } catch {}
          run.controller = null;
        }
      })();
    },
    cancel() { run.controller = null; }, // leaving a viewer does not cancel the laptop's answer
  }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}
function localRoute({ method, url, body, signal }) {
  const sub = url.pathname.slice("/local/ollama".length);
  if (!sub && method === "POST") return localStream(body?.prompt, body?.sessionId, signal);
  if (sub === "/sessions" && method === "GET") return { sessions: [...localConversations].map(([id, convo]) => ({ id, title: convo.title, updatedAt: convo.updatedAt, running: localRuns.has(id) })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  if (sub === "/history" && method === "GET") return { messages: localConversations.get(url.searchParams.get("id"))?.messages ?? [], running: localRuns.has(url.searchParams.get("id")) };
  if (sub === "/stop" && method === "POST") { (localRuns.get(body?.runId) ?? localRuns.get(body?.sessionId))?.abort.abort(); return ok; }
  if (sub === "/brief" && method === "POST") return { brief: "" };
  if (sub === "/rename" && method === "POST") {
    const convo = localConversations.get(body?.id), title = String(body?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!convo) return localJson({ error: "Conversation not found." }, 404);
    if (!title) return localJson({ error: "Give it a name." }, 400);
    convo.title = title; return { ok: true, title };
  }
  return localJson({ error: "Not found." }, 404);
}

// ---------- laptop, sources, wall ----------
const sources = [
  { id: "onepay", name: "Bank", status: "available", stale: false, lastSuccessAt: iso(now - 40 * 60e3) },
  { id: "immich", name: "Photos", status: "available", stale: false, lastSuccessAt: iso(now - 2 * H) },
  { id: "health", name: "Sleep ring", status: "available", stale: false, lastSuccessAt: iso(now - 7 * H) },
];
const wall = () => ({
  at: iso(Date.now()), tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  next: { start: at(1, 13), end: at(1, 22), ot: false, where: "Store", now: false },
  upcoming: [
    { at: at(0, 23, 30), title: "Wind down", color: "blue", content: "Bed at 12:30 AM" },
    { at: at(1, 9), title: "Post Thursday Short", color: "blue", content: "Draft is ready" },
    { at: at(1, 12, 30), title: "Time to get ready", color: "blue", content: "Shift starts 1:00 PM" },
  ],
  cash: { syncedAt: iso(now - 40 * 60e3), today: 11.4, week: 86, dayCap: 18, weekCap: 125, lines: [{ name: "Food", cap: 60, spent: 41 }, { name: "Gas", cap: 40, spent: 28 }, { name: "Other", cap: 25, spent: 17 }], bets: 0 },
  sleep: { last: 396, avg: 408, goal: 450, nights: 7 },
  ot: { done: 1, total: 2, next: at(5, 13).slice(0, 10) },
});
const store = new Map();

const ok = { ok: true };
export const routes = [
  ["/api/auth", () => ({ configured: true, authenticated: true, firebase: true })],
  ["/api/items", ({ method, body }) => {
    if (method === "GET") return { items };
    const item = { ...body, id: "n" + Math.random().toString(36).slice(2, 8), version: 1, createdAt: iso(Date.now()), updatedAt: iso(Date.now()) };
    items = [item, ...items]; return { item };
  }],
  [/^\/api\/items\/([\w-]+)$/, ({ method, body, params: [id] }) => {
    const cur = items.find((i) => i.id === id); if (!cur) return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    const next = { ...cur, ...body, id, version: cur.version + 1, updatedAt: iso(Date.now()), ...(method === "DELETE" ? { archived: true } : {}) };
    items = items.map((i) => (i.id === id ? next : i)); return { item: next };
  }],
  [/^\/api\/items\/[\w-]+\/history$/, () => ({ revisions: [] })],
  ["/api/organizer", () => ({ events, reminders })],
  [/^\/api\/(reminders|events)/, ({ method }) => (method === "GET" ? { records: [] } : { record: {} })],
  ["/api/contacts", () => ({ contacts: [
    { id: "c1", name: "Sam Rivera", note: "Climbing friend", version: 1 },
    { id: "c2", name: "Mom", note: "Sunday calls", version: 1 },
    { id: "c3", name: "Jordan Lee", note: "Shift lead", version: 1 },
  ], qualities: [] })],
  ["/api/chatgpt-link", () => ({ linked: false })],
  ["/api/data-hub", () => ({ hub: { state: "running", online: true, lastSeenAt: iso(now - 30e3), localUrl: "#" }, systemReport: { latest: { cpuPercent: 14, receivedAt: iso(Date.now() - 20e3) } }, sources })],
  [/^\/api\/icloud/, () => ({ connected: true })],
  ["/api/onepay", () => ({ enabled: true, lastSyncAt: iso(now - 40 * 60e3), accountScope: "demo", version: 7, notice: "Read-only. Demo data.", sources: {}, receipts: [],
    snapshots: {
      accounts: { title: "Accounts", status: "available", lastSuccessAt: iso(now - 40 * 60e3), coverage: "Checking and savings", data: { checking: { title: "Checking", balance: "$412.18" }, savings: { title: "Savings", balance: "$1,250.00" } } },
      spending: { title: "This week's spending", status: "available", lastSuccessAt: iso(now - 40 * 60e3), coverage: "Card purchases", data: { food: "$41.20", gas: "$28.00", other: "$16.80", total: "$86.00 of $125" } },
    } })],
  ["/local/status", () => ({ available: true, version: "demo", terminals: [] })],
  ["/local/update-status", () => ({ state: "current", mode: "manual", automaticRefresh: false, bootBuildId: "demo", pendingBuildId: null })],
  ["/local/claude/sessions", () => ({ sessions: sessions() })],
  ["/local/codexchat/sessions", () => ({ sessions: [] })],
  ["/local/together/sessions", () => ({ sessions: [] })],
  [/^\/local\/ollama(?:\/(sessions|history|stop|rename|brief))?$/, localRoute],
  [/^\/local\/(claude|codexchat|together)\/history$/, ({ url }) => ({ messages: conversations[url.searchParams.get("id")]?.messages ?? [], running: false })],
  [/^\/local\/(claude|codexchat|together)$/, ({ method, body }) => method === "POST" ? streamReply(body?.prompt ?? "", body?.sessionId || "demo-" + Math.random().toString(36).slice(2, 8)) : undefined],
  [/^\/local\/(claude|codexchat|together)\/(stop|rename)$/, () => ok],
  ["/local/notify/wall", wall],
  ["/local/agents/tasks", () => ({ tasks: [] })],
  ["/local/resources", () => ({ ok: true, sessions: [], totals: {} })],
  ["/local/term", () => new Response(JSON.stringify({ error: "The terminal is off in the demo." }), { status: 403 })],
  ["/local/store", ({ method, url, body }) => {
    if (method === "GET") return { data: store.get(url.searchParams.get("ns")) ?? {} };
    const ns = body?.ns, cur = store.get(ns) ?? {};
    if (body?.op === "set") cur[body.key] = body.value;
    store.set(ns, cur); return ok;
  }],
  ["/local/people/history", () => ({ me: "owner", names: { owner: "You", gabe: "Sam" }, presence: { gabe: { name: "Sam", online: true, typing: false, lastSeen: iso(Date.now()) } }, messages: [
    { id: "p1", from: "gabe", name: "Sam", text: "Moving $100 into my paper book, sent the request", at: iso(now - 14 * 60e3) },
    { id: "p2", from: "owner", name: "You", text: "Got it, approve T-3f9a21", at: iso(now - 13 * 60e3) },
    { id: "p3", from: "gabe", name: "Sam", text: "approve T-3f9a21", at: iso(now - 12 * 60e3) },
    { id: "p4", from: "system", name: "system", text: "Sam approved T-3F9A21. Done: T-3f9a21 approved by both. $100 added to Sam's book.", at: iso(now - 12 * 60e3) },
    { id: "p5", from: "owner", name: "You", text: "@ai what should we try first with $100 each?", at: iso(now - 5 * 60e3) },
    { id: "p6", from: "ai", name: "Local AI", text: "Start simple: each buy one broad ETF (like VTI) and compare against a few hand-picked stocks over a month.", at: iso(now - 5 * 60e3) },
  ] })],
  ["/api/intelligence-heartbeat", () => ({ status: "idle", lastRunAt: iso(now - 3 * H), items: [] })],
];
