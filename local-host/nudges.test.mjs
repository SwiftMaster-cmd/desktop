import test from "node:test"; import assert from "node:assert/strict";
import { spendPatterns, spendNudges, sleepNudge, isSpend, mergeSwipeLog, whenOf } from "./nudges.mjs";
const tx = (iso, amount, m = "Casey's", extra = {}) => ({ date: iso, amount, is_debit: true, merchant_name: m, description: m, category: "Gas", type: "PendingTransaction", ...extra });
// 10:05pm–11:40pm CST on four different days → the 10 PM–12 AM slot
const night = ["2026-12-01T04:05:00Z", "2026-12-02T04:30:00Z", "2026-12-03T05:10:00Z", "2026-12-04T04:06:00Z"].map((d) => tx(d, 10));
test("a slot needs spend on 3+ different days; transfers don't count", () => {
  assert.deepEqual(spendPatterns(night.slice(0, 2)), []);
  const p = spendPatterns(night); assert.equal(p.length, 1); assert.equal(p[0].hour, 22); assert.equal(p[0].days, 4); assert.deepEqual(p[0].top, ["Casey's"]);
  assert.equal(isSpend(tx("2026-12-04T04:06:00Z", 50, "Transfer to Savings", { category: "Transfer" })), false);
  assert.equal(isSpend({ ...night[0], is_debit: false }), false);
});
test("spend nudge 30 min before the slot, only with fresh data", () => {
  const at = Date.parse("2026-12-05T03:31:00Z");               // Dec 4, 9:31pm CST
  const out = spendNudges({ txs: night, syncedAt: at - 3600e3, at });
  assert.equal(out.length, 1); assert.match(out[0].payload.body, /10 PM–12 AM on 4 different days lately, mostly Casey's/);
  assert.equal(spendNudges({ txs: night, syncedAt: at - 13 * 3600e3, at }).length, 0, "stale sync: silent");
  assert.equal(spendNudges({ txs: night, syncedAt: at, at: at + 20 * 60e3 }).length, 0, "outside window");
});
test("day and week limits", () => {
  const at = Date.parse("2026-12-04T05:00:00Z");               // Thu Dec 3, 11pm CST; week from Mon Nov 30
  const txs = [tx("2026-12-03T20:00:00Z", 20, "Walmart"), tx("2026-12-01T20:00:00Z", 85, "Walmart")];
  const keys = spendNudges({ txs, syncedAt: at, at }).map((x) => x.key);
  assert.ok(keys.includes("spend:day:2026-12-03")); assert.ok(keys.includes("spend:week:2026-11-30:near")); assert.ok(!keys.some((k) => k.endsWith(":over")));
});
test("sleep nudge: stated goal + own nights; silent without a goal or data", () => {
  // five nights, 1:00am → 7:30am CST, 6h asleep of 6.5h in bed
  const nights = [2, 3, 4, 5, 6].map((d) => { const s = Date.parse(`2026-12-0${d}T07:00:00Z`) / 1000; return { start: s, end: s + 6.5 * 3600, asleepMin: 360 }; });
  const facts = { sleepHours: 7.5, windDownMin: 60 };
  assert.deepEqual(sleepNudge({ nights, at: Date.now(), facts: {} }), []);
  assert.deepEqual(sleepNudge({ nights: nights.slice(0, 2), at: Date.now(), facts }), []);
  // usual wake 7:30am, need 7.5h + 30m awake in bed → bed 11:30pm, wind down 10:30pm (CST)
  const wind = sleepNudge({ nights, at: Date.parse("2026-12-07T04:31:00Z"), facts });
  assert.equal(wind.length, 1); assert.equal(wind[0].payload.title, "Wind down"); assert.match(wind[0].payload.body, /averaged 6h over 5 nights; you need 7h 30m\. Bed by 11:30 PM/);
  // a shift wake time overrides the usual one
  const shift = sleepNudge({ nights, at: Date.parse("2026-12-07T06:01:00Z"), facts, wakeAt: Date.parse("2026-12-07T14:00:00Z") });
  assert.equal(shift[0].payload.title, "Bedtime"); assert.match(shift[0].payload.body, /your shift/);
});
test("swipe log keeps pending (real-time) purchases only, deduped, 60 days", () => {
  const at = Date.parse("2026-12-05T00:00:00Z");
  const log = mergeSwipeLog([], [tx("2026-12-04T04:06:00Z", 10, "Casey's", { trn_id: "a", type: "PendingTransaction" }), tx("2026-12-03T14:00:00Z", 9, "Walmart", { trn_id: "b", type: "PostedTransaction" })], at);
  assert.deepEqual(log.map((t) => t.trn_id), ["a"]);
  assert.equal(mergeSwipeLog(log, [tx("2026-12-04T04:06:00Z", 10, "Casey's", { trn_id: "a", type: "PendingTransaction" })], at).length, 1);
  assert.equal(mergeSwipeLog(log, [], at + 61 * 864e5).length, 0);
});
test("posted rows use user_transaction_date; posted rows without it don't teach times", () => {
  const posted = { date: "2026-12-05T12:06:32Z", user_transaction_date: "2026-12-04T04:06:54Z", amount: 10.49, is_debit: true, category: "Gas", type: "PostedTransaction" };
  assert.equal(whenOf(posted), Date.parse("2026-12-04T04:06:54Z"));
  assert.ok(Number.isNaN(whenOf({ ...posted, user_transaction_date: undefined })));
  const four = ["01", "02", "03"].map((d) => ({ ...posted, date: `2026-12-${d}T12:00:00Z`, user_transaction_date: `2026-12-${d}T04:10:00Z` }));
  assert.equal(spendPatterns(four)[0].hour, 22);
  assert.deepEqual(spendPatterns(four.map((t) => ({ ...t, user_transaction_date: undefined }))), []);
});
test("own-budget line: vape matched by merchant, alert once at its weekly cap", () => {
  const at = Date.parse("2026-12-04T05:00:00Z"), facts = { lines: [{ name: "Vape", match: "country guyz", weekCap: 20 }] };
  const vape = tx("2026-12-01T22:33:00Z", 21.79, "Country Guyz Dba Biz", { category: "Shopping" });
  assert.ok(spendNudges({ txs: [vape], syncedAt: at, at, facts }).some((x) => x.key === "spend:line:Vape:2026-11-30"));
  assert.ok(!spendNudges({ txs: [{ ...vape, amount: 9 }], syncedAt: at, at, facts }).some((x) => x.key.startsWith("spend:line")));
});
