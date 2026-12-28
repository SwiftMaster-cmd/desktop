import test from "node:test";
import assert from "node:assert/strict";
import { pickCode } from "../scripts/onepay/auto-relogin.mjs";

test("OnePay auto re-sign-in uses only a fresh code from OnePay", () => {
  const since = "2026-12-28T23:22:30Z";
  const msgs = [
    { from: "OnePay <noreply@one.app>", subject: "Your OnePay verification code is 111111", date: "2026-12-28T23:08:27+00:00" },
    { from: "Someone <x@evil.test>", subject: "Your OnePay verification code is 999999", date: "2026-12-28T23:23:00+00:00" },
    { from: "OnePay <noreply@one.app>", subject: "Your OnePay verification code is 222222", date: "2026-12-28T23:23:10+00:00" },
  ];
  assert.equal(pickCode(msgs, since), "222222");
  assert.equal(pickCode(msgs.slice(0, 2), since), null, "old codes and other senders are ignored");
});
