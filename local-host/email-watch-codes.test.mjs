import test from "node:test";
import assert from "node:assert/strict";
import { newAlerts, isSignInCode, LOOP_N } from "./email-watch.mjs";

const code = (uid, from = "OnePay noreply@one.app") => ({ uid, category: "bank", from, subject: `Your OnePay verification code is 1234${uid}` });
const venmo = { uid: "v1", category: "bank", from: "Venmo venmo@venmo.com", subject: "Someone paid $25.00 to your Venmo account" };
const T = Date.parse("2026-12-30T19:30:00Z");

test("OnePay sign-in codes are recognized from both sender domains", () => {
  assert.ok(isSignInCode(code(1)));
  assert.ok(isSignInCode(code(2, "OnePay noreply@onepay.com")));
  assert.ok(!isSignInCode(venmo));
});

test("a single sign-in code stays silent; other bank mail still alerts", () => {
  const { alerts } = newAlerts([code(1), venmo], { baselined: true, seen: {} }, { nowMs: T });
  assert.deepEqual(alerts.map((a) => a.uid), ["v1"]);
});

test("a sign-in loop (several codes in an hour) is raised once, then quiet for 6 hours", () => {
  let st = { baselined: true, seen: {} }, raised = 0;
  for (let i = 0; i < LOOP_N + 2; i++) { const r = newAlerts([code(i)], st, { nowMs: T + i * 6e5 }); st = r.state; raised += r.alerts.filter((a) => /Sign-in loop/.test(a.subject)).length; }
  assert.equal(raised, 1);
});
