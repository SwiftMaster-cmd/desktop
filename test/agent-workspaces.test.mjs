import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { prepareAgentWorkspace } from "../local-host/agent-workspaces.mjs";

const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec("git", ["-C", cwd, ...args], { encoding: "utf8" })).stdout.trim();
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "desktop-workspaces-")), dataDir = join(root, "private"), repo = join(root, "project");
  await mkdir(repo);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, repo, dataDir };
}
async function repository(t) {
  const f = await fixture(t);
  await git(f.repo, "init", "--initial-branch=main");
  await writeFile(join(f.repo, "file.txt"), "original\n");
  await mkdir(join(f.repo, "nested"));
  await writeFile(join(f.repo, "nested", "tracked.txt"), "nested\n");
  await git(f.repo, "add", ".");
  await git(f.repo, "-c", "user.name=Workspace Test", "-c", "user.email=workspace@example.test", "commit", "-m", "Initial snapshot");
  return f;
}

test("editing chats from HOME keep working in HOME, even when isolation is requested", async t => {
  const f = await fixture(t);
  for (const isolate of [false, true]) {
    const [claude, codex] = await Promise.all(["claude", "codex"].map(provider => prepareAgentWorkspace({ dataDir: f.dataDir, provider, requestedCwd: homedir(), mode: "workspace-write", isolate })));
    for (const row of [claude, codex]) { assert.equal(row.isolated, false); assert.equal(row.cwd, await realpath(homedir())); }
  }
});

test("read-only tasks and resumed conversations retain their canonical working folder", async t => {
  const f = await fixture(t), alias = join(f.root, "alias");
  await symlink(f.repo, alias);
  for (const input of [{ mode: "plan" }, { mode: "workspace-write", knownCwd: alias }, { mode: "auto", sessionId: "existing-session" }]) {
    const row = await prepareAgentWorkspace({ dataDir: f.dataDir, provider: "claude", requestedCwd: alias, ...input });
    assert.equal(row.cwd, await realpath(f.repo));
    assert.equal(row.isolated, false);
  }
});

test("clean Git tasks use separate branches/worktrees only when asked, and preserve selected subdirectories", async t => {
  const f = await repository(t), originalHead = await git(f.repo, "rev-parse", "HEAD");
  const shared = await prepareAgentWorkspace({ dataDir: f.dataDir, provider: "claude", requestedCwd: f.repo, mode: "edit" });
  assert.equal(shared.isolated, false); assert.equal(shared.cwd, await realpath(f.repo));
  await appendFile(join(f.repo, ".git", "info", "exclude"), "\n.env\n");
  await writeFile(join(f.repo, ".env"), "LOCAL_ONLY=synthetic-secret\n");
  const [claude, codex] = await Promise.all(["claude", "codex"].map(provider => prepareAgentWorkspace({ dataDir: f.dataDir, provider, requestedCwd: join(f.repo, "nested"), mode: "edit", isolate: true })));
  assert.notEqual(claude.cwd, codex.cwd);
  assert.notEqual(claude.branch, codex.branch);
  for (const row of [claude, codex]) {
    assert.equal(row.isolated, true);
    assert.equal(await readFile(join(row.cwd, "tracked.txt"), "utf8"), "nested\n");
    assert.equal(await git(row.cwd, "branch", "--show-current"), row.branch);
    assert.equal(await git(row.cwd, "rev-parse", "HEAD"), originalHead);
    await assert.rejects(readFile(join(row.cwd, "..", ".env")), e => e.code === "ENOENT");
  }
  await writeFile(join(claude.cwd, "tracked.txt"), "Claude changes\n");
  assert.equal(await readFile(join(codex.cwd, "tracked.txt"), "utf8"), "nested\n");
  assert.equal(await readFile(join(f.repo, "nested", "tracked.txt"), "utf8"), "nested\n");
  assert.equal(await git(f.repo, "branch", "--show-current"), "main");
  assert.equal(await git(f.repo, "status", "--porcelain"), "");
});

test("dirty Git and non-Git folders are retained without discarding or copying user changes", async t => {
  const f = await repository(t);
  await writeFile(join(f.repo, "file.txt"), "unsaved user changes\n");
  const before = await git(f.repo, "status", "--porcelain");
  const row = await prepareAgentWorkspace({ dataDir: f.dataDir, provider: "codex", requestedCwd: f.repo, mode: "workspace-write" });
  assert.equal(row.isolated, false);
  assert.equal(row.cwd, f.repo);
  assert.equal(await git(f.repo, "status", "--porcelain"), before);
  assert.equal(await readFile(join(f.repo, "file.txt"), "utf8"), "unsaved user changes\n");
  await git(f.repo, "restore", "file.txt");
  await writeFile(join(f.repo, "untracked.txt"), "uncommitted new file\n");
  const untracked = await prepareAgentWorkspace({ dataDir: f.dataDir, provider: "claude", requestedCwd: f.repo, mode: "auto" });
  assert.equal(untracked.isolated, false);
  assert.equal(await readFile(join(f.repo, "untracked.txt"), "utf8"), "uncommitted new file\n");
  const plain = join(f.root, "plain"); await mkdir(plain);
  const nonGit = await prepareAgentWorkspace({ dataDir: f.dataDir, provider: "claude", requestedCwd: plain, mode: "auto" });
  assert.equal(nonGit.cwd, plain); assert.equal(nonGit.isolated, false);
});

test("invalid providers, missing folders, and redirected private workspace paths are rejected", async t => {
  const f = await fixture(t);
  await assert.rejects(prepareAgentWorkspace({ dataDir: f.dataDir, provider: "../other", mode: "edit" }), e => e.status === 400);
  await assert.rejects(prepareAgentWorkspace({ dataDir: f.dataDir, provider: "codex", requestedCwd: join(f.root, "missing"), mode: "edit" }), e => e.status === 400);
  const g = await repository(t);
  await mkdir(g.dataDir);
  await symlink(g.root, join(g.dataDir, "agent-workspaces"));
  await assert.rejects(prepareAgentWorkspace({ dataDir: g.dataDir, provider: "codex", requestedCwd: g.repo, mode: "edit", isolate: true }), e => e.status === 409);
});
