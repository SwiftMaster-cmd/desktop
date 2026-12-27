import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { check, sharesWithOwner, summarize } from "../scripts/agent-tools/book-check.mjs";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const at = (h) => new Date(NOW - h * 3600e3).toISOString();

test("sharing follows the agreement: owner always, exempt family, accepted 2026-12-21+, others hidden", () => {
  const a = { exempt: ["book:dan"], people: { "book:gabe": { version: "2026-12-22" }, "book:old": { version: "2026-12-20" } } };
  assert.equal(sharesWithOwner("owner", null), true);
  assert.equal(sharesWithOwner("dan", a), true);
  assert.equal(sharesWithOwner("gabe", a), true);
  assert.equal(sharesWithOwner("old", a), false);
  assert.equal(sharesWithOwner("nobody", a), false);
});

test("summary counts window fills, sells, skips and rule changes; flags only today's day stop", () => {
  const trades = [
    { at: at(30), type: "order", action: "buy", fillCount: 9, price: 0.5, outcome: "yes" },
    { at: at(2), type: "order", by: "member-hunt", sleeve: "crypto", action: "buy", fillCount: 5, avgYesFillPrice: 0.9, outcome: "yes", ticker: "A" },
    { at: at(2), type: "order", action: "buy", fillCount: 2, price: 0.7, outcome: "no", ticker: "B" },
    { at: at(1), type: "order", action: "buy", fillCount: 0, blocked: ["second opinion said SKIP"] },
    { at: at(1), type: "order", by: "auto-stop-loss", action: "sell", fillCount: 5, avgYesFillPrice: 0.6, outcome: "yes", ticker: "A" },
    { at: at(1), type: "rules", by: "dan", key: "stopLossPct", from: 50, to: 35 },
  ];
  const s = summarize({ book: "dan", trades, plan: { on: true, lanes: [{ name: "x", on: false }] }, rules: { approved: true, stopLossPct: 35, secret: "no" },
    day: { day: "2026-12-20", tripped: true }, hunters: { on: { dan: true } }, hours: 24, now: NOW });
  assert.equal(s.window.buysTried, 3);
  assert.equal(s.window.buysFilled, 2);
  assert.equal(s.window.spentUSD, 5.1); // 5×0.90 + 2×(1−0.70)
  assert.deepEqual(s.window.sellsBy, { "auto-stop-loss": 1 });
  assert.equal(s.window.soldUSD, 3);
  assert.deepEqual(s.window.skipped, { "second opinion said no": 1 });
  assert.equal(s.window.ruleChanges[0].to, 35);
  assert.equal(s.recent[0].ticker, "A");
  assert.equal(s.recent[0].action, "sell");
  assert.ok(!("secret" in s.rules));
  assert.ok(s.flags.includes("plan is on but every lane is off (sitting out)"));
  assert.ok(!s.flags.some((f) => /day loss/.test(f)), "a stale day stop is not flagged");
  const today = summarize({ book: "dan", trades: [], day: { day: "2026-12-27", tripped: true, startUSD: 10 }, now: NOW });
  assert.ok(today.flags.some((f) => /day loss stop tripped today/.test(f)));
});

test("check reads a book directory, hides unshared members and never shells out with --no-account", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "book-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const members = join(dir, "members"), b = join(members, "dan", ".local");
  await mkdir(join(b, "share/kalshi-bot"), { recursive: true });
  await mkdir(join(b, "state/kalshi-bot"), { recursive: true });
  await writeFile(join(b, "share/kalshi-bot/hunt-plan.json"), JSON.stringify({ on: false, lanes: [] }));
  await writeFile(join(b, "state/kalshi-bot/trades.jsonl"), JSON.stringify({ at: at(1), type: "order", action: "buy", fillCount: 1, price: 0.5, outcome: "yes" }) + "\nnot json\n");
  const opts = { members, home: dir, agreements: { exempt: ["book:dan"], people: {} }, hunters: { on: {} }, account: false, now: NOW };
  const r = check("dan", opts);
  assert.equal(r.account, null);
  assert.equal(r.window.buysFilled, 1);
  assert.ok(r.flags.includes("hunt plan is off") && r.flags.includes("hunter is off in hunters.json"));
  assert.deepEqual(check("gabe", opts), { book: "gabe", shared: false, note: "member has not accepted the sharing agreement; nothing shown" });
  const acct = check("dan", { ...opts, account: true, runAccount: (env) => { assert.equal(env.HOME, join(members, "dan")); return JSON.stringify({ connected: true, account: { balanceUSD: "12.345", portfolioValueUSD: 3 }, positions: { rows: [{ ticker: "T", position_fp: "2", market_exposure_dollars: "1.5" }, { ticker: "Z", position: 0 }] } }); } });
  assert.deepEqual(acct.account.positions, [{ ticker: "T", count: 2, exposureUSD: 1.5 }]);
  assert.equal(acct.account.cashUSD, 12.35);
});

test("--help prints usage and JSON shape", () => {
  const out = execFileSync(process.execPath, [join(import.meta.dirname, "../scripts/agent-tools/book-check.mjs"), "--help"], { encoding: "utf8" });
  assert.match(out, /book-check/);
  assert.match(out, /read-only/);
});
