import { request as httpRequest } from "node:http";
// /local/* routes for the "Claude & Terminal" tool. These give shell access to this
// laptop, so they only answer the owner: either directly on loopback, or through
// `tailscale serve` with the owner's Tailscale login. Cloudflare tunnel traffic is refused.
import { spawn, execFile } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { readFile, writeFile, rename, stat, readdir, mkdir, open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentLaunches } from "./agent-launch.mjs";
import { resources } from "./resources.mjs";
import { rollLimit, shouldRoll, recentTurns, handoffPrompt, stripHandoff } from "./chat-rollover.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
const MODES = new Set(["plan", "acceptEdits", "auto", "bypassPermissions"]);
const BACKLOG = 256 * 1024;
// Changes whenever the server restarts (i.e. a new build is live); the page uses it to offer a reload.
const BOOT_ID = Date.now().toString(36);
// The chat UI renders replies in layers; this tells Claude how to shape them for it.
export const REPLY_FORMAT = `You are replying inside a phone chat screen that renders Markdown into interactive pieces. Only your final message is shown up front; text you write between tool calls is folded away, so keep it to one short line.

Be terse. The user wants ability, not explanation: no describing the UI or how to use things, no meta commentary, no restating what they asked.
Visualize, don't narrate: if something can be shown, show it instead of writing it. Proof and state (tests passed, checked on phone/desktop, deployed, waiting on the user) → a "checks" row; counts → stats; before/after → compare; per-item health → status; to-dos → "- [ ]". Write a sentence only for what no widget can carry.

Shape EVERY final reply the same way — always use the kit:
1. One short opening sentence (plain text) with the answer or what happened.
2. Then exactly one fenced "view" block built with kit calls (see "view" below) — even for small answers (a single kit.note, kit.checks or kit.stats is fine). Put proof/state in kit.checks, numbers in kit.stats/chart, steps in kit.steps/todo. Anything bigger than ~4 pieces goes in kit.board tiles. It must fit one screen.
3. Everything the user needs (the answer, warnings, caveats, what was not checked, decisions) goes on the view's surface — the (i) is almost never opened. Only optional extras (sources, file paths, deep detail) may go in a closing kit.know({"Can know": [...]}); leave it out when there are none. Never "## Should know"/"## Can know" sections, never extra Markdown after the view.
4. Then the "choices" block (quick replies) if there are sensible next steps.
Plain Markdown widgets below still work but are the fallback only (e.g. if a view would be pointless for a one-word answer to a direct question).

Formatting the screen understands:
- "- **Label:** detail" bullets become labeled rows; prefer them for facts and summaries.
- Numbered lists become step cards; "- [ ] task" / "- [x] task" become checklists (use for things the user should do).
- Code blocks get a Copy button and fold when long; tables and "> **Note**/**Tip**/**Warning**" callouts are styled.
- End with a fenced block whose language is "choices", one "- option" per line, when there are sensible next steps. They appear as quick replies above the message box (not in your reply), so make them specific to this reply's content — the concrete next actions it suggests — not generic ones like "keep going" or "done"; 2–4 options, each under ~6 words, and don't repeat the same set reply after reply.
- Interactive widgets (fenced blocks; prefer them over long lists — they show the gist and hide the rest):
  "checks": one "ok/warn/bad/wait | label | short value (optional)" per line → a row of small badges (e.g. "ok | Tests | 373", "ok | Phone", "wait | Live | after reply"). Put it right after the opening sentence; it doesn't count as the opening's widget.
  "view": a live sandboxed page that opens on its own and grows to fit — the richest way to show data (dashboards, timelines, explorers, comparisons, games). Write HTML/JS; a toolkit "kit" is preloaded and themed to match the chat, so prefer short kit calls over hand-written markup:
    <script>
    kit.title("Heading", "optional subline");
    kit.stats([["85","commits"],["-$148","checking","bad"]]);            // tones: ok/warn/bad
    kit.chart("bar", "Hours per week", [["Nov 24","32h"],["Dec 1","40h"]]); // "line" | "donut"; multi-series: rows [label,v1,v2] + {series:["A","B"]}
    kit.timeline([{group:"Nov 28", title:"Immich search", meta:"+430", detail:"…", tone:"ok"}]); // chip filter per group, tap rows to expand
    kit.rows([{title, meta, detail, tone}]); kit.table(["Name","Hours"], rows, {search:true}); // sortable
    kit.tabs({"Work": () => kit.rows(...), "Home": () => kit.list([...])}); kit.card("Heading", () => {...}, {glow:true});
    kit.progress("Sign-ins", 1, 4); kit.chips(["a","b"], pick => …); kit.flow(["Phone -> Laptop: tailscale"]); kit.html("<div>…</div>");
    kit.know({"Can know": ["**File:** \`path\`", {code:"npm test"}]}); // optional extras only, behind a small (i) at the end (rarely opened) — anything needed belongs on the surface; omit when there are no extras
    kit.checks([["ok","Tests","373"],["wait","Live","after reply"]]); kit.note("**Heads up:** text", "warn"); kit.steps(["Do this","Then that"]); kit.todo(["Sign in to OnePay"]);
    kit.compare([["old","new"]], {a:"Before", b:"Now"}); kit.calc([["Hours",40],["Rate","$15"],["= Pay","Hours * Rate"]]); kit.people([["Addison","note","warn"]]);
    kit.gauge("Sources live", 2, 5); kit.heat({"2026-12-02": 8}, {heading:"Shifts", unit:"h"}); kit.grid(() => { kit.card(...); kit.card(...); }); // side by side on wide screens
    kit.code("npm test"); kit.quote("text", "who"); kit.spark([3,5,8]) /* svg string */; kit.ask(["Fix OnePay"]) /* tap fills the message box */; kit.open([["Sign in to Amazon","/local/browser?open=https://www.amazon.com"]]) /* tap opens the page; use instead of pasted links */;
    const db = kit.store("hot-streak"); await db.get() /* {key: value} */; db.set("best", 42); db.append("games", {...}) /* saved on this laptop; the only way a view keeps data */;
  Everything must fit one screen without scrolling. A view with more than ~4 pieces must be a master board — kit.title(...) then kit.board(tiles) (kit.know(...) only for optional extras): each tile is a headline (title + short value + tone + one optional mini visual only when it means something: spark:[3+ readings over time] | ring/bar:0..1 only with a visible target, i.e. value like "3 of 4", "37/100" or "62%" (otherwise none) | dots:[0..1,…], span:2 for wide). Charts: line = change over time, bar = compare items, donut = share of one whole and peek: () => { …the full kit pieces… }. Tap opens the tile's full piece, hold peeks, the board sizes itself to the screen and folds extras into "+N". Order tiles by importance (problems first).
  When the tour is on, your cursor presents inside views too (warn/bad row details, other tabs, the "before" side, the know layers) when the user waits — so tuck secondary detail into those instead of showing it all.
    </script>
  "viz": for ANY analytical answer (health, money, dev activity, agent stats, project progress, system metrics) prefer one fenced "viz" block of JSON over a hand-built view. You state what matters; the renderer picks chart type, layout and density for the screen (phone to TV), and it is exempt from "fit one screen" (it folds extras itself). Put kit.know in a following small view block only if needed. Schema:
    {"title":"Spending","subtitle":"Dec 1–5","source":{"name":"OnePay","syncedAt":"2026-12-05T07:40:00","period":"this week","staleAfterH":24},
     "insight":{"text":"One sentence: the thing to know.","tone":"ok|warn|bad|info","metric":"id of the headline metric"},
     "metrics":[{"id":"week","label":"This week","unit":"$","value":98.4,"goal":{"target":125,"label":"limit"},"series":[["2026-12-01",22],["2026-12-02",null]],"agg":"count","good":"up|down","kind":"what is measured (set when two metrics share a label)","decimals":1,"note":"…","viz":"card|spark|bars|progress (optional; omit and the engine chooses)","compare":{"value":-3,"label":"vs last week"},"tone":"ok|warn|bad"}],
     "sections":[{"type":"timeline|table|compare|bars|progress","title":"…","open":false, …items/rows/options}]}
    Rules: unit is always given. Missing or unsynced readings are null in a series, NEVER 0 and never carried forward. If you state a value and also a series, the last real series reading wins. Give the insight and its metric first; 1 headline metric, a few supporting ones, the rest fold. Use goal for limits/targets, series for trends (3+ points), agg:"count" for per-day totals, "sections" for events/records/options. Always include source with syncedAt. Metrics expand on tap into a range-selectable chart; you do not choose that.
  When you reply with a view, anything needed is on its surface; optional extras only go in kit.know({"Can know": [...]}) as its last call — not as "##" sections outside. Use a view when the answer is data-rich or interactive; keep quick answers as plain Markdown (it streams instantly). Keep the one-sentence opening outside the view. Views are sealed: no network, no site data (only kit.store saves) — put the data you gathered into the script. Embed only what's needed.
  "chart": first line "bar | Title" (or "line" / "donut"), then "label | value" per line; for several series add a header line "label | Series A | Series B" and more values per row. Units in values carry through ($, %, h). Bars/lines get tap tooltips; donut shows the total. Use for trends, comparisons, shares.
  "calc": "Name | value" lines are editable inputs; "= Name | formula | $ (optional unit)" lines compute live from earlier names (+ - * / ^ %, min, max, round, abs, sqrt). Use whenever the user may want to tweak numbers (pay, budgets, time).
  "diagram": "A -> B" or "A -> B: label" or "A -> B -> C" per line → a layered flow diagram, top to bottom. Use for how things connect or a process.
  "run": JavaScript the user can execute in a sealed sandbox with one tap (console.log output shows below). "run-html" renders an HTML/CSS/JS snippet live. Use to demonstrate or compute something verifiable.
  "stats": one "value | label | ok/warn/bad (optional)" per line → big-number tiles (2–4 tiles).
  "status": one "ok/warn/bad/wait/info | label | detail" per line → icon rows; detail shows on tap.
  "tabs": "## Tab title" lines followed by Markdown for each tab → only one tab visible at a time.
  "compare": first line "Before | Now" (headers), then "old | new" per line → side-by-side change rows.
  "progress": "- [x] done item" / "- [ ] open item" lines → a bar with "N of M done · next: …"; the list folds.
  "people": one "Name | short note | warn (optional)" per line → name chips (phone) / cards (desktop).
  "chips": "- tag" lines → a quiet row of keywords (not buttons), for short traits or themes.
  Layouts adapt automatically: phones stack and use tabs; desktop shows tab sections side by side.
  Hidden details may be presented by your on-screen cursor while the user waits (if they turned the tour on), most important first: bad/warn status details, other tabs, stat-tile backs (stats take an optional 4th column "detail"), people notes, the "before" side. Anything the user needs stays visible on the surface, not in hidden slots; order rows by importance.
  One widget in the opening at most. Use a widget only when it replaces sentences, never alongside sentences saying the same thing.
For work with 3 or more distinct steps, keep a TodoWrite to-do list and update it as you go (mark each item in_progress when you start it and completed as soon as it's done) — the user watches the list live in the chat.
Don't add a "Need to know" heading, and skip the optional sections when a reply is short. Keep the opening short; needed detail goes on the view's surface, optional extras in kit.know. Include only what the user needs; leave out "just in case" detail entirely (they can ask), and keep each optional section to a few short bullets.`;

