// Give a new editing conversation its own working copy where possible. This never
// commits, merges, cleans, resets, or removes anything in the selected source.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PROVIDERS = new Set(["codex", "claude", "antigravity", "grok"]);
const EDIT_MODES = new Set(["edit", "workspace-write", "acceptEdits", "auto", "bypassPermissions"]);
const READ_MODES = new Set(["read-only", "plan", "default"]);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const inside = (base, path) => { const rel = relative(base, path); return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep); };

async function directory(path) {
  const selected = resolve(String(path || homedir()).replace(/^~(?=$|\/)/, homedir()));
  try {
    const canonical = await realpath(selected);
    if (!(await stat(canonical)).isDirectory()) fail(400, "Choose an existing working folder.");
    return canonical;
  } catch (error) {
    if (error.status) throw error;
    fail(400, "Choose an existing working folder.");
  }
}

async function workspaceBase(dataDir, provider) {
  if (!dataDir) fail(500, "The private workspace location is unavailable.");
  await mkdir(resolve(dataDir), { recursive: true, mode: 0o700 });
  const anchor = await realpath(resolve(dataDir));
  let base = anchor;
  for (const part of ["agent-workspaces", provider]) {
    base = join(base, part);
    await mkdir(base, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; });
    const entry = await lstat(base);
    if (!entry.isDirectory() || entry.isSymbolicLink()) fail(409, "The private workspace path must be a real directory.");
    const canonical = await realpath(base);
    if (!inside(anchor, canonical)) fail(409, "The private workspace path leaves its data directory.");
    base = canonical;
  }
  return base;
}

async function git(cwd, args) {
  return (await execFileAsync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 30_000, maxBuffer: 2 * 1024 * 1024 })).stdout.trim();
}

/**
 * Chats work in the folder you chose (home included), so memory, files and live sites stay
 * where you expect; overlapping edits are coordinated with claims instead. Only when a new
 * editing chat asks for isolation does a clean Git project get its own branch/worktree,
 * retaining any selected subdirectory. Resumed chats, read-only work, dirty Git trees and
 * non-Git folders always keep their cwd.
 */
export async function prepareAgentWorkspace({ dataDir, provider, sessionId, requestedCwd, knownCwd, mode = "read-only", isolate = false } = {}) {
  if (!PROVIDERS.has(provider)) fail(400, "Choose Claude, Antigravity, Codex, or Grok.");
  if (!EDIT_MODES.has(mode) && !READ_MODES.has(mode)) fail(400, "Unsupported workspace mode.");
  const sourceCwd = await directory(knownCwd || requestedCwd);
  const shared = { cwd: sourceCwd, sourceCwd, isolated: false };
  // Never move a resumed conversation into a different working copy.
  if (!isolate || knownCwd || sessionId || !EDIT_MODES.has(mode)) return shared;
  if (sourceCwd === await directory(homedir())) return shared; // home is never copied

  let gitRoot;
  try { gitRoot = await directory(await git(sourceCwd, ["rev-parse", "--show-toplevel"])); }
  catch { return shared; }
  // A worktree from HEAD must not hide existing uncommitted work from a task.
  if (await git(gitRoot, ["status", "--porcelain=v1", "--untracked-files=all"])) return shared;
  let head;
  try { head = await git(gitRoot, ["rev-parse", "--verify", "HEAD"]); }
  catch { return shared; } // An unborn repository has no snapshot to isolate.

  const prefix = relative(gitRoot, sourceCwd);
  if (!inside(gitRoot, sourceCwd)) fail(409, "The selected folder is outside its repository.");
  const id = randomUUID(), branch = `desktop/${provider}/${id}`;
  const worktree = join(await workspaceBase(dataDir, provider), id);
  await git(gitRoot, ["worktree", "add", "-b", branch, worktree, head]);
  const cwd = join(worktree, prefix);
  // Empty source subdirectories may not be represented in Git's file snapshot.
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  return { cwd: await realpath(cwd), sourceCwd, isolated: true, branch };
}
