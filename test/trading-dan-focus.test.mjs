import test from "node:test";
import assert from "node:assert/strict";

test("Dan gets the best qualifying method; testers each run a different promising one", async () => {
  const { rankedFor, pickFor, bookOrder } = await import("../scripts/trading-check.mjs");
  assert.deepEqual(bookOrder([{ id: "gabe" }, { id: "owner" }, { id: "dan" }, { id: "gabriel" }]).map((b) => b.id), ["dan", "owner", "gabe", "gabriel"]);
  const plan = { mode: "rule", lanes: [{ name: "x", on: true }] }, now = 100 * 3600e3;
  const row = (name, ok, roi, n = 60) => ({ name, ok, plan: { mode: "rule", lanes: [{ name }] }, s: { roi, n }, score: roi * Math.sqrt(n) });
  const ranked = [row("A", true, 0.05), row("B", false, 0.04), row("C", false, 0.02, 30), row("D", false, -0.01), row("current", false, 0.03)];
  const taken = new Set();
  const dan = pickFor({ plan, ranked: rankedFor("dan", ranked, taken), last: null, now }); taken.add(dan.method);
  assert.equal(dan.method, "A");
  const gabe = pickFor({ plan, ranked: rankedFor("gabe", ranked, taken), last: null, now }); taken.add(gabe.method);
  assert.equal(gabe.method, "B");
  assert.equal(pickFor({ plan, ranked: rankedFor("gabriel", ranked, taken), last: null, now }).method, "C");
  assert.equal(pickFor({ plan, ranked: rankedFor("gabriel", ranked, new Set(["A", "B", "C"])), last: null, now }).method, "sit out");
});
