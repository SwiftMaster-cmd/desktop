import test from "node:test"; import assert from "node:assert/strict";
import { planAll, dueShiftAlerts, missingFacts, parseBreak, nextWake, shiftSoon } from "./shift-alerts.mjs";
const tz = "America/Chicago";
const sun = { id: "s", title: "Walmart — Stocking 2 TA", startAt: "2026-12-06T19:00:00.000Z", endAt: "2026-12-07T04:00:00.000Z", timeZone: tz, location: "Site 342", details: "Meal break 5–6 PM; 8 paid hours." };
const mon = { id: "m", title: "Walmart — OT shift (day off)", startAt: "2026-12-07T17:00:00.000Z", endAt: "2026-12-08T02:00:00.000Z", timeZone: tz, location: "Site 342", details: "Picked-up OT on a Monday day off." };
const kinds = (list, id) => list.filter((a) => a.key.startsWith(`shift:${id}:`)).map((a) => a.kind).sort();

test("break parsed in the shift's zone", () => {
  const b = parseBreak(sun.details, Date.parse(sun.startAt), tz);
  assert.equal(new Date(b.start).toISOString(), "2026-12-06T23:00:00.000Z");
  assert.equal(new Date(b.end).toISOString(), "2026-12-07T00:00:00.000Z");
});
test("no facts: only calendar-certain alerts, nothing guessed", () => {
  const all = planAll([sun, mon], {});
  assert.deepEqual(kinds(all, "s"), ["break", "end", "soon"]);
  assert.deepEqual(kinds(all, "m"), ["end", "soon"]);                 // OT break not stated → not sent
  assert.equal(all.find((a) => a.key.startsWith("shift:m:end")).coach, true);
  assert.deepEqual(missingFacts([sun, mon], {}), ["commuteMin", "readyMin", "sleepHours", "windDownMin", "otBreak"]);
});
test("with confirmed facts: ready/leave/caffeine/break; wake time for the sleep nudge", () => {
  const facts = { commuteMin: 20, readyMin: 60, sleepHours: 8, windDownMin: 60, otBreak: "3-4 PM" };
  const all = planAll([sun, mon], facts), at = (k) => new Date(all.find((a) => a.key.startsWith(`shift:m:${k}:`)).at).toISOString();
  assert.equal(at("leave"), "2026-12-07T16:40:00.000Z");   // 10:40am
  assert.equal(at("ready"), "2026-12-07T15:40:00.000Z");   // 9:40am
  assert.equal(at("caffeine"), "2026-12-07T01:40:00.000Z"); // bed 1:40am − 6h
  assert.equal(new Date(nextWake([sun, mon], facts, Date.parse("2026-12-07T05:00:00Z"))).toISOString(), "2026-12-07T15:40:00.000Z");
  assert.equal(at("break"), "2026-12-07T21:00:00.000Z");   // 3pm
  assert.deepEqual(missingFacts([sun, mon], facts), []);
});
test("caffeine cutoff skipped when bedtime falls inside the previous shift", () => {
  const all = planAll([sun, mon], { commuteMin: 20, readyMin: 60, sleepHours: 13, windDownMin: 60 });
  assert.equal(kinds(all, "m").includes("caffeine"), false);
});
test("due window: fires within 15 min, never replays later", () => {
  const soon = Date.parse(mon.startAt) - 3600e3;
  assert.equal(dueShiftAlerts([mon], {}, soon + 60e3).length, 1);
  assert.equal(dueShiftAlerts([mon], {}, soon + 20 * 60e3).length, 0);
  assert.equal(dueShiftAlerts([{ ...mon, archived: true }], {}, soon + 60e3).length, 0);
  assert.equal(dueShiftAlerts([{ ...mon, title: "Dentist" }], {}, soon + 60e3).length, 0);
});
test("shiftSoon: a shift within 20h", () => {
  assert.equal(shiftSoon([mon], Date.parse("2026-12-07T05:00:00Z")), true);
  assert.equal(shiftSoon([mon], Date.parse("2026-12-06T05:00:00Z")), false);
  assert.equal(shiftSoon([mon], Date.parse("2026-12-07T18:00:00Z")), false);
});
