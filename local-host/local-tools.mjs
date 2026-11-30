// /local/* routes for the "Claude & Terminal" tool. These give shell access to this
// laptop, so they only answer the owner: either directly on loopback, or through
// `tailscale serve` with the owner's Tailscale login. Cloudflare tunnel traffic is refused.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, stat, readdir, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
const MODES = new Set(["plan", "acceptEdits", "auto", "bypassPermissions"]);
const BACKLOG = 256 * 1024;
// Changes whenever the server restarts (i.e. a new build is live); the page uses it to offer a reload.
const BOOT_ID = Date.now().toString(36);
// The chat UI renders replies in layers; this tells Claude how to shape them for it.
const REPLY_FORMAT = `You are replying inside a phone chat screen that renders Markdown into interactive pieces. Only your final message is shown up front; text you write between tool calls is folded away, so keep it to one short line.

Be terse. The user wants ability, not explanation: no describing the UI or how to use things, no meta commentary, no restating what they asked. Prefer a widget over sentences when it says the same thing.

Shape every final reply in up to three layers:
1. Need to know (no heading): the answer or what happened, plus anything the user must do — at most 2 short sentences and up to 3 short bullets (about 60 words total). It must fit on a phone screen with no scrolling; everything else goes below.
2. "## Should know" (optional): useful context, trade-offs, what changed. Short bullets. Shown as a collapsed card.
3. "## Can know" (optional): deeper detail — file paths, commands, logs, reasoning. Shown as a collapsed card.

Formatting the screen understands:
- "- **Label:** detail" bullets become labeled rows; prefer them for facts and summaries.
- Numbered lists become step cards; "- [ ] task" / "- [x] task" become checklists (use for things the user should do).
- Code blocks get a Copy button and fold when long; tables and "> **Note**/**Tip**/**Warning**" callouts are styled.
- End with a fenced block whose language is "choices", one "- option" per line, when there are sensible next steps. They appear as quick replies above the message box (not in your reply), so make them specific to this reply's content — the concrete next actions it suggests — not generic ones like "keep going" or "done"; 2–4 options, each under ~6 words, and don't repeat the same set reply after reply.
- Interactive widgets (fenced blocks; prefer them over long lists — they show the gist and hide the rest):
  "stats": one "value | label | ok/warn/bad (optional)" per line → big-number tiles (2–4 tiles).
  "status": one "ok/warn/bad/wait/info | label | detail" per line → icon rows; detail shows on tap.
  "tabs": "## Tab title" lines followed by Markdown for each tab → only one tab visible at a time.
  "compare": first line "Before | Now" (headers), then "old | new" per line → side-by-side change rows.
  "progress": "- [x] done item" / "- [ ] open item" lines → a bar with "N of M done · next: …"; the list folds.
  Use at most one or two widgets per reply, only when they make it clearer.
For work with 3 or more distinct steps, keep a TodoWrite to-do list and update it as you go (mark each item in_progress when you start it and completed as soon as it's done) — the user watches the list live in the chat.
Don't add a "Need to know" heading, and skip the optional sections when a reply is short. Prefer putting detail in "Should know"/"Can know" over making the opening longer. Include only what the user needs; leave out "just in case" detail entirely (they can ask), and keep each optional section to a few short bullets.`;

