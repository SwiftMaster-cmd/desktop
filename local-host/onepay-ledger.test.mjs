import test from "node:test";
import assert from "node:assert/strict";
import { mergeLedger, monthView, mergeSpans } from "./onepay-ledger.mjs";

const tx = (id, amt, day, extra = {}) => ({ trn_id: id, amount: amt, is_debit: true, date: `2026-12-${day}T18:00:00Z`, user_transaction_date: `2026-12-${day}T17:00:00Z`, description: "Casey's", merchant_name: "Casey's", category: "Gas", type: "PostedTransaction", ...extra });

test("rows that fall out of OnePay's 50-row window stay in the ledger", () => {
  let l = mergeLedger({}, [tx("a", 10, "02"), tx("b", 5, "10")], Date.parse("2026-12-10T20:00Z"));
  l = mergeLedger(l, [tx("b", 5, "10"), tx("c", 7, "20")], Date.parse("2026-12-20T20:00Z")); // "a" no longer returned
  assert.equal(Object.keys(l.rows).length, 3);
  assert.equal(monthView(l, "2026-12", { now: Date.parse("2026-12-20T21:00Z") }).byBucket.gas, 22);
});
test("a posted row replaces its pending swipe; transfers and round-ups are not spending", () => {
  let l = mergeLedger({}, [tx("p", 1.2, "27", { type: "PendingTransaction", user_transaction_date: undefined })], Date.parse("2026-12-27T23:50Z"));
  l = mergeLedger(l, [tx("q", 1.2, "28"), tx("r", 160, "28", { description: "Instant transfer", merchant_name: "", category: "Uncategorized" }), tx("s", 1, "28", { description: "Round-Up", merchant_name: "", category: "Auto-Save" })], Date.parse("2026-12-28T23:00Z"));
  const v = monthView(l, "2026-12", { now: Date.parse("2026-12-28T23:30Z") });
  assert.equal(v.total, 1.2); assert.equal(v.count, 1);
});
test("a month is complete only when coverage reaches back to its first day", () => {
  const l = mergeLedger({}, [tx("x", 3, "15")], Date.parse("2026-12-28T23:00Z"));
  assert.equal(monthView(l, "2026-12", { now: Date.parse("2026-12-28T23:10Z") }).complete, false);
  const full = mergeLedger({}, [tx("y", 3, "01", { date: "2026-12-01T06:30:00Z" })], Date.parse("2026-12-28T23:00Z"), Date.parse("2026-11-01T00:00Z"));
  assert.equal(monthView(mergeLedger({}, [tx("z", 3, "01", { date: "2026-12-01T09:00:00Z" })], Date.parse("2026-12-28T23:00Z")), "2026-12", { now: Date.parse("2026-12-28T23:10Z") }).complete, false);
  assert.equal(monthView(full, "2026-12", { now: Date.parse("2026-12-28T23:10Z") }).complete, true);
});
test("spans merge when they overlap", () => { assert.deepEqual(mergeSpans([[5, 9], [1, 6], [20, 30]]), [[1, 9], [20, 30]]); });
