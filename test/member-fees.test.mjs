import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { weekFee, settledPnl, createFees } from "../local-host/member-fees.mjs";

const s = (cash, pv = 0, exp = 0) => ({ cash, pv, exp });

test("owner's examples: withdrawals still pay, deposits never do, losses pay nothing", () => {
  // made 50, took 50 out, original 50 still there → $5
  assert.equal(weekFee({ start: s(50), end: s(50), pnl: 50 }).feeCents, 500);
  assert.equal(weekFee({ start: s(50), end: s(50), pnl: 50 }).transfers, -50);
  // 50 → 600 from bets → $55
  assert.equal(weekFee({ start: s(50), end: s(600), pnl: 550 }).feeCents, 5500);
  // deposited 500 and made nothing → $0
  assert.equal(weekFee({ start: s(100), end: s(600), pnl: 0 }).feeCents, 0);
  // 600 → 500 from losses → $0; but 600 → 500 after withdrawing 150 means it made 50 → $5
  assert.equal(weekFee({ start: s(600), end: s(500), pnl: -100 }).feeCents, 0);
  assert.equal(weekFee({ start: s(600), end: s(500), pnl: 50 }).feeCents, 500);
  // open bet up on paper counts at the week check
  assert.equal(weekFee({ start: s(100), end: s(80, 30, 20), pnl: 0 }).feeCents, 100);
});

test("settled market result counts pairs, revenue, costs and fees", () => {
  assert.ok(Math.abs(settledPnl({ yes_count_fp: "0", no_count_fp: "15", revenue_dollars: "15", yes_total_cost_dollars: "0", no_total_cost_dollars: "13.53", fee_cost: "0.0929" }) - 1.3771) < 1e-9);
  assert.ok(Math.abs(settledPnl({ yes_count_fp: "10", no_count_fp: "10", revenue_dollars: "0", yes_total_cost_dollars: "6.4", no_total_cost_dollars: "4.7", fee_cost: "0.1" }) + 1.2) < 1e-9);
});

test("closes the week on Saturday and bills the fee, carrying tiny fees", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fees-"));
  let t = Date.parse("2026-12-24T18:00:00Z"); // Thursday
  let acct = { cash: 100, pv: 0 }, settlements = [];
  const billed = [];
  const fees = createFees({
    file: join(dir, "fees.json"), now: () => t,
    agreements: { ready: Promise.resolve(), list: () => ({ "book:gabe": {}, "book:dan": {} }), exempt: (k) => k === "book:dan" },
    dues: { owe: async (b, c) => { billed.push([b, c]); return `gabe owes $${(c / 100).toFixed(2)} for the week.`; } },
    kalshiFor: () => ({ connection: { snapshot: async () => ({ connected: true, account: { balanceUSD: acct.cash, portfolioValueUSD: acct.pv }, positions: { rows: [] }, settlements: { rows: settlements, complete: true } }) } }),
  });
  await fees.tick();
  t += 3600e3; settlements = [{ ticker: "A", settled_time: new Date(t - 1000).toISOString(), yes_count_fp: "40", no_count_fp: "0", revenue_dollars: "40", yes_total_cost_dollars: "36", no_total_cost_dollars: "0", fee_cost: "0" }];
  acct = { cash: 54, pv: 0 }; // won $4, withdrew $50
  await fees.tick();
  assert.equal(fees.view().gabe.feeCents, 40);
  assert.equal(fees.view().dan, undefined);
  t = Date.parse("2026-12-26T07:00:00Z"); // Saturday 1 AM Central
  await fees.tick();
  assert.deepEqual(billed, []); // 40¢ is under the card minimum → carried
  assert.equal(fees.view().gabe.carryCents, 40);
  t += 3600e3; settlements = [...settlements, { ticker: "B", settled_time: new Date(t - 1000).toISOString(), yes_count_fp: "10", no_count_fp: "0", revenue_dollars: "10", yes_total_cost_dollars: "5", no_total_cost_dollars: "0", fee_cost: "0" }];
  acct = { cash: 59, pv: 0 };
  await fees.tick();
  t = Date.parse("2027-01-02T07:00:00Z");
  await fees.tick();
  assert.deepEqual(billed, [["gabe", 90]]);
  assert.match(await fees.command("fees"), /gabe: .*last week \$5\.00 → billed \$0\.90/);
});

