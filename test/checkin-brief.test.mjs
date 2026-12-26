import test from "node:test";
import assert from "node:assert/strict";
import { briefText, briefPrompt, spendKind } from "../local-host/checkin-brief.mjs";

const at = new Date(2026, 11, 26, 15, 0).getTime(); // Sat 3pm local
const tx = (amount, daysAgo, merchant, category = "", type = "PostedTransaction") => ({ trn_id: merchant + daysAgo, amount, is_debit: true, date: new Date(at - daysAgo * 864e5).toISOString(), merchant_name: merchant, category, type });

test("brief carries health, money vs caps and email, and names stale data", () => {
  const health = { date: "2026-12-26", ring: { source: "watch", steps: 3481, hrLast: 110, hrAvg: 66, activeKcal: 67, spo2: 97, syncedAt: (at - 20 * 60e3) / 1000, stale: false },
    sleep: { day: "2026-12-26", start: (at - 15 * 3600e3) / 1000, end: (at - 6.5 * 3600e3) / 1000, asleepMin: 521 } };
  const money = { syncedAt: at - 8 * 3600e3, txs: [tx(3.08, 0.1, "Casey's", "Gas"), tx(50, 4, "DraftKings", "Entertainment"), tx(12.5, 1.5, "McDonald's", "Restaurants"), tx(100, 0.2, "Transfer to savings", "Transfer"), { ...tx(9, 0.3, "Refund", ""), is_debit: false }] };
  const email = { ok: true, scanned: 19, counts: { bill: 1, bank: 1, security: 3, receipt: 0 }, items: [
    { actionable: true, seen: false, category: "bill", categoryLabel: "Bill", subject: "Your statement for account 12345678 is ready" },
    { actionable: true, seen: false, category: "bank", categoryLabel: "Bank", subject: "Your OnePay verification code is 143001" }] };
  const b = briefText({ health, money, email, at });
  assert.match(b, /Galaxy Watch, synced 20 min ago/);
  assert.match(b, /3,481 steps/);
  assert.match(b, /Sleep last night: 8h 41m/);
  assert.match(b, /Today \$3\.08 of ~\$18; week \(Mon–Sun\) \$65\.58 of \$125/); // bet on Tue counts; transfer and refund don't
  assert.match(b, /gas \$3\.08\/\$200, food \$12\.50\/\$400/);
  assert.match(b, /Betting this month: 1 charge, \$50 \(cap \$0\)/);
  assert.match(b, /Bill: "Your statement for account •••• is ready"/);
  assert.doesNotMatch(b, /143001|verification/);
  assert.doesNotMatch(b, /STALE/);
});

test("stale or missing sources say so", () => {
  const b = briefText({ health: null, money: { syncedAt: at - 30 * 3600e3, txs: [] }, email: null, at });
  assert.match(b, /Health: no data today/);
  assert.match(b, /synced 30h ago, STALE/);
  assert.match(b, /Email: inbox check unavailable/);
  assert.match(briefText({ health: { date: "2026-12-26", ring: { steps: 10, syncedAt: at / 1000 }, sleep: { day: "2026-12-25", asleepMin: 400, start: 1, end: 2 } }, at }), /from 2026-12-25, not last night/);
});

test("prompt keeps the check-in, asks for no tools and carries the data", () => {
  const p = briefPrompt("15:00", "Check-in", "First break.", "Data as of 3:00 PM:\nHealth: x");
  assert.match(p, /\(15:00\).*no tool calls.*First break\./s); assert.ok(p.endsWith("Health: x"));
  assert.equal(spendKind({ merchant_name: "Walmart" }), "food"); assert.equal(spendKind({ merchant_name: "Country Guyz" }), "vaping");
});
