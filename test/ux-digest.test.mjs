import test from "node:test";
import assert from "node:assert/strict";
import { digest, digestText, dayList, COVERAGE_GAPS } from "../public/ux-digest.mjs";

const T = Date.UTC(2026, 11, 7, 15);
// Two sessions in the format ux-tracker.mjs writes (strings are indexes into i).
export const SAMPLE = [
  { s: "a", t: T, i: ["home", "home|Save|button", "claude", "home|Nothing|button", "x.mjs:1:2", "done", "v1", "render", "board", "know", "tile", "tabs", "error", "bottom"],
    e: [[0, "c", 1], [10, "c", 1], [20, "c", 1], [30, "r", 1, 3], [40, "d", 3], [50, "c", 3], [60, "n", 0, 2, 5000],
      [70, "e", "err", "TypeError", "abc", 4, 2], [80, "t", 1200, 9000, 5, 0, 0], [90, "t", 12000, 30000, 5, 1, 0], [95, "t", -1, 4000, 12, 0, 0],
      [100, "v", 6, 7, 1, 50, 0, 8, 9, 11], [110, "v", 6, 10, 0], [120, "a", 13], [130, "s", 2, 7000]] },
  { s: "b", t: T + 1e6, i: ["claude", "v2", "render", "board", "claude|Send|button"],
    e: [[0, "c", 4], [5, "v", 1, 2, 0, 20, 1, 3], [10, "s", 0, 2000]] },
];
const OLD = [{ s: "z", t: T - 864e5 * 3, i: ["x.mjs:1:2", "home"], e: [[0, "e", "err", "TypeError", "abc", 0, 1], [1, "e", "err", "RangeError", "old", 0, 1]] }];

test("digest counts taps, screens, never-used tools, errors, rage/dead, slow turns and kit opens", () => {
  const d = digest([{ date: "2026-12-07", data: [{ h15: SAMPLE }] }], {
    before: [{ date: "2026-12-04", data: [{ h10: OLD }] }],
    screens: [{ view: "home", name: "Home" }, { view: "claude", name: "Claude" }, { view: "finance", name: "Finances" }],
  });
  assert.equal(d.sessions, 2);
  assert.equal(d.taps, 5);
  assert.deepEqual(d.elements.most[0], { id: "home|Save|button", n: 3 });
  assert.deepEqual(d.screens.map((x) => [x.name, x.visits, x.ms]), [["claude", 2, 9000], ["home", 1, 5000]]);
  assert.deepEqual(d.neverUsed.map((x) => x.view), ["finance"]);
  assert.equal(d.errorCount, 2);
  assert.equal(d.newErrors, 0, "the TypeError was already seen before the window");
  assert.deepEqual(d.rage, [{ id: "home|Save|button", n: 1 }]);
  assert.deepEqual(d.dead, [{ id: "home|Nothing|button", n: 1 }]);
  assert.equal(d.turns.count, 3);
  assert.equal(d.turns.slowCount, 2, "12s to first output and no output with an error");
  assert.deepEqual(d.kit.pieces.find((x) => x.piece === "board"), { piece: "board", shown: 2, opened: 1 });
  assert.deepEqual(d.kit.pieces.find((x) => x.piece === "know"), { piece: "know", shown: 1, opened: 0 });
  assert.equal(d.kit.renderFails, 1);
  assert.equal(d.actions.bottom, 1);
  assert.equal(d.gaps, COVERAGE_GAPS);
  const text = digestText(d, "Daily");
  for (const want of ["Most used", "Never used (1)", "Finances", "Rage taps (1)", "Kit pieces", "Not tracked yet"]) assert.ok(text.includes(want), want);
});

test("an error not seen before the window is new; junk entries are skipped", () => {
  const d = digest([{ date: "2026-12-07", data: [{ h15: [...SAMPLE, null, { e: "x" }], junk: 5 }] }]);
  assert.equal(d.newErrors, 1);
  assert.equal(d.errors[0].isNew, true);
});

test("dayList walks back across months", () => {
  assert.deepEqual(dayList(new Date(2026, 11, 2), 3), ["2026-11-30", "2026-12-01", "2026-12-02"]);
});

test("devices: frozen share, slowest tap and load per device; worst device first", async () => {
  const { digest, digestText, deviceName } = await import("../public/ux-digest.mjs");
  const I = ["pixel-10", "phone", "webview", "linux", "laptop", "firefox"];
  const day = { date: "2026-12-26", data: [{ h12: [
    { s: "a", t: 1, i: I, e: [[0, "h", 0, 1, 2, 8, 80, 412, 915, 26], [10, "l", 300, 2400, 4100], [20, "p", 12, 9000, 1400, 3, 760, 60000]] },
    { s: "a", t: 70000, i: I, e: [[0, "p", 2, 1000, 300, 0, 0, 40000]] },
    { s: "b", t: 1, i: I, e: [[0, "h", 3, 4, 5, 16, -1, 2560, 1440, 10], [5, "p", 1, 600, 600, 0, 0, 120000]] },
  ] }] };
  const d = digest([day]);
  assert.deepEqual(d.devices.map((x) => [x.name, Math.round(100 * x.frozen), x.worstTap, x.loadP50, x.tone]), [["Pixel 10 · kiosk", 10, 760, 4100, "warn"], ["Laptop", 1, 0, null, ""]]);
  assert.equal(deviceName("iphone", "phone", "safari"), "iPhone");
  assert.match(digestText(d, "Day"), /10%.*Pixel 10 · kiosk/);
});
