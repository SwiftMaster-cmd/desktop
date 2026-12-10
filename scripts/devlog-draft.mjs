#!/usr/bin/env node
// Devlog drafts from what actually shipped. Monday = long devlog (the week), Thursday = one Short.
//   node scripts/devlog-draft.mjs facts [--days N]         print the gathered facts as JSON
//   node scripts/devlog-draft.mjs write devlog|short       write the draft file (no AI, always works)
//   node scripts/devlog-draft.mjs post devlog|short        write it, then have Claude polish it in the "Devlog drafts" chat
// Drafts: ~/Documents/devlog/drafts/. Private words from ~/.config/desktop-twin/private-terms.txt are
// replaced, and lines that touch money, health or people are flagged "check before saying on camera".
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOME = os.homedir();
const OUT = path.join(HOME, "Documents/devlog/drafts");
const STATE = path.join(HOME, ".local/state/devlog");
const OVERNIGHT = path.join(HOME, ".local/state/claude-overnight");
const TERMS = path.join(HOME, ".config/desktop-twin/private-terms.txt");
const TZ = "America/Chicago";
const cfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, "twin/config.json"), "utf8")); } catch { return {}; } })();
const TWIN = cfg.url || "https://example.invalid";

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const day = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(d));
const pretty = (d) => new Date(d).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
const terms = (() => { try { return fs.readFileSync(TERMS, "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#")); } catch { return []; } })();
export const scrub = (s) => terms.reduce((t, w) => t.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[private]"), String(s))
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z.]+/g, "[email]").replace(/\/home\/[a-z0-9_-]+/g, "~");
const SENSITIVE = /\$\d|budget|cap\b|spend|money|pay\b|paycheck|bet|vap|sleep|heart|hr\b|health|food|meal|weight|onepay|bank|contact|people|boss|coworker|photo/i;

// Which screen of the twin shows a change, from the files it touched.
const SCREENS = [
  [/claude-terminal|ct-kit|ct-viz|codex-chat/, "claude", "the chat"],
  [/tv-mode|tv-wall/, "claude&tv=on", "TV mode"],
  [/home-dashboard/, "home", "Home"],
  [/onepay|finance/, "finance", "Finances"],
  [/photos|photo-/, "photos", "Photos"],
  [/development/, "development", "Development"],
  [/people|contacts/, "contacts", "Contacts"],
  [/organizer|calendar|reminder/, "calendar", "Plan"],
  [/connections/, "connections", "Connections"],
  [/style\.css|mobile|bottom-navigation|appearance/, "home", "the whole app's look"],
];

