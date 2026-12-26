import test from "node:test";
import assert from "node:assert/strict";
import { createTracker, viewEvent, uxEvent } from "../public/ux-tracker.mjs";

// Chat-turn and kit-view usage events (Analytics 2/3): strings must be id-like, numbers are rounded, nothing else gets in.
function rig() {
  const sent = [], noop = { addEventListener() {}, removeEventListener() {} };
  const tr = createTracker({ doc: { visibilityState: "visible", documentElement: {}, ...noop }, win: noop, getScreen: () => "claude",
    now: () => Date.UTC(2026, 11, 7, 15), send: async (b) => (sent.push(b), 200), setTimer: () => 0, clearTimer() {} });
  return { tr, sent };
}

test("structured events: id-like strings are indexed, numbers rounded, text and unknown codes dropped", async () => {
  const { tr, sent } = rig();
  tr.event("t", 812.4, 5300.9, "done", 2, 0);
  tr.event("a", "choice", 1, 3);
  tr.event("a", "Pay $80 to Sam please");
  tr.event("x", "nope");
  tr.event("v", "ab12cd", "render", 1, 240, 0, "board", "know");
  await tr.flush();
  const raw = sent[0].value, b = { ...raw, e: raw.e.filter((e) => !["h", "p", "l"].includes(e[1])) }, name = (x) => b.i[x]; // device/speed rows: ux-tracker.test
  assert.equal(sent[0].op, "append");
  assert.equal(b.e.length, 4); // the unknown "x" code was dropped
  assert.deepEqual(b.e[0].slice(1), ["t", 812, 5301, b.i.indexOf("done"), 2, 0]);
  assert.deepEqual([b.e[1][1], name(b.e[1][2]), b.e[1][3], b.e[1][4]], ["a", "choice", 1, 3]);
  assert.deepEqual(b.e[2].slice(1), ["a", -1]); // a sentence never lands
  assert.deepEqual([name(b.e[3][2]), name(b.e[3][3]), ...b.e[3].slice(4, 7), ...b.e[3].slice(7).map(name)], ["ab12cd", "render", 1, 240, 0, "board", "know"]);
  assert.ok(!JSON.stringify(sent).includes("Sam"));
});

test("viewEvent lets only known view shapes through", () => {
  assert.equal(viewEvent("ab", ["tile", 2]), true);
  assert.equal(viewEvent("ab", ["tile", "Betting $80"]), false);
  assert.equal(viewEvent("ab", ["render", 1, 200, 0, "board"]), true);
  assert.equal(viewEvent("ab", ["render", "1", 200, 0]), false);
  assert.equal(viewEvent("ab", ["say", "hello"]), false);
  assert.equal(viewEvent("ab", "tile"), false);
  assert.equal(uxEvent("a", "stop"), undefined); // signed out (no tracker running): a no-op
});
