import test from "node:test";
import assert from "node:assert/strict";
import { dueCheckins } from "../local-host/checkins.mjs";
const cfg = { times: ["12:00", "15:00", "17:00", "20:00", "23:00"], otDays: ["2026-12-21"], done: ["2026-12-21"] };
const at = (d, h) => new Date(2026, 11, d, h, 1);
test("day off (Tue) gets no shift talk", () => {
  for (const h of [12, 15, 17, 20, 23]) {
    const [c] = dueCheckins(cfg, at(29, h));
    assert.ok(c, `slot ${h}`);
    assert.doesNotMatch(c.payload.body, /shift|break|Lunch|hours left|Off work/i, `${h}: ${c.payload.body}`);
  }
});
test("OT on a day off still gets shift talk", () => {
  assert.match(dueCheckins(cfg, at(21, 12))[0].payload.body, /OT day/);
  assert.match(dueCheckins(cfg, at(21, 20))[0].payload.body, /Second break/);
});
test("work day (Wed) keeps shift talk", () => {
  assert.match(dueCheckins(cfg, at(30, 15))[0].payload.body, /First break/);
});