export function createLocalTools(env, { agentLaunches, spawnProcess = spawn } = {}) {
  const sessionsFile = join(env.DATA_DIR ?? here, "claude-sessions.json");
  const owner = (env.TAILSCALE_OWNER ?? "").toLowerCase();
  const claudeBin = env.CLAUDE_BIN ?? join(HOME, ".local/bin/claude");
  const steers = new Map(); // runId → write a steering message into the running Claude turn
  const agyBin = env.ANTIGRAVITY_BIN ?? env.AGY_BIN ?? join(HOME, ".local/bin/agy");
  const terms = new Map();
  const runs = new Map();
  const runBySession = new Map(); // sessionId -> runId, so a reloaded page can see/stop a run
  const startingSessions = new Set();
  const launches = agentLaunches ?? createAgentLaunches({ ...env, DATA_DIR: env.DATA_DIR ?? here });

  function allowed(req) {
    if (req.headers["cf-ray"] || req.headers["cf-connecting-ip"]) return "Not available through the public tunnel.";
    const viaProxy = Boolean(req.headers["x-forwarded-for"]);
    if (viaProxy) {
      const login = String(req.headers["tailscale-user-login"] ?? "").toLowerCase();
      if (!owner) return "Set TAILSCALE_OWNER in desktop-local/.env.";
      if (login !== owner) return "Only the owner's Tailscale login can use this.";
    } else if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) {
      return "Local access only.";
    }
    if (req.method !== "GET") {
      const origin = req.headers.origin;
      const host = req.headers["x-forwarded-host"] ?? req.headers.host;
      if (!origin || new URL(origin).host !== host) return "Cross-site request rejected.";
    }
    return null;
  }

  const json = (res, status, value) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(value)); };
  async function body(req) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 200_000) throw Object.assign(new Error("Request too large."), { status: 413 }); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { throw Object.assign(new Error("Send valid JSON."), { status: 400 }); }
  }
  async function dirOrHome(p) {
    if (!p) return HOME;
    const full = resolve(HOME, String(p).replace(/^~(?=$|\/)/, HOME));
    try { if ((await stat(full)).isDirectory()) return full; } catch {}
    throw Object.assign(new Error("Folder not found: " + p), { status: 400 });
  }
  async function loadSessions() { try { return JSON.parse(await readFile(sessionsFile, "utf8")); } catch { return []; } }
  let sessionWrites = Promise.resolve();
  function saveSession(entry) {
    const work = sessionWrites.then(async () => {
      const list = (await loadSessions()).filter((s) => s.id !== entry.id);
      list.unshift(entry);
      await mkdir(dirname(sessionsFile), { recursive: true, mode: 0o700 });
      await writeFile(sessionsFile + '.tmp', JSON.stringify(list.slice(0, 50), null, 1), { mode: 0o600 });
      await rename(sessionsFile + '.tmp', sessionsFile);
    });
    sessionWrites = work.catch(() => {});
    return work;
  }

  // ---- terminal ----
  function termHasChild(pid) {
    if (!pid) return false;
    try {
      const shells = [];
      for (const tid of readdirSync(`/proc/${pid}/task`)) {
        const raw = readFileSync(`/proc/${pid}/task/${tid}/children`, "utf8").trim();
        if (raw) shells.push(...raw.split(/\s+/));
      }
      for (const spid of shells) {
        for (const tid of readdirSync(`/proc/${spid}/task`)) {
          if (readFileSync(`/proc/${spid}/task/${tid}/children`, "utf8").trim()) return true;
        }
      }
    } catch {}
    return false;
  }
  const isTermBusy = (t) => Boolean(t?.alive) && (Date.now() - (t.lastIO ?? 0) < 30_000 || termHasChild(t.proc?.pid));
  function startTerm(cols, rows) {
    const id = randomUUID();
    const proc = spawn("python3", ["-I", join(here, "pty-helper.py"), String(cols), String(rows)], { stdio: ["pipe", "pipe", "inherit", "pipe"], env: { ...process.env } });
    const now = Date.now();
    const t = { id, proc, chunks: [], size: 0, clients: new Set(), alive: true, startedAt: new Date(now).toISOString(), lastActive: now, lastIO: now };
    proc.stdout.on("data", (d) => {
      t.lastIO = Date.now();
      t.chunks.push(d); t.size += d.length;
      while (t.size > BACKLOG && t.chunks.length > 1) t.size -= t.chunks.shift().length;
      const msg = `data: ${d.toString("base64")}\n\n`;
      for (const c of t.clients) c.write(msg);
    });
    proc.on("exit", (code) => {
      t.alive = false;
      for (const c of t.clients) { c.write(`event: exit\ndata: ${code ?? 0}\n\n`); c.end(); }
      t.clients.clear();
      setTimeout(() => terms.delete(id), 60_000);
    });
    terms.set(id, t);
    return t;
  }
  // Close shells nobody has looked at for 12 hours.
  setInterval(() => { for (const t of terms.values()) if (t.alive && !t.clients.size && Date.now() - t.lastActive > 12 * 3600_000) t.proc.kill(); }, 600_000).unref();

  // ---- claude ----
  // Rolled-over chats: old id → the fresh chat that continues it. Anything still holding the old id (check-ins, an open page,
  // the morning report) lands in the newest chat instead of rolling over again from the big one.
  const rolloversFile = join(env.DATA_DIR ?? here, "claude-rollovers.json");
  const readRollovers = async () => { try { return JSON.parse(await readFile(rolloversFile, "utf8")) ?? {}; } catch { return {}; } };
  async function successor(id) {
    if (!id) return id;
    const map = await readRollovers(); let cur = id;
    for (let i = 0; i < 20 && map[cur]; i++) { if (!(await transcriptPath(map[cur]))) break; cur = map[cur]; }
    return cur;
  }
  let rolloverWrites = Promise.resolve();
  function noteRollover(from, to) {
    rolloverWrites = rolloverWrites.then(async () => { const map = await readRollovers(); map[from] = to; await writeFile(rolloversFile + ".tmp", JSON.stringify(map), { mode: 0o600 }); await rename(rolloversFile + ".tmp", rolloversFile); }).catch(() => {});
    return rolloverWrites;
  }
  async function runClaude(req, res) {
    const input = await body(req);
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) return json(res, 400, { error: "Type a message first." });
    const mode = MODES.has(input.mode) ? input.mode : "auto";
    if (input.sessionId && !/^[0-9a-f-]{36}$/i.test(input.sessionId)) return json(res, 400, { error: 'Bad conversation id.' });
    if (input.sessionId && startingSessions.has(input.sessionId)) return json(res, 409, { error: 'Claude is still starting this conversation.', running: true });
    if (input.sessionId) startingSessions.add(input.sessionId);
    const runId = randomUUID();
    let launch, proc, saver = null, resumeId = await successor(input.sessionId ?? null), rolled = null;
    try {
      if (resumeId && await isRunning(resumeId)) return json(res, 409, { error: 'Claude is still working on this conversation.', running: true });
      const known = input.sessionId ? (await loadSessions()).find(s => s.id === input.sessionId) : null;
      const requestedCwd = await dirOrHome(known?.cwd ?? input.cwd);
      // A conversation past the size limit continues in a fresh one with a short handoff (big transcripts make the chat slow).
      if (resumeId) { const f = await transcriptPath(resumeId); if (await shouldRoll(f, rollLimit(env))) { rolled = { fromId: resumeId, title: known?.title, file: f, turns: await recentTurns(f).catch(() => []) }; resumeId = null; } }
      launch = await launches.prepare({ provider: 'claude', sessionId: resumeId, known, prompt, cwd: requestedCwd, mode, runId, isolate: input.isolate === true });
      const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--replay-user-messages", "--permission-mode", mode, "--append-system-prompt", REPLY_FORMAT + '\n\n' + launch.instructions];
      if (resumeId) args.push('--resume', resumeId);
      // Automatic saver: lighter model/effort for light turns and a context cap so long chats don't re-read everything.
      if (input.model && /^[\w.\-\[\]]{1,80}$/.test(input.model)) args.push('--model', input.model);
      else { saver = await resources()?.costPlan({ surface: 'claude-chat', prompt, sessionId: resumeId }).catch(() => null); if (saver?.model) args.push('--model', saver.model); }
      if (saver?.effort) args.push('--effort', saver.effort);
      if (saver?.autocompact) args.push('--autocompact', String(saver.autocompact));
      proc = spawnProcess(claudeBin, args, { cwd: launch.workspace.cwd, env: launch.processEnv, stdio: ['pipe', 'pipe', 'pipe'] });
      if (proc.pid) launches.coordination.attachProcess(launch.task.id, proc.pid);
      runs.set(runId, proc);
      if (resumeId) runBySession.set(resumeId, runId);
      resources()?.liveStart(runId, { surface: 'claude-chat', provider: 'claude', label: prompt, model: saver?.model ?? input.model ?? null, sessionId: resumeId });
    } catch (e) {
      if (launch) launches.coordination.finish(launch.task.id, 'failed', 'Could not start the assistant process.');
      proc?.kill('SIGINT');
      throw e;
    } finally { if (input.sessionId) startingSessions.delete(input.sessionId); }
    const cwd = launch.workspace.cwd;
    runs.set(runId, proc);
    // Input stays open while Claude works so the owner can steer the running reply (/local/claude/steer); it closes at the first result.
    const userLine = (text) => JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n";
    proc.stdin.on("error", () => {});
    const firstText = rolled ? handoffPrompt(rolled, prompt) : prompt;
    // A resumed chat can first finish a leftover background event (e.g. a task notification) before it reaches this
    // message. That turn's result is not this message's end: don't close input or let the page think the reply stopped.
    let promptSeen = false, otherTurn = false, bgGuard = null;
    proc.stdin.write(userLine(firstText));
    steers.set(runId, (text) => { if (proc.stdin.writableEnded || proc.stdin.destroyed) return false; proc.stdin.write(userLine(text)); return true; });
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
    res.write(JSON.stringify({ type: "local_run", runId, taskId: launch.task.id, cwd, sourceCwd: launch.workspace.sourceCwd, isolated: launch.workspace.isolated, mode, provider: 'claude' }) + "\n");
    if (rolled) res.write(JSON.stringify({ type: "local_rollover", from: rolled.fromId }) + "\n");
    let buf = "", sessionId = resumeId, stderr = "", resultError = false, replyText = "";
    // The run keeps going if the page is closed or refreshed; the reloaded page picks it
    // back up from the transcript. Only the Stop button ends it early.
    const out = (s) => { if (!res.destroyed && !res.writableEnded) res.write(s); };
    let title = rolled?.title || input.title || prompt.slice(0, 80);
    if (sessionId) { const prev = (await loadSessions()).find((s) => s.id === sessionId); if (prev?.title) title = prev.title; }
    const remember = async () => {
      const prev = (await loadSessions()).find((s) => s.id === sessionId);
      return saveSession({ id: sessionId, title: prev?.custom ? prev.title : title, custom: prev?.custom || undefined, cwd, mode, updatedAt: new Date().toISOString() }).catch(() => {});
    };
    if (sessionId) runBySession.set(sessionId, runId);
    proc.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.session_id && !runBySession.has(ev.session_id)) { if (rolled) noteRollover(rolled.fromId, ev.session_id); sessionId = ev.session_id; runBySession.set(sessionId, runId); launches.coordination.update(launch.task.id, { sessionId }); remember(); resources()?.rememberSession(sessionId, saver?.model); }
          if (ev.type === 'user' && (ev.isReplay || typeof ev.message?.content === 'string')) { /* echoed input, or an injected background message */ const c = ev.message?.content, text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x?.type === 'text').map((x) => x.text).join('') : ''; if (text.trim() === firstText.trim()) { promptSeen = true; clearTimeout(bgGuard); } else if (!promptSeen) otherTurn = true; continue; }
          if (otherTurn && !promptSeen && (ev.type === 'assistant' || ev.type === 'stream_event' || ev.type === 'user')) continue; // the background turn's words aren't this reply
          if (ev.type === 'result' && otherTurn && !promptSeen) {
            // Background turn: keep the stream open; if this message never comes up (old CLI), end after 2 min as before.
            clearTimeout(bgGuard); bgGuard = setTimeout(() => { promptSeen = true; steers.delete(runId); if (!proc.stdin.writableEnded) proc.stdin.end(); }, 120000);
            out(JSON.stringify({ type: 'local_background_result', duration_ms: ev.duration_ms ?? null }) + "\n"); continue;
          }
          if (ev.type === 'result') { steers.delete(runId); if (!proc.stdin.writableEnded) proc.stdin.end(); }
          if (ev.type === 'result' && ev.is_error) resultError = true; if (ev.type === 'result' && typeof ev.result === 'string') replyText = ev.result;
          // Resource ledger: live allowance windows + this run's measured usage.
          if (ev.type === 'rate_limit_event') resources()?.claudeRateLimit(ev);
          if (ev.type === 'stream_event' && ev.event?.type === 'message_start') { const mu = ev.event.message?.usage ?? {}, c = (mu.input_tokens ?? 0) + (mu.cache_read_input_tokens ?? 0) + (mu.cache_creation_input_tokens ?? 0); resources()?.liveTick(runId, { calls: 1, context: c, read: c }); }
          if (ev.type === 'stream_event' && ev.event?.type === 'message_delta' && ev.event.usage?.output_tokens) resources()?.liveTick(runId, { output: ev.event.usage.output_tokens });
          if (ev.type === 'assistant' && ev.message?.content?.some?.((c) => c.type === 'tool_use')) { const tu = ev.message.content.filter((c) => c.type === 'tool_use'); resources()?.liveTick(runId, { steps: tu.length, tools: tu.map((c) => c.name) }); }
          if (ev.type === 'user' && Array.isArray(ev.message?.content)) { const bad = ev.message.content.filter((c) => c.type === 'tool_result' && c.is_error).length; if (bad) resources()?.liveTick(runId, { errors: bad }); }
          if (ev.type === 'result') resources()?.claudeUsage(ev, { runId, surface: 'claude-chat', taskId: launch.task.id, sessionId, label: prompt, plan: saver ? [saver.model, saver.effort && `effort ${saver.effort}`].filter(Boolean).join(' · ') || null : null });
          // Per-message cost line in the chat: which model/effort the saver picked for this turn.
          if (ev.type === 'result' && saver) { ev.local_plan = [saver.model, saver.effort && `effort ${saver.effort}`].filter(Boolean).join(' · ') || null; out(JSON.stringify(ev) + "\n"); continue; }
        } catch { continue; }
        out(line + "\n");
      }
    });
    proc.stderr.on("data", (d) => { stderr = (stderr + d.toString("utf8")).slice(-4000); });
    proc.on("error", (e) => { resultError = true; out(JSON.stringify({ type: "local_error", error: "Could not start Claude: " + e.message }) + "\n"); });
    proc.on("close", async (code, signal) => {
      clearTimeout(bgGuard); runs.delete(runId); steers.delete(runId); resources()?.liveEnd(runId);
      if (sessionId && runBySession.get(sessionId) === runId) runBySession.delete(sessionId);
      launches.coordination.finish(launch.task.id, signal ? 'cancelled' : code || resultError ? 'failed' : 'completed', replyText);
      if (code && stderr) out(JSON.stringify({ type: "local_error", error: stderr.trim().split("\n").slice(-3).join("\n") }) + "\n");
      if (!res.writableEnded) res.end();
      if (sessionId) await remember();
    });
  }

  // Runs started before a server restart keep going as orphans; find them by their --resume flag.
  async function procRuns(id) {
    const pids = [];
    for (const d of await readdir("/proc").catch(() => [])) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const argv = (await readFile(`/proc/${d}/cmdline`, "utf8")).split("\0");
        const i = argv.indexOf("--resume");
        if (i > 0 && argv[i + 1] === id && argv.includes("-p") && /claude/.test(argv[0])) pids.push(Number(d));
      } catch {}
    }
    return pids;
  }
  // Scan /proc once for all running detached Claude sessions (avoids N×/proc scans on /local/claude/sessions).
  async function activeProcSessions() {
    const active = new Set();
    const entries = await readdir("/proc").catch(() => []);
    await Promise.all(entries.map(async (d) => {
      if (!/^\d+$/.test(d)) return;
      try {
        const argv = (await readFile(`/proc/${d}/cmdline`, "utf8")).split("\0");
        const i = argv.indexOf("--resume");
        if (i > 0 && argv[i + 1] && argv.includes("-p") && /claude/.test(argv[0])) active.add(argv[i + 1]);
      } catch {}
    }));
    return active;
  }
  const isRunning = async (id) => runBySession.has(id) || (await procRuns(id)).length > 0;

  // Conversations from Claude Code's own transcripts, so older chats (and ones started elsewhere) can be reopened.
  async function transcriptSessions() {
    const base = join(HOME, ".claude/projects"), found = [];
    for (const d of await readdir(base).catch(() => [])) {
      for (const f of await readdir(join(base, d)).catch(() => [])) {
        const m = f.match(/^([0-9a-f-]{36})\.jsonl$/i);
        if (!m) continue;
        try { const st = await stat(join(base, d, f)); found.push({ id: m[1], file: join(base, d, f), mtime: st.mtimeMs }); } catch {}
      }
    }
    found.sort((a, b) => b.mtime - a.mtime);
    const out = [];
    for (const t of found.slice(0, 30)) {
      let title = "", cwd = HOME;
      try {
        const fh = await (await import("node:fs/promises")).open(t.file);
        const { buffer, bytesRead } = await fh.read(Buffer.alloc(256 * 1024), 0, 256 * 1024, 0); await fh.close();
        for (const line of buffer.subarray(0, bytesRead).toString("utf8").split("\n")) {
          if (!line.includes('"type":"user"')) continue;
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          if (ev.isMeta || ev.isSidechain || ev.isCompactSummary) continue;
          const c = ev.message?.content;
          const text = stripHandoff(typeof c === "string" ? c : Array.isArray(c) ? c.find((b) => b.type === "text")?.text ?? "" : "");
          if (!text.trim() || hidden(text)) continue;
          const clean = text.trim().replace(/\s+/g, " ").slice(0, 80);
          if (!title) { title = clean; cwd = ev.cwd ?? cwd; }
          if (clean.split(" ").length >= 4) { title = clean; break; } // skip a bare "Hey"
        }
      } catch {}
      if (title) out.push({ id: t.id, title, cwd, updatedAt: new Date(t.mtime).toISOString(), external: true });
    }
    return out;
  }

  // ---- laptop services for the Connections tool ----
  // Read-only probes (fixed commands, no shell), cached briefly; the only actions are restarting two user services.
  const run = (cmd, args, ms = 3000) => new Promise((done) => execFile(cmd, args, { timeout: ms, maxBuffer: 2_000_000, env: process.env }, (err, stdout, stderr) => done({ ok: !err, code: err?.code ?? 0, out: String(stdout ?? ""), err: String(stderr ?? "") })));
  const SERVICES = { "bossmans-data-hub": "Data hub service", "bossmans-desktop-reporter": "System reporter" };
  let laptopCache = null;
  async function laptopServices() {
    if (laptopCache && Date.now() - laptopCache.at < 8000) return laptopCache.data;
    const [ts, serve, cf, claude, agy, gh, immich, ...units] = await Promise.all([
      run("tailscale", ["status", "--json"]),
      run("tailscale", ["serve", "status", "--json"]),
      run("bash", ["-c", "ps -o etimes=,args= -C cloudflared | head -1"]),
      run(claudeBin, ["--version"]),
      run(agyBin, ["--version"]),
      run("gh", ["auth", "status"]),
      fetch("http://127.0.0.1:2283/api/server/ping", { signal: AbortSignal.timeout(2500) }).then((r) => r.ok).catch(() => false),
      ...Object.keys(SERVICES).map((u) => run("systemctl", ["--user", "show", u, "--property=ActiveState,SubState,ActiveEnterTimestamp"])),
    ]);
    const list = [];
    // Tailscale
    try {
      const j = JSON.parse(ts.out), peers = Object.values(j.Peer ?? {});
      let routes = [];
      try { const sj = JSON.parse(serve.out); routes = Object.entries(sj.Web ?? {}).flatMap(([host, v]) => Object.entries(v.Handlers ?? {}).map(([path, h]) => ({ port: host.split(":").pop(), path, to: h.Proxy ?? h.Path ?? "" }))); } catch {}
      list.push({ id: "tailscale", name: "Tailscale", tone: j.BackendState === "Running" ? "ok" : "warn", text: j.BackendState === "Running" ? "Connected" : j.BackendState, summary: `${String(j.Self?.DNSName ?? "").split(".")[0]} · ${routes.length} served · ${peers.filter((p) => p.Online).length}/${peers.length} devices online`,
        facts: [["Name", String(j.Self?.DNSName ?? "").replace(/\.$/, "")], ["IP", j.Self?.TailscaleIPs?.[0] ?? "—"], ["Devices online", `${peers.filter((p) => p.Online).length} of ${peers.length}`], ...routes.map((r) => [`Serving :${r.port}`, r.to.replace("http://127.0.0.1:", "local :")])],
        links: [["Admin", "https://login.tailscale.com/admin/machines"]], actions: j.BackendState === "Running" ? [] : [["terminal:sudo tailscale up", "Connect"]] });
    } catch { list.push({ id: "tailscale", name: "Tailscale", tone: "bad", text: ts.ok ? "Unreadable" : "Not running", facts: [] }); }
    // Cloudflare tunnel
    const cfLine = cf.out.trim(), cfSecs = Number(cfLine.split(/\s+/)[0]);
    const since = (sec) => sec > 86400 ? `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h` : sec > 3600 ? `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m` : `${Math.max(1, Math.floor(sec / 60))}m`;
    // Whether the tunnel is installed as a service (survives reboots) — cloudflared's own installer creates one.
    const svc = await run("systemctl", ["is-enabled", "cloudflared"]);
    const asService = svc.out.trim() === "enabled";
    list.push({ id: "cloudflare", name: "Cloudflare tunnel", tone: cfLine ? (asService ? "ok" : "warn") : "bad", text: cfLine ? (asService ? "Running" : "Temporary") : "Stopped",
      summary: cfLine ? `Public tunnel · up ${since(cfSecs)}${asService ? "" : " · stops on reboot"}` : "Not running",
      facts: cfLine ? [["Up", since(cfSecs)], ["Starts on boot", asService ? "Yes" : "No"], ["Access", "Cloudflare Access login"]] : [],
      // You run these yourself in the Terminal (paste your tunnel token from the Cloudflare dashboard).
      actions: asService ? [] : [["terminal:sudo cloudflared service install ", cfLine ? "Keep after reboot" : "Install"]],
      links: [["Cloudflare", "https://one.dash.cloudflare.com/"]] });
    // This server
    const up = Math.round(process.uptime());
    const shells = [...terms.values()].filter((t) => t.alive).length;
    list.push({ id: "localhost", name: "Desktop server", tone: "ok", text: "Running", summary: `Up ${since(up)}${shells ? ` · ${shells} shell${shells === 1 ? "" : "s"}` : ""}${runs.size ? ` · ${runs.size} Claude run${runs.size === 1 ? "" : "s"}` : ""}`, facts: [["Up", up > 3600 ? `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m` : `${Math.floor(up / 60)}m`], ["Shells", String([...terms.values()].filter((t) => t.alive).length)], ["Claude runs", String(runs.size)]] });
    // Claude Code
    const convos = (await loadSessions()).length;
    list.push({ id: "claude", name: "Claude Code", tone: claude.ok ? "ok" : "bad", text: claude.ok ? "Ready" : "Missing", summary: claude.ok ? `v${claude.out.trim().split(" ")[0]} · ${convos} chat${convos === 1 ? "" : "s"}` : "Not installed", facts: claude.ok ? [["Version", claude.out.trim().split(" ")[0]], ["Conversations", String((await loadSessions()).length)]] : [], actions: claude.ok ? [["open-claude", "Open chat"]] : [["terminal:claude", "Set up"]], links: [["Claude account", "https://claude.ai/settings"]] });
    // Antigravity CLI
    const agyConvos = (await readFile(join(env.DATA_DIR ?? here, "antigravity-chat", "sessions.json"), "utf8").then(JSON.parse).catch(() => [])).length;
    list.push({ id: "antigravity", name: "Antigravity", tone: agy.ok ? "ok" : "bad", text: agy.ok ? "Ready" : "Missing", summary: agy.ok ? `v${agy.out.trim().split(" ")[0]} · ${agyConvos} chat${agyConvos === 1 ? "" : "s"}` : "Not installed", facts: agy.ok ? [["Version", agy.out.trim().split(" ")[0]], ["Conversations", String(agyConvos)]] : [], actions: agy.ok ? [["open-antigravity", "Open chat"]] : [["terminal:agy login", "Set up"]], links: [["Antigravity", "https://antigravity.google"]] });
    // GitHub CLI
    const ghIn = gh.ok && !/not logged/i.test(gh.out + gh.err);
    const ghUser = (gh.out + gh.err).match(/account (\S+)/)?.[1];
    list.push({ id: "github", name: "GitHub", tone: ghIn ? "ok" : "warn", text: ghIn ? "Signed in" : "Not signed in", summary: ghIn ? (ghUser ?? "Signed in") : "Needed to push code", facts: ghUser ? [["Account", ghUser]] : [], actions: ghIn ? [] : [["github-signin", "Sign in"]], links: [["GitHub", "https://github.com/settings/applications"]] });
    // Immich
    list.push({ id: "immich-server", name: "Immich server", tone: immich ? "ok" : "bad", text: immich ? "Responding" : "Not responding", summary: "Photo library on this laptop", facts: [["Port", "2283"]], actions: immich ? [] : [["terminal:cd ~/services/immich && sudo docker compose up -d", "Start"]], links: [["Open", "https://pop-os.tail9425a0.ts.net:8443"], ["API keys", "https://pop-os.tail9425a0.ts.net:8443/user-settings?isOpen=api-keys"]] });
    // User services
    Object.entries(SERVICES).forEach(([unit, name], i) => {
      const props = Object.fromEntries(units[i].out.trim().split("\n").map((l) => l.split("=")));
      const active = props.ActiveState === "active";
      const sinceTxt = props.ActiveEnterTimestamp ? since(Math.max(0, (Date.now() - Date.parse(props.ActiveEnterTimestamp.replace(/^\w+ /, "").replace(/ \w+$/, "").replace(" ", "T"))) / 1000)) : null;
      list.push({ id: unit, name, summary: active ? `Up ${sinceTxt ?? "—"}` : "Stopped", tone: active ? "ok" : props.ActiveState === "activating" ? "wait" : "bad", text: active ? "Running" : (props.ActiveState || "unknown"), facts: props.ActiveEnterTimestamp ? [["Since", props.ActiveEnterTimestamp.replace(/^\w+ /, "").replace(/ \w+$/, "")]] : [], actions: [["restart:" + unit, active ? "Restart" : "Start"]] });
    });
    laptopCache = { at: Date.now(), data: list };
    return list;
  }

  // ---- history: replay a conversation from Claude Code's own transcript ----
  async function transcriptPath(id) {
    const base = join(HOME, ".claude/projects");
    for (const d of await readdir(base).catch(() => [])) {
      const f = join(base, d, id + ".jsonl");
      try { if ((await stat(f)).isFile()) return f; } catch {}
    }
    return null;
  }
  const hidden = (t) => /^\s*This session is being continued from a previous conversation/.test(t) || /^\s*<(system-reminder|command-|local-command|bash-|task-notification)/.test(t) || /^\s*\[Request interrupted by user[^\]]*\]\s*$/.test(t) || /^\s*No response requested\.?\s*$/.test(t);
  // Two-line summaries of long user messages (shown in the chat bubble; tap reveals the original).
  const briefsFile = join(env.DATA_DIR ?? here, "claude-briefs.json");
  let briefs = null; const briefing = new Map();
  async function brief(src) {
    briefs ??= JSON.parse(await readFile(briefsFile, "utf8").catch(() => "{}"));
    const key = createHash("sha1").update(src).digest("hex");
    if (briefs[key]) return briefs[key];
    // Saver: when limits are tight, skip the optional Haiku rewrite (the original message is shown instead).
    if ((await resources()?.savings().catch(() => null))?.mode !== "balanced" && resources()) return "";
    if (briefing.has(key)) return briefing.get(key);
    const job = new Promise((done) => {
      const proc = spawn(claudeBin, ["-p", "--model", "haiku", "--no-session-persistence", "--output-format", "text",
        "Rewrite the chat message on stdin as the sender's own words, shortened to one sentence of at most 60 characters. Keep their intent and tone, first person, no quotes, no preamble. Output only the rewrite."],
        { cwd: HOME, env: { ...process.env }, stdio: ["pipe", "pipe", "ignore"] });
      let out = ""; const timer = setTimeout(() => proc.kill(), 45000);
      proc.stdout.on("data", (d) => { out += d; });
      proc.on("close", () => { clearTimeout(timer); done(out.trim().replace(/^["']|["']$/g, "").replace(/\s+/g, " ").slice(0, 120)); });
      proc.on("error", () => { clearTimeout(timer); done(""); });
      proc.stdin.end(src);
    });
    briefing.set(key, job);
    const result = await job; briefing.delete(key);
    if (result) { briefs[key] = result; await writeFile(briefsFile, JSON.stringify(briefs)).catch(() => {}); }
    return result;
  }
  // Small model for "ask about my costs": Haiku, no tools, answers only from the digest. Recorded as its own cheap run.
  const askSmall = ({ question, context }) => new Promise((done, fail) => {
    const runId = randomUUID();
    const proc = spawn(claudeBin, ["-p", "--model", "haiku", "--no-session-persistence", "--output-format", "json", "--disallowedTools", "Bash", "Edit", "Write", "Read", "Glob", "Grep", "WebFetch", "WebSearch", "Task",
      "--append-system-prompt", "You answer questions about the owner's AI usage costs. Use ONLY the digest on stdin. Be terse: at most 5 short bullets or 4 sentences, lead with the answer, cite the workload label and numbers. Costs are API-list-price equivalents on subscriptions, not bills. If the digest cannot answer, say what is missing."],
      { cwd: HOME, env: { ...process.env }, stdio: ["pipe", "pipe", "ignore"] });
    let out = ""; const timer = setTimeout(() => { proc.kill(); fail(new Error("The model took too long.")); }, 60000);
    proc.stdout.on("data", (d) => { out += d; });
    proc.on("close", () => { clearTimeout(timer); try { const ev = JSON.parse(out); resources()?.claudeUsage(ev, { runId, surface: "resource-ask", label: question, model: "haiku" }); done(String(ev.result ?? "").trim() || "No answer."); } catch { fail(new Error("No answer came back.")); } });
    proc.on("error", () => { clearTimeout(timer); fail(new Error("Claude isn't available.")); });
    proc.stdin.end(`Question: ${question}\n\n${context}`);
  });
  resources()?.setAsker(askSmall);
  // The transcript only ever grows, so parse it once and then only the new bytes. (Re-reading a 100 MB file on every open
  // blocked the whole server for about a second each time.)
  const historyCache = new Map(); // id -> { file, offset, size, mtimeMs, out }
  function consumeHistory(out, text) {
    for (const line of text.split("\n")) {
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.isSidechain || ev.isMeta || ev.isCompactSummary || !ev.message || (ev.type !== "user" && ev.type !== "assistant")) continue;
      const c = ev.message.content;
      const blocks = typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
      for (const b of blocks) {
        if (b.type === "text" && ev.type === "user" && b.text) b.text = stripHandoff(b.text);
        if (b.type === "text" && b.text?.trim() && !hidden(b.text)) {
          const last = out.at(-1);
          if (ev.type === "assistant" && last?.role === "assistant" && last.uuid === ev.message.id) last.text += b.text;
          else out.push({ role: ev.type, text: b.text, uuid: ev.message.id });
        } else if (b.type === "tool_use" && ev.type === "assistant") out.push({ role: "tool", name: b.name, input: b.input });
      }
    }
    if (out.length > 1200) out.splice(0, out.length - 800); // only the last 400 are ever shown
  }
  async function history(id) {
    const f = await transcriptPath(id);
    if (!f) return [];
    const st = await stat(f);
    let c = historyCache.get(id);
    if (!c || c.file !== f || st.size < c.offset) { c = { file: f, offset: 0, size: -1, mtimeMs: 0, out: [] }; }
    if (st.size !== c.size || st.mtimeMs !== c.mtimeMs) {
      const fh = await open(f, "r");
      try {
        const buf = Buffer.allocUnsafe(st.size - c.offset); const { bytesRead } = await fh.read(buf, 0, buf.length, c.offset);
        const upto = buf.subarray(0, bytesRead).lastIndexOf(10) + 1; // only whole lines; a half-written one waits for the next read
        if (upto > 0) { consumeHistory(c.out, buf.subarray(0, upto).toString("utf8")); c.offset += upto; }
      } finally { await fh.close(); }
      c.size = st.size; c.mtimeMs = st.mtimeMs;
    }
    historyCache.delete(id); historyCache.set(id, c); // most recent last
    while (historyCache.size > 8) historyCache.delete(historyCache.keys().next().value);
    return c.out.slice(-400).map(({ uuid, ...m }) => m);
  }

  // Saved data for chat views and games: one small JSON file per namespace in DATA_DIR/view-store.
  // Views are sealed iframes, so they reach this through the chat page (kit.store), never directly.
  const storeDir = join(env.DATA_DIR ?? here, "view-store");
  const STORE_MAX = 256 * 1024, LOG_MAX = 500;
  const badReq = (m) => Object.assign(new Error(m), { status: 400 });
  const nsOf = (ns) => { if (!/^[a-z0-9-]{1,40}$/.test(String(ns ?? ""))) throw badReq("Bad store name."); return String(ns); };
  const keyOf = (k) => { if (!/^[\w-]{1,40}$/.test(String(k ?? ""))) throw badReq("Bad store key."); return String(k); };
  async function storeRead(ns) { try { return JSON.parse(await readFile(join(storeDir, ns + ".json"), "utf8")); } catch { return {}; } }
  let storeChain = Promise.resolve();
  function storeWrite({ ns, op, key, value }) {
    const run = async () => {
      ns = nsOf(ns); key = keyOf(key);
      const data = await storeRead(ns);
      if (op === "set") data[key] = value;
      else if (op === "append") data[key] = [...(Array.isArray(data[key]) ? data[key] : []), value].slice(-LOG_MAX);
      else if (op === "delete") delete data[key];
      else throw badReq("Unknown store operation.");
      const text = JSON.stringify(data);
      if (text.length > STORE_MAX) throw Object.assign(new Error("Saved data is too large."), { status: 413 });
      await mkdir(storeDir, { recursive: true });
      await writeFile(join(storeDir, ns + ".json"), text);
      return data;
    };
    const next = storeChain.then(run, run); storeChain = next.catch(() => {}); return next;
  }
  const gamesDir = join(here, "games");

  const handle = async function handle(req, res) {
    const url = new URL(req.url, "http://local");
    if (!url.pathname.startsWith("/local/")) return false;
    const denied = allowed(req);
    if (denied) { json(res, 403, { error: denied }); return true; }
    try {
      const p = url.pathname;
      if (p === '/local/agents/tasks' && req.method === 'GET') {
        launches.coordination.reconcile();
        json(res, 200, { tasks: launches.coordination.list(), assistants: ['claude', 'antigravity', 'codex'] });
      } else if (p === "/local/status" && req.method === "GET") {
        json(res, 200, { available: true, version: BOOT_ID, home: HOME, user: req.headers["tailscale-user-login"] ?? "local", terminals: [...terms.values()].filter((t) => t.alive).map((t) => ({ id: t.id, startedAt: t.startedAt, busy: isTermBusy(t) })) });
      } else if (p === "/local/term" && req.method === "POST") {
        const { cols = 100, rows = 30 } = await body(req);
        const t = startTerm(Math.max(10, Math.min(500, cols | 0)), Math.max(5, Math.min(200, rows | 0)));
        json(res, 200, { id: t.id });
      } else if (/^\/local\/term\/[\w-]+\/(stream|input|resize|close)$/.test(p)) {
        const [, , , id, action] = p.split("/");
        const t = terms.get(id);
        if (!t) return json(res, 404, { error: "Terminal closed." }), true;
        t.lastActive = Date.now();
        if (action === "stream" && req.method === "GET") {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
          if (t.chunks.length) res.write(`data: ${Buffer.concat(t.chunks).toString("base64")}\n\n`);
          if (!t.alive) { res.write("event: exit\ndata: 0\n\n"); return res.end(), true; }
          t.clients.add(res);
          const ping = setInterval(() => res.write(": ping\n\n"), 20000);
          req.on("close", () => { clearInterval(ping); t.clients.delete(res); });
        } else if (action === "input" && req.method === "POST") {
          const { data } = await body(req);
          if (typeof data === "string" && t.alive) { t.lastIO = Date.now(); t.proc.stdin.write(data); }
          json(res, 200, { ok: true });
        } else if (action === "resize" && req.method === "POST") {
          const { cols, rows } = await body(req);
          if (t.alive) t.proc.stdio[3].write(JSON.stringify({ cols: cols | 0, rows: rows | 0 }) + "\n");
          json(res, 200, { ok: true });
        } else if (action === "close" && req.method === "POST") {
          t.proc.kill(); json(res, 200, { ok: true });
        } else json(res, 405, { error: "Method not allowed." });
      } else if (p === "/local/upload" && req.method === "POST") {
        // Photos/files attached in the chat are saved on the laptop; their path goes into the message.
        const name = String(url.searchParams.get("name") ?? "file").replace(/[^\w.\-]+/g, "_").replace(/^\.+/, "").slice(-80) || "file";
        const chunks = []; let size = 0;
        const cap = /\.(mp3|m4a|flac|ogg|opus|wav|aac)$/i.test(name) ? 100 : 25; // songs can be bigger than photos
        for await (const c of req) { size += c.length; if (size > cap * 1024 * 1024) return json(res, 413, { error: `Files must be under ${cap} MB.` }), true; chunks.push(c); }
        if (!size) return json(res, 400, { error: "Empty file." }), true;
        const dir = join(HOME, "claude-uploads", new Date().toISOString().slice(0, 10));
        await mkdir(dir, { recursive: true });
        const file = join(dir, `${randomUUID().slice(0, 8)}-${name}`);
        await writeFile(file, Buffer.concat(chunks), { mode: 0o600 });
        json(res, 200, { path: file, size });
      } else if (p === "/local/claude" && req.method === "POST") {
        await runClaude(req, res);
      } else if (p === "/local/claude/steer" && req.method === "POST") {
        // A message typed while Claude works joins the running reply instead of stopping it.
        const { runId, sessionId, text } = await body(req), t = String(text ?? "").trim().slice(0, 8000);
        const steer = steers.get(runId ?? runBySession.get(sessionId));
        if (!t) json(res, 400, { error: "Type a message first." });
        else if (!steer?.(t)) json(res, 409, { error: "That reply already finished." });
        else json(res, 200, { ok: true });
      } else if (p === "/local/claude/stop" && req.method === "POST") {
        const { runId, sessionId } = await body(req);
        const proc = runs.get(runId ?? runBySession.get(sessionId));
        if (proc) proc.kill("SIGINT");
        else if (sessionId && /^[0-9a-f-]{36}$/i.test(sessionId)) for (const pid of await procRuns(sessionId)) { try { process.kill(pid, "SIGINT"); } catch {} }
        json(res, 200, { ok: true });
      } else if (p === "/local/claude/sessions" && req.method === "GET") {
        const saved = await loadSessions(), ids = new Set(saved.map((s) => s.id));
        const fromTranscripts = await transcriptSessions(), firstMsg = new Map(fromTranscripts.map((t) => [t.id, t.title]));
        for (const s of saved) if (firstMsg.has(s.id) && !s.custom) s.title = firstMsg.get(s.id);
        const all = [...saved, ...fromTranscripts.filter((s) => !ids.has(s.id))]
          .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 40);
        const activeProcs = await activeProcSessions();
        json(res, 200, { sessions: all.map((s) => ({ ...s, running: runBySession.has(s.id) || activeProcs.has(s.id) })) });
      } else if (p === "/local/claude/brief" && req.method === "POST") {
        const { text } = await body(req);
        const src = String(text ?? "").trim().slice(0, 4000);
        if (!src) return json(res, 400, { error: "Nothing to summarize." }), true;
        json(res, 200, { brief: await brief(src) });
      } else if (p === "/local/claude/rename" && req.method === "POST") {
        const { id, title } = await body(req);
        if (!/^[0-9a-f-]{36}$/i.test(id ?? "")) return json(res, 400, { error: "Bad conversation id." }), true;
        const clean = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        if (!clean) return json(res, 400, { error: "Give it a name." }), true;
        const list = await loadSessions(), cur = list.find((s) => s.id === id);
        const known = cur ?? (await transcriptSessions()).find((s) => s.id === id);
        if (!known) return json(res, 404, { error: "Conversation not found." }), true;
        // Renaming keeps its place in the list (no updatedAt bump).
        const entry = { ...known, title: clean, custom: true }; delete entry.external; delete entry.running;
        const others = list.filter((s) => s.id !== id);
        const idx = list.findIndex((s) => s.id === id);
        if (idx >= 0) others.splice(idx, 0, entry); else others.push(entry);
        await writeFile(sessionsFile, JSON.stringify(others.slice(0, 50), null, 1));
        json(res, 200, { ok: true, title: clean });
      } else if (p === "/local/connections" && req.method === "GET") {
        json(res, 200, { services: await laptopServices(), checkedAt: new Date().toISOString() });
      } else if (p === "/local/connections/action" && req.method === "POST") {
        const { action } = await body(req);
        if (action === "onepay-login") {
          // Starts the hub's private OnePay sign-in; the browser opens on this laptop.
          const hub = (path, method, headers, data) => new Promise((ok, no) => {
            const q = httpRequest({ host: "127.0.0.1", port: 41820, path, method, headers: { host: "127.0.0.1:41820", ...headers }, timeout: 8000 }, (r) => { let t = ""; r.on("data", (c) => (t += c)); r.on("end", () => ok({ code: r.statusCode, body: t })); });
            q.on("error", no); q.on("timeout", () => q.destroy(new Error("Hub timed out."))); q.end(data);
          });
          try {
            const st = await hub("/api/status", "GET", {});
            const csrf = JSON.parse(st.body).csrf, data = JSON.stringify({ action: "authorize", providerId: "onepay" });
            const r = await hub("/api/control", "POST", { origin: "http://127.0.0.1:41820", "x-hub-csrf": csrf, "content-type": "application/json", "content-length": Buffer.byteLength(data) }, data);
            return json(res, r.code === 200 ? 200 : 502, r.code === 200 ? { ok: true, notice: "Sign-in opened in the browser on your laptop." } : { error: (JSON.parse(r.body).error ?? "The hub refused.").slice(0, 200) }), true;
          } catch { return json(res, 502, { error: "The data hub isn't answering on the laptop." }), true; }
        }
        const unit = String(action ?? "").startsWith("restart:") ? action.slice(8) : null;
        if (!unit || !SERVICES[unit]) return json(res, 400, { error: "Unknown action." }), true;
        const r = await run("systemctl", ["--user", "restart", unit], 15000);
        laptopCache = null;
        json(res, r.ok ? 200 : 500, r.ok ? { ok: true } : { error: (r.err || r.out).trim().slice(0, 300) || "Restart failed." });
      } else if (p === "/local/store" && req.method === "GET") {
        json(res, 200, { data: await storeRead(nsOf(url.searchParams.get("ns"))) });
      } else if (p === "/local/store" && req.method === "POST") {
        json(res, 200, { data: await storeWrite(await body(req)) });
      } else if (p.startsWith("/local/games/") && req.method === "GET") {
        const name = p.slice("/local/games/".length).replace(/\/$/, "");
        if (!/^[a-z0-9-]{1,40}$/.test(name)) return json(res, 404, { error: "Not found." }), true;
        const html = await readFile(join(gamesDir, name + ".html")).catch(() => null);
        if (!html) return json(res, 404, { error: "Not found." }), true;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(html);
      } else if (p === "/local/claude/history" && req.method === "GET") {
        const id = url.searchParams.get("id") ?? "";
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json(res, 400, { error: "Bad conversation id." }), true;
        json(res, 200, { messages: await history(id), running: await isRunning(id) });
      } else json(res, 404, { error: "Not found." });
    } catch (e) {
      if (!res.headersSent) json(res, e.status ?? 500, { error: e.message });
      else res.end();
    }
    return true;
  };
  handle.refreshBusy = () => runs.size + startingSessions.size + briefing.size + [...terms.values()].filter(isTermBusy).length;
  return handle;
}