export function facts({ days = 7, since } = {}) {
  const after = since ?? new Date(Date.now() - days * 864e5).toISOString();
  const sep = "\x1f", recSep = "\x1e";
  const r = spawnSync("git", ["-C", root, "log", "--no-merges", `--since=${after}`, `--pretty=format:${recSep}%H${sep}%aI${sep}%s${sep}%b`, "--numstat"], { encoding: "utf8", maxBuffer: 64 << 20 });
  const commits = (r.stdout || "").split(recSep).filter(Boolean).map((rec) => {
    const [head, ...rest] = rec.split("\n");
    const [sha, date, subject, body = ""] = (head + "\n" + rest.join("\n")).split(sep);
    const stat = rest.filter((l) => /^\d+\t\d+\t/.test(l)).map((l) => { const [a, d, f] = l.split("\t"); return { f, add: +a, del: +d }; });
    const bodyText = body.split("\n").filter((l) => l && !/^\d+\t\d+\t/.test(l) && !/^Co-Authored-By/i.test(l)).join(" ").trim();
    const by = /Claude/i.test(body) ? "Claude" : "Codex"; // Claude's commits carry its co-author line; Codex's don't
    const files = stat.map((s) => s.f);
    const screens = [...new Map(SCREENS.filter(([re]) => files.some((f) => re.test(f))).map(([, v, n]) => [v, n])).entries()];
    const clean = scrub(subject), short = clean.replace(/^[\w ]{1,24}\d\/\d: /, "").split(/: (?=[a-z])|\s\(|; | — /)[0].slice(0, 80);
    return { sha: sha.slice(0, 7), date, day: day(date), subject: short.length < 12 ? clean.slice(0, 80) : short, full: clean, why: scrub(bodyText).slice(0, 400), by, files: files.length, lines: stat.reduce((n, s) => n + s.add + s.del, 0), tests: files.filter((f) => f.startsWith("test/")).length, screens, sensitive: SENSITIVE.test(subject + " " + bodyText) };
  });
  const nights = readJson(path.join(OVERNIGHT, "nights.json"), []).filter((n) => n.start >= after);
  const queue = readJson(path.join(OVERNIGHT, "queue.json"), []);
  const corrections = readJson(path.join(OVERNIGHT, "corrections.json"), []);
  return {
    from: after, to: new Date().toISOString(),
    totals: { commits: commits.length, lines: commits.reduce((n, c) => n + c.lines, 0), days: new Set(commits.map((c) => c.day)).size, byClaude: commits.filter((c) => c.by === "Claude").length, byCodex: commits.filter((c) => c.by === "Codex").length, withTests: commits.filter((c) => c.tests).length },
    commits,
    overnight: { nights: nights.length, built: nights.flatMap((n) => n.items ?? []).length, stopped: nights.filter((n) => !(n.items ?? []).length).map((n) => scrub(n.stopReason ?? "").slice(0, 160)), queued: queue.filter((q) => q.status === "pending").length },
    corrections: (Array.isArray(corrections) ? corrections : []).filter((c) => (c.at ?? c.date ?? "") >= after).length,
  };
}

// Biggest changes first: lines changed, with a bonus for anything you can see on screen.
const rank = (cs) => [...cs].sort((a, b) => (b.lines + (b.screens.length ? 400 : 0)) - (a.lines + (a.screens.length ? 400 : 0)));
const shot = (c) => (c.screens[0] ? `${TWIN}/?view=${c.screens[0][0]}` : null);

export function draft(kind, f) {
  const top = rank(f.commits);
  const pick = kind === "short" ? top.filter((c) => c.screens.length).slice(0, 1) : top.slice(0, 3);
  const L = [];
  const flag = (c) => (c.sensitive ? " ⚠️ check before saying on camera" : "");
  if (!pick.length) return `# No ${kind} this time\n\nNothing visible shipped between ${pretty(f.from)} and ${pretty(f.to)}. Skip this slot or record a "what's next" update.\n`;
  if (kind === "short") {
    const c = pick[0];
    L.push(`# Short · ${pretty(f.to)}`, "", `**Title:** ${c.subject}`, `**Length:** under 60s · vertical`, "",
      "## Script", `1. **Hook (0–3s):** "My AI built this while I was at work: ${c.subject.charAt(0).toLowerCase() + c.subject.slice(1)}."${flag(c)}`,
      `2. **Before (3–15s):** show ${c.screens[0][1]} the way it was.`,
      `3. **After (15–45s):** the same screen now.${c.why ? ` Why: ${c.why}` : ""}`,
      `4. **Close (45–60s):** "Built by ${c.by}. Full devlog Monday."`, "",
      "## Shots", `- Twin: ${shot(c)}`, `- Phone (390×844) and laptop`, `- Commit \`${c.sha}\` on screen for 1s`, "",
      "## Caption", `${c.subject}. Built by AI, in public. #buildinpublic #ai #devlog #claude`, "");
    return L.join("\n");
  }
  const t = f.totals;
  L.push(`# Devlog · week of ${pretty(f.from)}–${pretty(f.to)}`, "",
    `**Title idea:** ${pick[0].subject} (+${t.commits - 1} more changes)`, `**Length:** 6–10 min`, "",
    "## Numbers for the intro",
    `- ${t.commits} changes over ${t.days} days · ${t.lines.toLocaleString()} lines`,
    `- ${t.byClaude} by Claude · ${t.byCodex} by Codex · ${t.withTests} came with tests`,
    `- Overnight: ${f.overnight.nights} nights ran, ${f.overnight.built} items built, ${f.overnight.queued} still queued`,
    ...(f.overnight.stopped.length ? [`- Nights that stopped early: ${f.overnight.stopped.length} (why: ${f.overnight.stopped[0]})`] : []),
    ...(f.corrections ? [`- I corrected the AI ${f.corrections}× this week — good honest segment`] : []), "",
    "## Hook (first 15s)", `"This week my AI assistants shipped ${t.commits} changes to my personal desktop app while I was at work. Here are the ${pick.length} that matter."`, "");
  pick.forEach((c, i) => {
    L.push(`## Part ${i + 1}: ${c.subject}${flag(c)}`,
      `- **What:** ${c.full}${c.screens.length ? ` (on ${c.screens.map((s) => s[1]).join(", ")})` : ""}`,
      `- **Why:** ${c.why || "say the problem in one sentence: what bugged you before this"}`,
      `- **How:** ${c.by} · ${c.files} files · ${c.lines} lines${c.tests ? ` · ${c.tests} test file(s)` : ""} · \`${c.sha}\``,
      ...(shot(c) ? [`- **Shot:** ${shot(c)}`] : []), "");
  });
  const rest = top.slice(pick.length, pick.length + 8);
  if (rest.length) L.push("## Quick hits (montage)", ...rest.map((c) => `- ${c.subject}${flag(c)}`), "");
  L.push("## Close", `"Try the demo at ${TWIN} — it's the real app with made-up data. Short on Thursday."`, "",
    "## Description", `${t.commits} changes this week: ${pick.map((c) => c.subject.toLowerCase()).join("; ")}. Demo: ${TWIN}`, "", "#buildinpublic #ai #claude #devlog #webdev", "");
  return L.join("\n");
}

function write(kind) {
  if (!["devlog", "short"].includes(kind)) { console.error("usage: write devlog|short"); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(STATE, { recursive: true });
  const st = readJson(path.join(STATE, "state.json"), {});
  const f = facts(kind === "short" ? { days: 4 } : { since: st.lastDevlog ?? new Date(Date.now() - 7 * 864e5).toISOString() });
  const file = path.join(OUT, `${day(Date.now())}-${kind}.md`);
  fs.writeFileSync(file, draft(kind, f));
  if (kind === "devlog") fs.writeFileSync(path.join(STATE, "state.json"), JSON.stringify({ ...st, lastDevlog: f.to }, null, 1));
  return { file, f };
}

async function post(kind) {
  const { file, f } = write(kind);
  const st = readJson(path.join(STATE, "state.json"), {});
  const redeploy = `First refresh the public twin so the shots match: in ${root} run \`npm run twin:build\` (it fails if the privacy scan finds anything; then stop and tell me), copy only dist-twin/ into a new empty temp folder with a netlify.toml that has no build command, and deploy that folder to Netlify site ${cfg.netlifySite ?? "the twin"} (id ${cfg.netlifySiteId ?? "?"}); never deploy the repo itself. Confirm app.mjs on ${TWIN} matches dist-twin/app.mjs. Then: `;
  const prompt = `Automatic ${kind === "short" ? "Thursday Short" : "Monday devlog"} draft. ${redeploy}Read ${file} (already written from git history; private words replaced). Rewrite it so I can read it straight to camera: plain spoken sentences, the why first, no jargon. Keep every ⚠️ flag and every twin link. Don't commit or change any code. Reply in kit format: the opening line says what the ${kind} is about; the view shows the script as kit.steps, the shot list, and the caption in kit.code so I can copy it; kit.know holds the numbers (${f.totals.commits} changes). Then update the file with your version.`;
  const body = { prompt, mode: "auto", ...(st.session ? { sessionId: st.session } : {}) };
  const h = { "content-type": "application/json", origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin" };
  const r = await fetch("http://127.0.0.1:3000/local/claude", { method: "POST", headers: h, body: JSON.stringify(body), signal: AbortSignal.timeout(15 * 60e3) }).catch((e) => ({ ok: false, status: e.message }));
  if (!r.ok) { console.error(`draft written to ${file}; chat unavailable (${r.status}), not polished`); process.exitCode = 1; return; }
  let session = st.session ?? null, done = false, buf = "";
  for await (const c of r.body) { buf += Buffer.from(c).toString(); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const ev = JSON.parse(line); if (!session && ev.session_id) session = ev.session_id; if (ev.type === "result") done = !ev.is_error; } catch {} } }
  if (session && session !== st.session) await fetch("http://127.0.0.1:3000/local/claude/rename", { method: "POST", headers: h, body: JSON.stringify({ id: session, title: "Devlog drafts" }) }).catch(() => {});
  fs.writeFileSync(path.join(STATE, "state.json"), JSON.stringify({ ...readJson(path.join(STATE, "state.json"), {}), session }, null, 1));
  console.log(done ? `posted ${kind} draft to "Devlog drafts" (${file})` : `draft written to ${file}; the chat turn did not finish`);
  if (!done) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, arg, ...rest] = process.argv.slice(2);
  if (cmd === "facts") console.log(JSON.stringify(facts({ days: Number(rest[0] ?? (arg === "--days" ? rest[0] : 7)) || 7 }), null, 1));
  else if (cmd === "write") console.log(write(arg).file);
  else if (cmd === "post") await post(arg);
  else { console.error("devlog-draft.mjs facts|write devlog|short|post devlog|short"); process.exit(2); }
}