test("profit already billed is never charged again when it's withdrawn later", () => {
  // week 1: 50 → 100 from bets → $5
  assert.equal(weekFee({ start: s(50), end: s(100), pnl: 50 }).feeCents, 500);
  // week 2: no bets, withdraws all 100 → $0 (that profit was billed in week 1)
  assert.equal(weekFee({ start: s(100), end: s(0), pnl: 0 }).feeCents, 0);
  // week 2 alt: withdraws 100 and the bets made 20 → only the new 20 counts → $2
  assert.equal(weekFee({ start: s(100), end: s(20), pnl: 20 }).feeCents, 200);
  // deposit 200 the same week the bets lost 10 → $0
  assert.equal(weekFee({ start: s(100), end: s(290), pnl: -10 }).feeCents, 0);
});

test("owner rule: what they put in is theirs; old unbilled profit taken out is billed; billed profit never twice", async () => {
  const { hwmFee } = await import("../local-host/member-fees.mjs");
  // Gabe: put in 50, grew to 110.77 before tracking, took out 75.50, now 53.90 → profit above 50 = 79.40 → $7.94
  assert.equal(hwmFee({ value: 53.9, contrib: 50 - 75.5, hwm: 0 }).feeCents, 794);
  // next week nothing new: still 79.40 total, already billed → $0
  assert.equal(hwmFee({ value: 53.9, contrib: -25.5, hwm: 79.4 }).feeCents, 0);
  // win, lose, win back: only new highs pay
  assert.equal(hwmFee({ value: 150, contrib: 50, hwm: 100 }).feeCents, 0);
  assert.equal(hwmFee({ value: 170, contrib: 50, hwm: 100 }).feeCents, 200);
  // deposits are never profit
  assert.equal(hwmFee({ value: 300, contrib: 250, hwm: 50 }).feeCents, 0);
});

test("owner can set what someone put in; the fee view uses it", async () => {
  const { createFees } = await import("../local-host/member-fees.mjs");
  const { mkdtemp } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "fees2-")); let acct = { cash: 110.77, pv: 0 };
  const fees = createFees({ file: join(dir, "f.json"), now: () => Date.parse("2026-12-22T07:00:00Z"),
    agreements: { ready: Promise.resolve(), list: () => ({ "book:gabe": {} }), exempt: () => false }, dues: { owe: async () => "" },
    kalshiFor: () => ({ connection: { snapshot: async () => ({ connected: true, account: { balanceUSD: acct.cash, portfolioValueUSD: acct.pv }, positions: { rows: [] }, settlements: { rows: [], complete: true } }) } }) });
  await fees.tick(); acct = { cash: 35.27, pv: 0 }; await fees.tick(); // took out 75.50, no bets
  assert.match(await fees.command("gabe put in 50"), /put in \$50\.00\. Profit above that is \$60\.77; fee owed so far \$6\.08/);
});

test("a contrib file left for the next start is applied once", async () => {
  const { createFees } = await import("../local-host/member-fees.mjs");
  const { mkdtemp, writeFile, access } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "fees3-")); const file = join(dir, "f.json");
  await writeFile(file, JSON.stringify({ books: { gabe: { week: "x", contrib: 110.77 } } }));
  await writeFile(file + ".contrib", JSON.stringify({ gabe: 50 }));
  const fees = createFees({ file, agreements: { list: () => ({}) }, dues: {}, kalshiFor: () => null });
  await fees.ready;
  await assert.rejects(access(file + ".contrib"));
});
