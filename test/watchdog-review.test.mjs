import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewTick, nightlyBrief } from "../scripts/watchdog-review.mjs";

const fakeSources = (days) => ({
  usage: { label: "usage", days: () => days, day: (d) => ({ taps: d.length }) },
  server: { label: "server", days: () => days.slice(0, 2), day: (d) => ({ routes: [d] }) },
});
const NOW = Date.parse("2026-12-20T18:00:00Z");

test("reviews oldest unchecked slices, marks them checked, and moves on; nothing is marked when the model is down", async () => {
  const state = mkdtempSync(join(tmpdir(), "wr-")), days = ["2026-12-10", "2026-12-11", "2026-12-12"], asked = [];
  const askImpl = async (_m, content) => { asked.push(content); return { summary: "ok", flags: content.includes("2026-12-11") ? [{ title: "Errors rising", why: "x", severity: "med", owner: "codex", kind: "fix" }] : [] }; };
  const r1 = await reviewTick({ data: state, state, model: {}, now: NOW, askImpl, srcs: fakeSources(days) });
  assert.equal(r1.reviewed.length, 5);
  assert.equal(r1.backlog, 0);
  const r2 = await reviewTick({ data: state, state, model: {}, now: NOW, askImpl, srcs: fakeSources(days) });
  assert.equal(r2.reviewed.length, 0, "already checked");
  const notes = readFileSync(join(state, "notes.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(notes.filter((n) => n.flags.length).length, 2);
  const down = mkdtempSync(join(tmpdir(), "wr-"));
  const r3 = await reviewTick({ data: down, state: down, model: {}, now: NOW, askImpl: async () => { throw new Error("off"); }, srcs: fakeSources(days) });
  assert.equal(r3.reviewed.length, 0); assert.equal(r3.checked, 0);
});

test("a weekly roll-up runs once 7 days of a source are checked", async () => {
  const state = mkdtempSync(join(tmpdir(), "wr-")), days = Array.from({ length: 7 }, (_, i) => `2026-12-0${i + 1}`), asked = [];
  const srcs = { usage: { label: "usage", days: () => days, day: () => ({ a: 1 }) } };
  const askImpl = async (_m, c) => { asked.push(c); return { summary: "s", flags: [] }; };
  await reviewTick({ data: state, state, model: {}, now: NOW, askImpl, srcs });
  await reviewTick({ data: state, state, model: {}, now: NOW, askImpl, srcs });
  assert.ok(asked.some((c) => c.includes("Weekly roll-up")));
});

test("nightly brief lists dev flags for Claude/Codex, owner flags separately, queues one item, and hands flags over", async () => {
  const state = mkdtempSync(join(tmpdir(), "wr-")), days = ["2026-12-10", "2026-12-11"];
  const askImpl = async () => ({ summary: "s", flags: [{ title: "Slow chat replies", why: "p95 40s", severity: "high", owner: "claude", kind: "investigate" }, { title: "Sleep under 6h three nights", why: "x", severity: "med", owner: "owner", kind: "manage" }, { title: "tiny", why: "x", severity: "low", owner: "codex", kind: "fix" }] });
  await reviewTick({ data: state, state, model: {}, now: NOW, askImpl, srcs: { usage: { label: "u", days: () => days, day: () => ({}) } } });
  const queued = [];
  const b = nightlyBrief({ state, now: NOW, force: true, queue: (t) => (queued.push(t), true) });
  assert.equal(b.dev, 2); assert.equal(b.owner, 2); assert.equal(queued.length, 1);
  const md = readFileSync(join(state, "brief.md"), "utf8");
  assert.match(md, /Slow chat replies/); assert.match(md, /For the owner[\s\S]*Sleep under 6h/); assert.doesNotMatch(md, /tiny/);
  const again = nightlyBrief({ state, now: NOW + 864e5, force: true, queue: (t) => (queued.push(t), true) });
  assert.equal(again.dev, 0, "handed flags don't repeat"); assert.equal(queued.length, 1);
  assert.ok(existsSync(join(state, "brief-sent.json")));
});

test("maxSlices reviews exactly one slice per call; caught-up sources get a 'today so far' look at most every 2 hours", async () => {
  const state = mkdtempSync(join(tmpdir(), "wr-")), now = Date.now(), today = new Date(now).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const asked = [], askImpl = async (_m, c) => { asked.push(c); return { summary: "s", flags: [] }; };
  const srcs = { usage: { label: "u", days: () => ["2026-01-01", today], day: () => ({ a: 1 }) } };
  const r1 = await reviewTick({ data: state, state, model: {}, now, askImpl, srcs, maxSlices: 1 });
  assert.deepEqual(r1.reviewed, ["usage:2026-01-01"]);
  const r2 = await reviewTick({ data: state, state, model: {}, now, askImpl, srcs, maxSlices: 1 });
  assert.match(r2.reviewed[0], /so-far/); assert.match(asked.at(-1), /TODAY so far/);
  const r3 = await reviewTick({ data: state, state, model: {}, now: now + 60e3, askImpl, srcs, maxSlices: 1 });
  assert.equal(r3.reviewed.length, 0, "live slice not repeated within 2h");
});

test("secrets never leave the laptop: keys, codes, emails and tailnet IPs are redacted", async () => {
  const { redact } = await import("../scripts/watchdog-review.mjs");
  const out = redact("token Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy and 11111111-2222-3333-4444-555555555555, write me at someone@example.org from 100.101.102.103; plain words stay");
  assert.doesNotMatch(out, /Ab3dEf6|11111111-2222|someone@|100\.101/);
  assert.match(out, /plain words stay/);
});

test("undated sources (code, chats, builds) are reviewed after dated data and marked checked by unit", async () => {
  const state = mkdtempSync(join(tmpdir(), "wr-")), seen = [];
  const srcs = { usage: { label: "u", days: () => ["2026-01-01"], day: () => ({ a: 1 }) }, code: { label: "c", undated: true, units: () => ["a.mjs@1#1", "a.mjs@1#2"], unit: (u) => ({ u }) } };
  const askImpl = async (_m, c) => { seen.push(c); return { summary: "s", flags: [] }; };
  const r = await reviewTick({ data: state, state, model: {}, now: NOW, askImpl, srcs });
  assert.deepEqual(r.reviewed, ["usage:2026-01-01", "code:a.mjs@1#1", "code:a.mjs@1#2"]);
  assert.equal(r.backlog, 0);
});
