import test from "node:test";
import assert from "node:assert/strict";
import { parsePaymentEmail, matchBill, coverDue, paymentFromEmail, synth, forecast, forecastDays } from "/home/misha/.local/share/agent-tools/envelopes.mjs";

const PLAN = { bills: { insurance: { label: "Car insurance", monthly: 132.81, match: "progressive", due: "2027-01-07" }, carPayment: { label: "Car payment", monthly: 447, match: "bridgecrest", due: "2027-01-28" } } };
const PAID = `Thanks for your payment
We applied your payment on your auto policy.
Payment Amount
:
$132.81
Payment Date
:
12/29/2026
Payment Method
:
Apple Pay
`;
const mail = (over) => ({ uid: "70731", from: "Progressive <customerservice@e.progressive.com>", subject: "Progressive payment confirmation", text: PAID, ...over });

test("a payment confirmation parses amount, date, and method", () => {
  assert.deepEqual(parsePaymentEmail(mail()), { amount: 132.81, paidOn: "2026-12-29", method: "Apple Pay" });
  assert.equal(parsePaymentEmail(mail({ subject: "Your Progressive bill is now available" })), null);
  assert.equal(parsePaymentEmail(mail({ subject: "Progressive verification code", text: "code 123456" })), null);
});

test("Dec 29 Progressive mail covers the Jan 7 due, and Dec 15 covers December", () => {
  const row = paymentFromEmail(PLAN, mail());
  assert.equal(row.bill, "insurance");
  assert.equal(row.covers, "2027-01-07T18:00:00.000Z");
  assert.equal(row.applied, true);
  assert.equal(matchBill(PLAN, mail()), "insurance");
  assert.equal(coverDue(PLAN.bills.insurance, "2026-12-15"), "2026-12-07T18:00:00.000Z");
  const early = paymentFromEmail(PLAN, mail({ text: PAID.replace("$132.81", "$142.87").replace("12/29/2026", "12/15/2026") }));
  assert.equal(early.applied, true);
  assert.equal(early.covers, "2026-12-07T18:00:00.000Z");
  assert.equal(paymentFromEmail(PLAN, mail({ text: PAID.replace("$132.81", "$100.00") })).applied, false);
  assert.equal(paymentFromEmail(PLAN, mail({ from: "Friend", subject: "payment confirmation", text: PAID })), null);
});

test("a logged payment removes that one due from the forecast and leaves the next month", () => {
  const plan = {
    start: "2026-12-30T06:00:00Z", end: "2027-02-11T16:22:00Z",
    envelopes: { gas: 20, food: 80, vapes: 50, other: 25 },
    bills: PLAN.bills,
    payments: [{ bill: "insurance", applied: true, covers: "2027-01-07T18:00:00.000Z", amount: 132.81 }],
  };
  const now = Date.parse("2026-12-30T07:00:00Z");
  const open = synth({ ...plan, payments: [] }, { rows: {} }, now).filter((r) => r.merchant_name === "PROGRESSIVE").map((r) => r.date);
  const covered = synth(plan, { rows: {} }, now).filter((r) => r.merchant_name === "PROGRESSIVE").map((r) => r.date);
  assert.ok(open.includes("2027-01-07T18:00:00.000Z"));
  assert.equal(covered.includes("2027-01-07T18:00:00.000Z"), false);
  assert.ok(covered.includes("2027-02-07T18:00:00.000Z"));
});

test("each calendar day sums to the cash change, and a paid due is not that day's obligation", () => {
  const plan = {
    start: "2026-12-30T06:00:00Z", end: "2027-02-11T16:22:00Z", startUsable: 6,
    envelopes: { gas: 20, food: 80, vapes: 50, other: 25 },
    bills: PLAN.bills,
    expected: [{ what: "Instapay", amount: 117, due: "2027-01-01", at: "2027-01-01T10:00:00Z", stable: true }, { what: "Merrill", amount: 83, due: "2027-01-08", stable: false }],
    payments: [{ bill: "insurance", applied: true, covers: "2027-01-07T18:00:00.000Z", amount: 132.81 }],
  };
  const now = Date.parse("2026-12-30T07:00:00Z");
  const f = forecast(plan, { rows: {} }, now);
  const days = forecastDays(f, now);
  assert.ok(days.length > 10);
  for (const g of days) assert.equal(Math.round((g.open + g.sum) * 100) / 100, g.close);
  for (let i = 1; i < days.length; i++) assert.equal(days[i].open, days[i - 1].close);
  const jan1 = days.find((g) => g.day === "2027-01-01");
  assert.equal(jan1.moves.find((m) => m.what === "Instapay").amount, 117);
  assert.equal(jan1.moves.filter((m) => m.envelope === "food").length, 1);
  const jan7 = days.find((g) => g.day === "2027-01-07");
  assert.equal(jan7.moves.some((m) => m.envelope === "bill:insurance"), false);
  assert.equal(jan7.moves.some((m) => m.what === "Merrill"), false);
  const jan8 = days.find((g) => g.day === "2027-01-08");
  assert.equal(jan8.moves.find((m) => m.what === "Merrill").amount, 83);
  const feb7 = days.find((g) => g.day === "2027-02-07");
  assert.ok(feb7.moves.some((m) => m.envelope === "bill:insurance" && m.amount === -132.81));
  assert.equal(f.snaps[0].s.nextPay.items.insurance.need, 0);
  assert.equal(f.snaps[0].s.nextPay.items.insurance.due, null);
});
