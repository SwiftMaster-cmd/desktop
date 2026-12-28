#!/usr/bin/env node
// The nine-stage flow (docs/automatic-upgrades.md) for every implementation, adapted to interactive work.
//   node scripts/ui-flow.mjs begin <name>              stages 1-5: gate, inspect, limits, base SHA, isolated worktree
//   node scripts/ui-flow.mjs ship <name> "message"     stages 6-7: commit candidate, verify from clean main, ff-merge, build, push, queue apply
//   node scripts/ui-flow.mjs confirm                    stage 8: the live build is the one just shipped
//   node scripts/ui-flow.mjs full-check                 full validator for fast-lane ships; a failure reverts that ship on main
// Fast lane (owner OK 2026-12-28): a change that only touches styles/Kit files (FAST below) ships after the screen checks,
// the Kit/style tests and a build (~3-4 min). The full validator (all tests) then runs via full-check and reverts the ship if it fails.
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
// Fast lane: only these files (styles, tokens, Kit, the screen-check harness and their tests). Never this script or anything protected.
const FAST = [/^public\/style\.css$/, /^public\/tokens\.css$/, /^public\/ct-kit\.mjs$/, /^scripts\/ui-verify\.mjs$/, /^test\/[\w-]*(kit|design|style|token)[\w-]*\.test\.mjs$/];
const isFast = (f) => FAST.some((re) => re.test(f));
const pendingFile = path.resolve(root, "../desktop-local/fast-lane-pending.json");
const readPending = () => { try { return JSON.parse(fs.readFileSync(pendingFile, "utf8")); } catch { return []; } };
const writePending = (p) => { fs.mkdirSync(path.dirname(pendingFile), { recursive: true }); fs.writeFileSync(pendingFile, JSON.stringify(p, null, 1)); };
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
  git(wt, "add", "-A");
  if (git(wt, "status", "--porcelain")) git(wt, "commit", "-q", "-m", `${msg}\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`);
  const base = git(wt, "merge-base", "HEAD", git(root, "rev-parse", "HEAD")), cand = git(wt, "rev-parse", "HEAD");
  if (git(root, "rev-parse", "HEAD") !== base) stop("main moved since begin; rebase the candidate onto main, then ship again");
  const stat = git(wt, "diff", "--stat", base, cand); console.log(stat.split("\n").slice(-6).map((l) => "  " + l).join("\n"));
  const files = git(wt, "diff", "--name-only", base, cand).split("\n").filter(Boolean), fast = files.length > 0 && files.every(isFast);
  stage(6, fast ? "verify (fast lane: styles/Kit only): render + assert at phone and wide, Kit/style tests, build" : "verify: render + assert at phone and wide, then the trusted validator (tests, build, site validation)");
  let r = sh(wt, "node", ["scripts/ui-verify.mjs"], { stdio: "inherit" }); if (r.status !== 0) stop("render/assert failed (screenshots in /tmp/ui-verify). Fix in the worktree, then ship again.");
  if (fast) {
    const tests = fs.readdirSync(path.join(wt, "test")).filter((f) => f.endsWith(".test.mjs") && /ct-kit|style\.css|tokens\.css/.test(fs.readFileSync(path.join(wt, "test", f), "utf8"))).map((f) => "test/" + f);
    r = sh(wt, "node", ["--test", ...tests], { stdio: ["ignore", "pipe", "pipe"] }); if (r.status !== 0) { console.error((r.stdout + r.stderr).split("\n").filter((l) => /^not ok|✖|Error/.test(l)).slice(0, 20).join("\n")); stop("Kit/style tests failed"); }
    console.log(`  ${tests.length} Kit/style test files passed`);
    r = sh(wt, "npm", ["run", "build", "--silent"], { stdio: "inherit" }); if (r.status !== 0) stop("build failed in the candidate");
  } else {
    r = sh(root, "node", ["scripts/verify-upgrade.mjs", "--base", base, "--candidate", wt], { stdio: ["ignore", "pipe", "inherit"] }); if (r.status !== 0) stop("validator rejected the candidate");
    const res = JSON.parse(r.stdout.trim().split("\n").pop()); console.log("  validator:", res.checks.map((c) => `${c.command}:${c.passed ? "ok" : "FAIL"}`).join(" "));
  }
  stage(7, "publish: fast-forward main, build, push, queue apply");
  if (git(root, "status", "--porcelain")) stop("main changed during verification");
  git(root, "merge", "--ff-only", `ui/${name}`);
  r = sh(root, "npm", ["run", "build", "--silent"], { stdio: "inherit" }); if (r.status !== 0) stop("build failed after merge (main is at the candidate; fix forward in a new begin)");
  r = sh(root, "git", ["push", "-q"], { stdio: "inherit" }); if (r.status !== 0) stop("push failed; merged locally, retry `git push`");
  spawn("bash", ["-c", `for i in $(seq 450); do curl -s -XPOST localhost:3000/local/update-apply -H "content-type: application/json" -d '{"force":false}' | grep -q '"ok":true' && break; sleep 2; done`], { detached: true, stdio: "ignore" }).unref();
  git(root, "worktree", "remove", "--force", wt);
  if (fast) { const p = readPending(); p.push({ sha: cand, base, name, at: new Date().toISOString() }); writePending(p); console.log("  fast lane: full validator still owed → node scripts/ui-flow.mjs full-check"); }
  console.log(`\nshipped ${cand.slice(0, 7)}. It applies once no turn is running. Stage 8 next: node scripts/ui-flow.mjs confirm`);
} else if (cmd === "confirm") {
  stage(8, "verify the live build is the shipped one");
  const st = await liveStatus(); if (!st) stop("app not reachable");
  const same = st.bootBuildId === st.pendingBuildId || st.state === "up-to-date" || !st.pendingBuildId;
  console.log(`  state: ${st.state}  running build: ${st.bootBuildId?.slice(0, 8)}  staged build: ${st.pendingBuildId?.slice(0, 8) ?? "none"}`);
  console.log(same ? "  live: the running build is the latest staged one" : "  NOT YET live: a newer build is staged and waiting for the turn to end");
  process.exit(same ? 0 : 3);
} else if (cmd === "full-check") {
  // Runs the trusted validator on each fast-lane ship. Pass → cleared. Fail → that ship is reverted on main, built, pushed and applied.
  const p = readPending(); if (!p.length) { console.log("nothing owed: every fast-lane ship has passed the full validator"); process.exit(0); }
  let failed = 0;
  for (const e of p.slice()) {
    stage(6, `full validator for fast-lane ship ${e.sha.slice(0, 7)} (${e.name})`);
    const wt = path.join(wtBase, "full-check-" + e.sha.slice(0, 7)); if (fs.existsSync(wt)) git(root, "worktree", "remove", "--force", wt);
    git(root, "worktree", "add", "-q", "--detach", wt, e.sha); if (!fs.existsSync(path.join(wt, "node_modules"))) fs.symlinkSync(path.join(root, "node_modules"), path.join(wt, "node_modules"));
    const r = sh(root, "node", ["scripts/verify-upgrade.mjs", "--base", e.base, "--candidate", wt], { stdio: ["ignore", "pipe", "pipe"] });
    git(root, "worktree", "remove", "--force", wt);
    if (r.status === 0) { writePending(readPending().filter((x) => x.sha !== e.sha)); console.log("  passed"); continue; }
    failed++; console.error("  FAILED: " + (r.stderr || "").trim().split("\n").slice(-8).join("\n  "));
    if (git(root, "status", "--porcelain")) { console.error("  main has uncommitted work; revert it by hand: git revert " + e.sha); continue; }
    stage(9, `revert ${e.sha.slice(0, 7)} on main`);
    const rv = sh(root, "git", ["revert", "--no-edit", e.sha]); if (rv.status !== 0) { sh(root, "git", ["revert", "--abort"]); console.error("  revert conflicted; left as is"); continue; }
    if (sh(root, "npm", ["run", "build", "--silent"], { stdio: "inherit" }).status === 0 && sh(root, "git", ["push", "-q"], { stdio: "inherit" }).status === 0)
      spawn("bash", ["-c", `for i in $(seq 450); do curl -s -XPOST localhost:3000/local/update-apply -H "content-type: application/json" -d '{"force":false}' | grep -q '"ok":true' && break; sleep 2; done`], { detached: true, stdio: "ignore" }).unref();
    writePending(readPending().filter((x) => x.sha !== e.sha)); console.error("  reverted and pushed");
  }
  process.exit(failed ? 1 : 0);
} else stop("usage: ui-flow.mjs begin|ship|confirm|full-check");
