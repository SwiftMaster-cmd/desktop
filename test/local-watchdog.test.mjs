import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.HOME = mkdtempSync(join(tmpdir(), "wd-home-"));
const { diff, runOnce } = await import("../scripts/local-watchdog.mjs");

test("only new or worse findings are fresh; old ones are forgotten after a day", () => {
  const s = {}, t = 1e12;
  assert.equal(diff(s, [{ key: "a", severity: "warn", text: "x" }], t).length, 1);
  assert.equal(diff(s, [{ key: "a", severity: "warn", text: "x" }], t + 1).length, 0);
  assert.equal(diff(s, [{ key: "a", severity: "bad", text: "x" }], t + 2).length, 1, "worse counts as new");
  diff(s, [], t + 25 * 3600e3);
  assert.equal(s.seen.a, undefined);
});

test("queues what the AI says to fix, once per key, capped per day; accounts and info never queue", async () => {
  const queued = [];
  const findings = [
    { key: "unit:x.service", severity: "bad", text: "Background service failed: x.service" },
    { key: "ops:src:onepay", severity: "bad", text: "OnePay: reauthorization required" },
    { key: "local-ai-down", severity: "info", text: "down" },
    { key: "tap:home|Save|button", severity: "warn", text: "dead taps" },
  ];
  const decideImpl = async (fresh) => fresh.map((f) => ({ key: f.key, action: "queue", task: "fix " + f.key }));
  const r = await runOnce({ findings, decideImpl, queueImpl: async (t) => (queued.push(t), true), now: 2e12 });
  assert.deepEqual(r.queued.sort(), ["tap:home|Save|button", "unit:x.service"]);
  assert.ok(queued.every((q) => q.startsWith("From the watchdog")));
  const again = await runOnce({ findings, decideImpl, queueImpl: async (t) => (queued.push(t), true), now: 2e12 + 60e3 });
  assert.equal(again.fresh.length, 0);
  assert.equal(queued.length, 2);
});

test("without the Local AI, bad findings still queue by rule and warnings are watched", async () => {
  const queued = [];
  const r = await runOnce({ findings: [{ key: "disk", severity: "bad", text: "Disk 95% full" }, { key: "kit-render-fails", severity: "warn", text: "3 failed" }], decideImpl: async () => null, queueImpl: async (t) => (queued.push(t), true), now: 3e12 });
  assert.equal(r.llm, false);
  assert.deepEqual(r.queued, ["disk"]);
  assert.equal(r.decisions.find((d) => d.key === "kit-render-fails").action, "watch");
});
