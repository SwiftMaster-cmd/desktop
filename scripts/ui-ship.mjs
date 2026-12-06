#!/usr/bin/env node
// Closed-ended UI publish: verify (render + assertions) → unit tests → build → commit → push → queue the auto-apply.
// Any stage failing stops the run with nothing committed.   node scripts/ui-ship.mjs "commit message"
import { spawnSync, spawn } from "node:child_process";
const msg = process.argv.slice(2).join(" ").trim(); if (!msg) { console.error("usage: ui-ship.mjs \"commit message\""); process.exit(2); }
const run = (label, cmd, args) => { console.log(`\n== ${label}`); const r = spawnSync(cmd, args, { stdio: "inherit" }); if (r.status !== 0) { console.error(`\nSTOP at "${label}" - nothing was committed.`); process.exit(1); } };
run("1/6 render + assert (phone and wide)", "node", ["scripts/ui-verify.mjs"]);
run("2/6 unit tests", "node", ["--test"]);
run("3/6 build", "npm", ["run", "build", "--silent"]);
run("4/6 commit", "bash", ["-c", `git add -A public scripts && git commit -q -m "$1

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"`, "_", msg]);
run("5/6 push", "git", ["push", "-q"]);
console.log("\n== 6/6 queue auto-apply (waits until no turn is running)");
spawn("bash", ["-c", `for i in $(seq 120); do curl -s -XPOST localhost:3000/local/update-apply -H "content-type: application/json" -d '{"force":false}' | grep -q '"ok":true' && break; sleep 5; done`], { detached: true, stdio: "ignore" }).unref();
console.log("shipped. Screenshots of what was verified: /tmp/ui-verify");
