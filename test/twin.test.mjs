import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("privacy scan flags emails, home folders, keys and tailscale hosts", async () => {
  const { scanTwin } = await import("../scripts/twin-privacy-scan.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "twin-scan-"));
  fs.writeFileSync(path.join(dir, "app.mjs"), 'a="someone@gmail.com";b="/home/alex/x";c="AIza' + "x".repeat(35) + '";d="pc.tail1234ab.ts.net"');
  const rules = new Set((await scanTwin(dir)).map((h) => h.rule));
  for (const r of ["email address", "home folder path", "API key", "tailscale address"]) assert.ok(rules.has(r), r);
});

test("fixtures answer boot calls and stream a demo chat reply", async () => {
  const { routes } = await import("../twin/fixtures.mjs");
  const find = (p) => routes.find(([k]) => (typeof k === "string" ? k === p : k.test(p)));
  const auth = find("/api/auth")[1]({ method: "GET" });
  assert.equal(auth.authenticated, true);
  const { items } = find("/api/items")[1]({ method: "GET" });
  assert.ok(items.length && items.every((i) => typeof i.content === "string" && ["Personal", "Minecraft", "Work", "People"].includes(i.workspace)));
  const res = find("/local/claude")[1]({ method: "POST", body: { prompt: "How did I sleep?", sessionId: "t1" } });
  const text = await res.text();
  const events = text.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(events.at(-1).type, "result");
  assert.match(events.at(-1).result, /```view/);
  const hist = find("/local/claude/history")[1]({ url: new URL("http://x/local/claude/history?id=t1") });
  assert.equal(hist.messages[0].text, "How did I sleep?");
});

test("devlog draft has script parts, shots and no raw emails", async () => {
  const { draft, scrub } = await import("../scripts/devlog-draft.mjs");
  const c = (subject, lines, screens) => ({ sha: "abc1234", subject, full: subject, why: "", by: "Claude", files: 2, lines, tests: 1, screens, sensitive: /budget/i.test(subject) });
  const f = { from: "2026-12-01T00:00:00Z", to: "2026-12-08T00:00:00Z", totals: { commits: 3, lines: 600, days: 3, byClaude: 3, byCodex: 0, withTests: 3 }, overnight: { nights: 1, built: 1, stopped: [], queued: 0 }, corrections: 0,
    commits: [c("TV mode", 300, [["claude&tv=on", "TV mode"]]), c("Budget tiles", 200, [["home", "Home"]]), c("Fix test", 100, [])] };
  const long = draft("devlog", f), short = draft("short", f);
  assert.match(long, /## Part 1: TV mode/);
  assert.match(long, /## Part 2: Budget tiles ⚠️/);
  assert.match(short, /\?view=claude&tv=on/);
  assert.equal(scrub("mail me at a.b@gmail.com from /home/bob/x"), "mail me at [email] from ~/x");
});
