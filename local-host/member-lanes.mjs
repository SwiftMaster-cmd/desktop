// Member build lanes: each member gets their own git repo (branches, commits, undo), their own lane.json that changes
// how THEIR AI, automations and schedules work, and a sandboxed runner for their scripts. It affects their account only.
//
// Walls (why this is safe to hand to other people):
//  - Everything a member runs (their scripts AND git itself) runs inside bubblewrap: no network namespace (so no
//    127.0.0.1:3000 owner routes, no tailnet), no /home, no Vault, no other members; only their own lane folder is
//    writable, mounted at /lane. Time, memory, process and output caps apply.
//  - git runs sandboxed too, so hooks, filters or fsmonitor in a member-edited .git/config can't escape.
//  - lane.json is validated and clamped; the overlay is looked up by the caller's own slug, so it never applies to
//    the owner or another member. The owner can list, pause and stop any lane.
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir, appendFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";

export const LANE_DEFAULT = {
  ai: { system: "", model: "" },
  automations: [], // { id, match: "regex", reply: "text" } — replies the member's own chat gives without the model
  schedules: [], // { id, everyMin: 5..1440, run: "scripts/x.mjs", enabled: true }
};
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/, SCRIPT = /^[a-zA-Z0-9_\-/]{1,120}\.(mjs|js)$/, BRANCH = /^[a-zA-Z0-9][a-zA-Z0-9._\-/]{0,59}$/;
const MAX = { automations: 30, schedules: 20, system: 4000, reply: 2000, runMs: 60_000, out: 20_000, memMB: 256 };

/** Validate and clamp a member's lane.json. Unknown keys are dropped; bad entries are skipped with a reason. */
export function cleanLane(raw) {
  const lane = { ai: { system: "", model: "" }, automations: [], schedules: [] }, problems = [];
  const r = raw && typeof raw === "object" ? raw : {};
  if (typeof r.ai?.system === "string") lane.ai.system = r.ai.system.slice(0, MAX.system);
  if (typeof r.ai?.model === "string" && /^[a-zA-Z0-9._:\-/]{1,60}$/.test(r.ai.model)) lane.ai.model = r.ai.model;
  for (const a of (Array.isArray(r.automations) ? r.automations : []).slice(0, MAX.automations)) {
    if (!ID.test(String(a?.id ?? ""))) { problems.push(`automation id "${a?.id}" invalid`); continue; }
    try { new RegExp(String(a.match ?? "")); } catch { problems.push(`automation ${a.id}: bad match`); continue; }
    if (!a.match || String(a.match).length > 200) { problems.push(`automation ${a.id}: match missing or too long`); continue; }
    lane.automations.push({ id: a.id, match: String(a.match), reply: String(a.reply ?? "").slice(0, MAX.reply) });
  }
  for (const s of (Array.isArray(r.schedules) ? r.schedules : []).slice(0, MAX.schedules)) {
    if (!ID.test(String(s?.id ?? ""))) { problems.push(`schedule id "${s?.id}" invalid`); continue; }
    if (!SCRIPT.test(String(s.run ?? "")) || String(s.run).includes("..")) { problems.push(`schedule ${s.id}: run must be a .mjs/.js path in your lane`); continue; }
    const every = Math.round(Number(s.everyMin));
    if (!(every >= 5 && every <= 1440)) { problems.push(`schedule ${s.id}: everyMin must be 5–1440`); continue; }
    lane.schedules.push({ id: s.id, everyMin: every, run: s.run, enabled: s.enabled !== false });
  }
  return { lane, problems };
}

/** The first automation whose match hits the text (case-insensitive), or null. Runs on the member's own text only. */
export function automationFor(lane, text) {
  for (const a of lane?.automations ?? []) { try { if (new RegExp(a.match, "i").test(String(text).slice(0, 2000))) return a; } catch {} }
  return null;
}

/** bubblewrap argv: read-only system + node, their lane at /lane (rw), nothing else; no network. */
export function sandboxArgs(laneDir, nodeDir, cmd) {
  const ro = ["/usr", "/etc/ssl", "/etc/alternatives"].filter(existsSync).flatMap((p) => ["--ro-bind", p, p]);
  return ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
    ...ro, "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/bin", "/bin",
    "--ro-bind", nodeDir, "/opt/node", "--bind", laneDir, "/lane", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--setenv", "HOME", "/lane", "--setenv", "PATH", "/opt/node/bin:/usr/bin", "--setenv", "LANE", "1",
    "--setenv", "GIT_CONFIG_NOSYSTEM", "1", "--chdir", "/lane", "--", ...cmd];
}