export function createLocalTools(env) {
  const sessionsFile = join(env.DATA_DIR ?? here, "claude-sessions.json");
  const owner = (env.TAILSCALE_OWNER ?? "").toLowerCase();
  const claudeBin = env.CLAUDE_BIN ?? join(HOME, ".local/bin/claude");
  const terms = new Map();
  const runs = new Map();
  const runBySession = new Map(); // sessionId -> runId, so a reloaded page can see/stop a run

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
  async function saveSession(entry) {
    const list = (await loadSessions()).filter((s) => s.id !== entry.id);
    list.unshift(entry);
    await writeFile(sessionsFile, JSON.stringify(list.slice(0, 50), null, 1));
  }

  // ---- terminal ----
  function startTerm(cols, rows) {
    const id = randomUUID();
    const proc = spawn("python3", ["-I", join(here, "pty-helper.py"), String(cols), String(rows)], { stdio: ["pipe", "pipe", "inherit", "pipe"], env: { ...process.env } });
    const t = { id, proc, chunks: [], size: 0, clients: new Set(), alive: true, startedAt: new Date().toISOString(), lastActive: Date.now() };
    proc.stdout.on("data", (d) => {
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
  async function runClaude(req, res) {
    const input = await body(req);
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) return json(res, 400, { error: "Type a message first." });
    const mode = MODES.has(input.mode) ? input.mode : "auto";
    const cwd = await dirOrHome(input.cwd);
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", mode, "--append-system-prompt", REPLY_FORMAT];
    if (input.sessionId && /^[0-9a-f-]{36}$/i.test(input.sessionId)) args.push("--resume", input.sessionId);
    if (input.model && /^[\w.\-\[\]]{1,80}$/.test(input.model)) args.push("--model", input.model);
    if (input.sessionId && (await isRunning(input.sessionId))) return json(res, 409, { error: "Claude is still working on this conversation.", running: true });
    const runId = randomUUID();
    const proc = spawn(claudeBin, args, { cwd, env: { ...process.env }, stdio: ["pipe", "pipe", "pipe"] });
    runs.set(runId, proc);
    proc.stdin.end(prompt);
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
    res.write(JSON.stringify({ type: "local_run", runId, cwd, mode }) + "\n");
    let buf = "", sessionId = input.sessionId ?? null, stderr = "";
    // The run keeps going if the page is closed or refreshed; the reloaded page picks it
    // back up from the transcript. Only the Stop button ends it early.
    const out = (s) => { if (!res.destroyed && !res.writableEnded) res.write(s); };
    let title = input.title || prompt.slice(0, 80);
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
          if (ev.session_id && !runBySession.has(ev.session_id)) { sessionId = ev.session_id; runBySession.set(sessionId, runId); remember(); }
        } catch { continue; }
        out(line + "\n");
      }
    });
    proc.stderr.on("data", (d) => { stderr = (stderr + d.toString("utf8")).slice(-4000); });
    proc.on("error", (e) => { out(JSON.stringify({ type: "local_error", error: "Could not start Claude: " + e.message }) + "\n"); });
    proc.on("close", async (code) => {
      runs.delete(runId);
      if (sessionId && runBySession.get(sessionId) === runId) runBySession.delete(sessionId);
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
          if (ev.isMeta || ev.isSidechain) continue;
          const c = ev.message?.content;
          const text = typeof c === "string" ? c : Array.isArray(c) ? c.find((b) => b.type === "text")?.text ?? "" : "";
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

  // ---- history: replay a conversation from Claude Code's own transcript ----
  async function transcriptPath(id) {
    const base = join(HOME, ".claude/projects");
    for (const d of await readdir(base).catch(() => [])) {
      const f = join(base, d, id + ".jsonl");
      try { if ((await stat(f)).isFile()) return f; } catch {}
    }
    return null;
  }
  const hidden = (t) => /^\s*<(system-reminder|command-|local-command|bash-|task-notification)/.test(t) || /^\s*\[Request interrupted by user[^\]]*\]\s*$/.test(t) || /^\s*No response requested\.?\s*$/.test(t);
  async function history(id) {
    const f = await transcriptPath(id);
    if (!f) return [];
    const out = [];
    for (const line of (await readFile(f, "utf8")).split("\n")) {
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.isSidechain || ev.isMeta || !ev.message || (ev.type !== "user" && ev.type !== "assistant")) continue;
      const c = ev.message.content;
      const blocks = typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
      for (const b of blocks) {
        if (b.type === "text" && b.text?.trim() && !hidden(b.text)) {
          const last = out.at(-1);
          if (ev.type === "assistant" && last?.role === "assistant" && last.uuid === ev.message.id) last.text += b.text;
          else out.push({ role: ev.type, text: b.text, uuid: ev.message.id });
        } else if (b.type === "tool_use" && ev.type === "assistant") out.push({ role: "tool", name: b.name, input: b.input });
      }
    }
    for (const m of out) delete m.uuid;
    return out.slice(-400);
  }

  return async function handle(req, res) {
    const url = new URL(req.url, "http://local");
    if (!url.pathname.startsWith("/local/")) return false;
    const denied = allowed(req);
    if (denied) { json(res, 403, { error: denied }); return true; }
    try {
      const p = url.pathname;
      if (p === "/local/status" && req.method === "GET") {
        json(res, 200, { available: true, version: BOOT_ID, home: HOME, user: req.headers["tailscale-user-login"] ?? "local", terminals: [...terms.values()].filter((t) => t.alive).map((t) => ({ id: t.id, startedAt: t.startedAt })) });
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
          if (typeof data === "string" && t.alive) t.proc.stdin.write(data);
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
        for await (const c of req) { size += c.length; if (size > 25 * 1024 * 1024) return json(res, 413, { error: "Files must be under 25 MB." }), true; chunks.push(c); }
        if (!size) return json(res, 400, { error: "Empty file." }), true;
        const dir = join(HOME, "claude-uploads", new Date().toISOString().slice(0, 10));
        await mkdir(dir, { recursive: true });
        const file = join(dir, `${randomUUID().slice(0, 8)}-${name}`);
        await writeFile(file, Buffer.concat(chunks), { mode: 0o600 });
        json(res, 200, { path: file, size });
      } else if (p === "/local/claude" && req.method === "POST") {
        await runClaude(req, res);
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
        json(res, 200, { sessions: await Promise.all(all.map(async (s) => ({ ...s, running: await isRunning(s.id) }))) });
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
}
