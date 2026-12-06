#!/usr/bin/env node
// The nine-stage flow (docs/automatic-upgrades.md) for every implementation, adapted to interactive work.
//   node scripts/ui-flow.mjs begin <name>              stages 1-5: gate, inspect, limits, base SHA, isolated worktree
//   node scripts/ui-flow.mjs ship <name> "message"     stages 6-7: commit candidate, verify from clean main, ff-merge, build, push, queue apply
//   node scripts/ui-flow.mjs confirm                    stage 8: the live build is the one just shipped
// Stage 9: a failing stage stops; the branch and worktree are kept; main, user work and history are never reset or force-pushed.
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wtBase = path.resolve(root, "../automatic-upgrades");
const [cmd, name, ...rest] = process.argv.slice(2);
const sh = (cwd, c, a, opt = {}) => spawnSync(c, a, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, ...opt });
const git = (cwd, ...a) => { const r = sh(cwd, "git", a); if (r.status !== 0) stop(`git ${a.join(" ")} failed: ${r.stderr.trim()}`); return r.stdout.trim(); };
const stage = (n, t) => console.log(`\n[${n}/9] ${t}`);
const stop = (why) => { console.error(`\nSTOPPED: ${why}\nStage 9: nothing in main was reset or overwritten; any candidate branch/worktree is kept for diagnosis.`); process.exit(1); };
const liveStatus = async () => { try { return await (await fetch("http://localhost:3000/local/update-status")).json(); } catch { return null; } };

if (cmd === "begin") {
  if (!/^[a-z0-9-]+$/.test(name ?? "")) stop("usage: begin <short-kebab-name>");
  stage(1, "gate: main is a clean checkout and the app is reachable");
  const dirty = git(root, "status", "--porcelain"); if (dirty) stop("main has uncommitted work:\n" + dirty);
  const st = await liveStatus(); console.log(st ? `  app reachable, update state: ${st.state}` : "  app not reachable (publishing will still push; apply is queued)");
  stage(2, "inspect: current branch and recent history");
  console.log("  " + git(root, "branch", "--show-current") + "\n" + git(root, "log", "--oneline", "-3").replace(/^/gm, "  "));
  stage(3, "limits: one change per worktree; at most 30 files / 3000 lines at ship time");
  stage(4, "base SHA");
  const base = git(root, "rev-parse", "HEAD"); console.log("  " + base);
  stage(5, "isolated worktree");
  fs.mkdirSync(wtBase, { recursive: true }); const wt = path.join(wtBase, name);
  git(root, "worktree", "add", "-q", "-b", `ui/${name}`, wt, base);
  const ex = path.resolve(root, git(root, "rev-parse", "--git-path", "info/exclude")); if (!fs.existsSync(ex) || !fs.readFileSync(ex, "utf8").includes("\nnode_modules\n")) fs.appendFileSync(ex, "\nnode_modules\n"); // the dependency symlink must not make the candidate look dirty
  if (!fs.existsSync(path.join(wt, "node_modules"))) fs.symlinkSync(path.join(root, "node_modules"), path.join(wt, "node_modules"));
  console.log(`  edit here, never in main: ${wt}\n  then: node scripts/ui-flow.mjs ship ${name} "message"`);
} else if (cmd === "ship") {
  const msg = rest.join(" ").trim(), wt = path.join(wtBase, name ?? ""); if (!msg || !fs.existsSync(wt)) stop("usage: ship <name> \"message\" (after begin)");
  stage(5, "commit the candidate in its worktree");
  git(wt, "add", "-A", "--", ".", ":!node_modules");
  if (git(wt, "status", "--porcelain")) git(wt, "commit", "-q", "-m", `${msg}\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`);
  const base = git(wt, "merge-base", "HEAD", git(root, "rev-parse", "HEAD")), cand = git(wt, "rev-parse", "HEAD");
  if (git(root, "rev-parse", "HEAD") !== base) stop("main moved since begin; rebase the candidate onto main, then ship again");
  const stat = git(wt, "diff", "--stat", base, cand); console.log(stat.split("\n").slice(-6).map((l) => "  " + l).join("\n"));
  stage(6, "verify: render + assert at phone and wide, then the trusted validator (tests, build, site validation)");
  let r = sh(wt, "node", ["scripts/ui-verify.mjs"], { stdio: "inherit" }); if (r.status !== 0) stop("render/assert failed (screenshots in /tmp/ui-verify). Fix in the worktree, then ship again.");
  r = sh(root, "node", ["scripts/verify-upgrade.mjs", "--base", base, "--candidate", wt], { stdio: ["ignore", "pipe", "inherit"] }); if (r.status !== 0) stop("validator rejected the candidate");
  const res = JSON.parse(r.stdout.trim().split("\n").pop()); console.log("  validator:", res.checks.map((c) => `${c.command}:${c.passed ? "ok" : "FAIL"}`).join(" "));
  stage(7, "publish: fast-forward main, build, push, queue apply");
  if (git(root, "status", "--porcelain")) stop("main changed during verification");
  git(root, "merge", "--ff-only", `ui/${name}`);
  r = sh(root, "npm", ["run", "build", "--silent"], { stdio: "inherit" }); if (r.status !== 0) stop("build failed after merge (main is at the candidate; fix forward in a new begin)");
  r = sh(root, "git", ["push", "-q"], { stdio: "inherit" }); if (r.status !== 0) stop("push failed; merged locally, retry `git push`");
  spawn("bash", ["-c", `for i in $(seq 120); do curl -s -XPOST localhost:3000/local/update-apply -H "content-type: application/json" -d '{"force":false}' | grep -q '"ok":true' && break; sleep 5; done`], { detached: true, stdio: "ignore" }).unref();
  git(root, "worktree", "remove", "--force", wt);
  console.log(`\nshipped ${cand.slice(0, 7)}. It applies once no turn is running. Stage 8 next: node scripts/ui-flow.mjs confirm`);
} else if (cmd === "confirm") {
  stage(8, "verify the live build is the shipped one");
  const st = await liveStatus(); if (!st) stop("app not reachable");
  const same = st.bootBuildId === st.pendingBuildId || st.state === "up-to-date" || !st.pendingBuildId;
  console.log(`  state: ${st.state}  running build: ${st.bootBuildId?.slice(0, 8)}  staged build: ${st.pendingBuildId?.slice(0, 8) ?? "none"}`);
  console.log(same ? "  live: the running build is the latest staged one" : "  NOT YET live: a newer build is staged and waiting for the turn to end");
  process.exit(same ? 0 : 3);
} else stop("usage: ui-flow.mjs begin|ship|confirm");