export function createMemberLanes({ dataDir, bwrap = "/usr/bin/bwrap", nodeDir = dirname(dirname(process.execPath)), now = () => Date.now(), spawnImpl = spawn, onRun = null } = {}) {
  const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;
  const laneDir = (slug) => { if (!SLUG.test(slug)) throw Object.assign(new Error("Bad lane."), { status: 400 }); return join(dataDir, "members", slug, "build"); };
  const metaFile = join(dataDir, "members", "lanes.json"); // owner controls: { paused: {slug: true}, last: {"slug:id": ms} }
  const readJson = async (p, d) => { try { return JSON.parse(await readFile(p, "utf8")); } catch { return d; } };
  const running = new Map(); // slug -> child

  function sandboxed(slug, cmd, { ms = MAX.runMs } = {}) {
    return new Promise((resolve) => {
      const dir = laneDir(slug);
      const args = sandboxArgs(dir, nodeDir, ["/usr/bin/prlimit", "--nproc=64", `--cpu=${Math.ceil(ms / 1000)}`, `--fsize=${50 * 1024 * 1024}`, ...cmd]);
      const p = spawnImpl(bwrap, args, { stdio: ["ignore", "pipe", "pipe"] });
      let out = "", killed = false;
      const add = (b) => { if (out.length < MAX.out) out += b.toString().slice(0, MAX.out - out.length); };
      p.stdout?.on("data", add); p.stderr?.on("data", add);
      const t = setTimeout(() => { killed = true; p.kill("SIGKILL"); }, ms);
      p.on("error", (e) => { clearTimeout(t); resolve({ code: -1, out: String(e.message), killed }); });
      p.on("close", (code) => { clearTimeout(t); resolve({ code, out, killed }); });
    });
  }
  const git = (slug, ...a) => sandboxed(slug, ["/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=", "-c", "user.name=lane", "-c", "user.email=lane@local", ...a], { ms: 20_000 });

  async function ensure(slug) {
    const dir = laneDir(slug);
    if (existsSync(join(dir, ".git"))) return dir;
    await mkdir(join(dir, "scripts"), { recursive: true, mode: 0o700 });
    if (!existsSync(join(dir, "lane.json"))) await writeFile(join(dir, "lane.json"), JSON.stringify(LANE_DEFAULT, null, 2) + "\n", { mode: 0o600 });
    await writeFile(join(dir, "scripts", "hello.mjs"), `console.log("lane ok", new Date().toISOString());\n`, { flag: "a" });
    await git(slug, "init", "-q", "-b", "main"); await git(slug, "add", "-A"); await git(slug, "commit", "-qm", "Start my lane");
    return dir;
  }
  async function lane(slug) {
    try { return cleanLane(JSON.parse(await readFile(join(laneDir(slug), "lane.json"), "utf8"))).lane; } catch { return cleanLane({}).lane; }
  }
  async function audit(slug, entry) {
    await appendFile(join(dataDir, "members", slug, "lane-audit.jsonl"), JSON.stringify({ at: new Date(now()).toISOString(), ...entry }) + "\n", { mode: 0o600 }).catch(() => {});
  }
  async function run(slug, script, why = "manual") {
    if (!SCRIPT.test(script) || script.includes("..")) return { ok: false, error: "Script must be a .mjs/.js path in your lane." };
    const meta = await readJson(metaFile, {});
    if (meta.paused?.[slug]) return { ok: false, error: "Your lane is paused by the owner." };
    if (running.has(slug)) return { ok: false, error: "A job is already running in your lane." };
    await ensure(slug);
    running.set(slug, true);
    try {
      const r = await sandboxed(slug, ["/opt/node/bin/node", `--max-old-space-size=${MAX.memMB}`, script]);
      const rec = { kind: "run", why, script, code: r.code, killed: r.killed, out: r.out.slice(0, 4000) };
      await audit(slug, rec); onRun?.(slug, rec);
      return { ok: r.code === 0, ...rec };
    } finally { running.delete(slug); }
  }
  async function gitOp(slug, b = {}) {
    await ensure(slug);
    const br = String(b.branch ?? "");
    const need = () => { if (!BRANCH.test(br) || br.includes("..")) throw Object.assign(new Error("Bad branch name."), { status: 400 }); };
    let r;
    switch (b.op) {
      case "status": r = await git(slug, "status", "--short", "--branch"); break;
      case "branches": r = await git(slug, "branch", "--list", "--no-color"); break;
      case "log": r = await git(slug, "log", "--oneline", "-n", "30", "--no-color"); break;
      case "diff": r = await git(slug, "diff", "--no-color", "--stat", "-p", "HEAD"); break;
      case "branch": need(); r = await git(slug, "switch", "-c", br); break;
      case "switch": need(); r = await git(slug, "switch", br); break;
      case "commit": { await git(slug, "add", "-A"); r = await git(slug, "commit", "-qm", String(b.message ?? "Update my lane").slice(0, 200)); break; }
      case "undo": r = await git(slug, "revert", "--no-edit", "HEAD"); break;
      case "merge": need(); r = await git(slug, "merge", "--no-edit", br); break;
      default: throw Object.assign(new Error("Unknown git op."), { status: 400 });
    }
    if (!["status", "branches", "log", "diff"].includes(b.op)) await audit(slug, { kind: "git", op: b.op, branch: br || undefined, code: r.code });
    return { ok: r.code === 0, out: r.out };
  }
  async function status(slug) {
    const dir = await ensure(slug), raw = await readJson(join(dir, "lane.json"), {});
    const { lane: l, problems } = cleanLane(raw), meta = await readJson(metaFile, {});
    return { dir: "lane", lane: l, problems, paused: !!meta.paused?.[slug], running: running.has(slug),
      last: Object.fromEntries(Object.entries(meta.last ?? {}).filter(([k]) => k.startsWith(slug + ":")).map(([k, v]) => [k.slice(slug.length + 1), new Date(v).toISOString()])) };
  }

  /** Member routes: /local/lanes* — every call is scoped to the caller's own slug (from their login, never the body). */
  async function handle(req, res, m, { readBody, json }) {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    if (!p.startsWith("/local/lanes")) return false;
    const slug = m.slug;
    if (p === "/local/lanes" && req.method === "GET") return json(res, 200, await status(slug)), true;
    if (p === "/local/lanes/config" && req.method === "PUT") {
      const b = await readBody(req), { lane: l, problems } = cleanLane(b.lane ?? b);
      await ensure(slug); await writeFile(join(laneDir(slug), "lane.json"), JSON.stringify(l, null, 2) + "\n", { mode: 0o600 });
      await audit(slug, { kind: "config", problems }); return json(res, 200, { lane: l, problems }), true;
    }
    if (p === "/local/lanes/git" && req.method === "POST") return json(res, 200, await gitOp(slug, await readBody(req))), true;
    if (p === "/local/lanes/run" && req.method === "POST") return json(res, 200, await run(slug, String((await readBody(req)).script ?? ""))), true;
    if (p === "/local/lanes/audit" && req.method === "GET") {
      const t = await readFile(join(dataDir, "members", slug, "lane-audit.jsonl"), "utf8").catch(() => "");
      return json(res, 200, { entries: t.trim().split("\n").filter(Boolean).slice(-50).map((l) => JSON.parse(l)) }), true;
    }
    return json(res, 404, { error: "No such lane route." }), true;
  }

  /** Owner routes: /local/lanes/admin — list all lanes, pause/resume, stop. Call only after the owner check. */
  async function ownerHandle(req, res, { readBody, json }) {
    const p = new URL(req.url, "http://x").pathname;
    if (!p.startsWith("/local/lanes/admin")) return false;
    const meta = await readJson(metaFile, {});
    if (req.method === "GET") {
      const slugs = (await readdir(join(dataDir, "members"), { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && existsSync(join(dataDir, "members", d.name, "build", ".git"))).map((d) => d.name);
      return json(res, 200, { lanes: await Promise.all(slugs.map(async (s) => ({ slug: s, paused: !!meta.paused?.[s], running: running.has(s), schedules: (await lane(s)).schedules.length }))) }), true;
    }
    const b = await readBody(req), s = String(b.slug ?? "");
    if (!SLUG.test(s)) return json(res, 400, { error: "Bad slug." }), true;
    meta.paused ??= {};
    if (b.op === "pause") meta.paused[s] = true; else if (b.op === "resume") delete meta.paused[s]; else return json(res, 400, { error: "op: pause | resume" }), true;
    await mkdir(dirname(metaFile), { recursive: true }); await writeFile(metaFile, JSON.stringify(meta), { mode: 0o600 });
    return json(res, 200, { ok: true, slug: s, paused: !!meta.paused[s] }), true;
  }

  /** One scheduler pass: runs each member's due, enabled schedules (one job per member at a time). */
  async function tick() {
    const dirs = (await readdir(join(dataDir, "members"), { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && SLUG.test(d.name) && existsSync(join(dataDir, "members", d.name, "build", ".git")));
    const ran = [];
    for (const d of dirs) {
      const meta = await readJson(metaFile, {});
      if (meta.paused?.[d.name]) continue;
      for (const s of (await lane(d.name)).schedules.filter((x) => x.enabled)) {
        const key = `${d.name}:${s.id}`, last = meta.last?.[key] ?? 0;
        if (now() - last < s.everyMin * 60_000) continue;
        meta.last = { ...meta.last, [key]: now() };
        await mkdir(dirname(metaFile), { recursive: true }); await writeFile(metaFile, JSON.stringify(meta), { mode: 0o600 });
        ran.push({ slug: d.name, id: s.id, ...(await run(d.name, s.run, `schedule:${s.id}`)) });
        break; // at most one job per member per pass
      }
    }
    return ran;
  }
  let timer = null;
  const start = (ms = 60_000) => { timer ??= setInterval(() => tick().catch(() => {}), ms); timer.unref?.(); };
  const stop = () => { clearInterval(timer); timer = null; };
  return { ensure, lane, run, gitOp, status, handle, ownerHandle, tick, start, stop, laneDir };
}
