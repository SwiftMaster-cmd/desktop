import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingest, summarizeWatch, watchAccessError, watchAsRing, watchAsSleep } from "../local-host/health-watch.mjs";
import { createHealth } from "../local-host/health.mjs";

const SH = { data_origin: "com.sec.android.app.shealth" }, PHONE = { data_origin: "com.google.android.apps.fitness" };
const at = (h, m = 0) => new Date(2026, 11, 25, h, m).toISOString();
const payload = {
  timestamp: at(9), app_version: "1.2.3",
  steps: [{ count: 4000, start_time: at(8), end_time: at(9), metadata: { ...SH, id: "s1" } }, { count: 1000, start_time: at(9), end_time: at(10), metadata: { ...SH, id: "s2" } },
    { count: 3000, start_time: at(8), end_time: at(9), metadata: { ...PHONE, id: "p1" } }],
  heart_rate: [{ time: at(8), avg: 60, min: 55, max: 70 }, { time: at(9), bpm: 80 }, { time: at(9, 1), bpm: 400 }],
  resting_heart_rate: [{ time: at(7), bpm: 52, metadata: { id: "r1" } }],
  sleep: [{ session_end_time: at(7), duration_seconds: 7 * 3600, metadata: { ...SH, id: "z1" }, stages: [
    { stage: "light", start_time: at(0), end_time: at(3) }, { stage: "deep", start_time: at(3), end_time: at(4) }, { stage: "rem", start_time: at(4), end_time: at(6) }, { stage: "awake", start_time: at(6), end_time: at(7) }] }],
};

test("watch payloads fold into days: one step source (no double count), re-sends overwrite, junk HR dropped, sleep by wake day", () => {
  const s = {}; const now = Date.parse(at(10));
  ingest(s, payload, now); ingest(s, payload, now);
  const w = summarizeWatch(s, "2026-12-25", now);
  assert.equal(w.steps, 5000, "Samsung Health only, re-send didn't double");
  assert.deepEqual([w.hrAvg, w.hrMin, w.hrMax, w.hrLast], [70, 55, 80, 80]);
  assert.equal(w.restingHr, 52);
  assert.deepEqual(w.sleep.stages, { light: 180, deep: 60, rem: 120, awake: 60 });
  assert.equal(w.sleep.asleepMin, 360); assert.equal(w.sleep.inBedMin, 420);
  assert.equal(w.stale, false);
  ingest(s, { deleted: [{ type: "steps", id: "s2" }] }, now);
  assert.equal(summarizeWatch(s, "2026-12-25", now).steps, 4000, "deletions apply");
  assert.equal(summarizeWatch(s, "2026-12-25", now + 4 * 3600e3).stale, true);
  assert.equal(summarizeWatch({}, "2026-12-25").connected, false);
  assert.throws(() => ingest(s, []), /JSON object/);
  const t = {}; assert.equal(ingest(t, { ...payload, test: true }, now), 0);
  assert.equal(summarizeWatch(t, "2026-12-25", now).connected, false, "the Test button proves the link but stores no data");
  assert.ok(t.lastTestAt);
});

test("only the owner's Tailscale login (or the laptop) with the source header can post", () => {
  const req = (headers, ip = "127.0.0.1") => ({ headers, socket: { remoteAddress: ip } });
  const ok = { "x-desktop-source": "samsung-health" };
  assert.equal(watchAccessError(req(ok), "me@x"), null);
  assert.equal(watchAccessError(req({ "x-api-key": "samsung-health" }), "me@x"), null, "the QR setup's header works");
  assert.equal(watchAccessError(req({ ...ok, "x-forwarded-for": "100.1.1.1", "tailscale-user-login": "me@x" }), "me@x"), null);
  assert.match(watchAccessError(req({ ...ok, "x-forwarded-for": "100.1.1.1", "tailscale-user-login": "other@x" }), "me@x"), /owner/);
  assert.match(watchAccessError(req({ ...ok, "cf-ray": "1" }), "me@x"), /Tailscale/);
  assert.match(watchAccessError(req({}), "me@x"), /header/);
  assert.match(watchAccessError(req(ok, "10.0.0.5"), "me@x"), /Local/);
});

test("the sync endpoint stores data and the summary shows it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hw-"));
  const health = createHealth({ DATA_DIR: dir, TAILSCALE_OWNER: "me@x" }, { tokenFile: join(dir, "none"), usdaFile: join(dir, "none"), fetchImpl: async () => { throw new Error("offline"); } });
  const srv = http.createServer(async (req, res) => { if (!(await health(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const denied = await fetch(base + "/local/health/api/watch/sync", { method: "POST", body: "{}" });
    assert.equal(denied.status, 403);
    const r = await fetch(base + "/local/health/api/watch/sync", { method: "POST", headers: { "content-type": "application/json", "x-desktop-source": "samsung-health" }, body: JSON.stringify(payload) });
    assert.equal(r.status, 200); assert.ok((await r.json()).added > 0);
    const w = await (await fetch(base + "/local/health/api/watch?date=2026-12-25")).json();
    assert.equal(w.steps, 5000); assert.equal(w.connected, true);
  } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("daily-total mode: each sync's growing total replaces the last instead of adding up", () => {
  const s = {}, now = Date.parse(at(12));
  for (const [end, c] of [[at(10), 90], [at(11), 400], [at(12), 1200]]) ingest(s, { steps: [{ count: c, start_time: at(0), end_time: end }] }, now);
  assert.equal(summarizeWatch(s, "2026-12-25", now).steps, 1200);
  const old = { days: { "2026-12-25": { steps: { [`${at(0)}|${at(10)}`]: ["unknown", 90], [`${at(0)}|${at(11)}`]: ["unknown", 400] } } } };
  ingest(old, {}, now);
  assert.equal(summarizeWatch(old, "2026-12-25", now).steps, 400, "older stored keys collapse to the latest");
});


test("the watch is the main source: summary ring/sleep come from it in the Ultrahuman shape", async () => {
  const w = summarizeWatch((() => { const s = {}; ingest(s, payload, Date.parse(at(10))); return s; })(), "2026-12-25", Date.parse(at(10)));
  const r = watchAsRing(w), sl = watchAsSleep(w, w.hrSeries);
  assert.equal(r.source, "watch"); assert.equal(r.steps, 5000); assert.equal(typeof r.syncedAt, "number");
  assert.equal(sl.source, "watch"); assert.equal(sl.end, Math.round(Date.parse(at(7)) / 1000)); assert.equal(sl.segments[1][2], "deep_sleep");
  assert.equal(watchAsRing({ empty: true }), null);
  const dir = mkdtempSync(join(tmpdir(), "hw2-"));
  const health = createHealth({ DATA_DIR: dir }, { tokenFile: join(dir, "none"), usdaFile: join(dir, "none"), now: () => Date.parse(at(10)) });
  const srv = http.createServer(async (req, res) => { if (!(await health(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await fetch(base + "/local/health/api/watch/sync", { method: "POST", headers: { "x-desktop-source": "samsung-health" }, body: JSON.stringify(payload) });
    const s = await (await fetch(base + "/local/health/api/summary?date=2026-12-25")).json();
    assert.equal(s.ring.source, "watch"); assert.equal(s.sleep.source, "watch"); assert.equal(s.sleep.asleepMin, 360);
    const none = await (await fetch(base + "/local/health/api/summary?date=2026-12-20")).json();
    assert.equal(none.ring.source, "ring", "no watch data that day → ring fallback");
  } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("watch dead overnight: tonight's ring sleep beats last night's stale watch sleep (owner, Dec 28)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hw3-"));
  writeFileSync(join(dir, "tok"), "t");
  const ringSleep = { type: "sleep", object: { bedtime_start: 1798440000, bedtime_end: 1798466000, quick_metrics: [{ type: "total_sleep", value: 6 * 3600 }], sleep_stages: [] } };
  const fetchImpl = async (url) => ({ ok: true, json: async () => ({ data: { last_synced_at: 1798466000, metrics: { [new URL(url).searchParams.get("date")]: url.includes("2026-12-26") ? [ringSleep] : [] } } }) });
  const health = createHealth({ DATA_DIR: dir }, { fetchImpl, tokenFile: join(dir, "tok"), usdaFile: join(dir, "none"), now: () => Date.parse(at(10)) });
  const srv = http.createServer(async (req, res) => { if (!(await health(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await fetch(base + "/local/health/api/watch/sync", { method: "POST", headers: { "x-desktop-source": "samsung-health" }, body: JSON.stringify(payload) }); // watch sleep on Dec 25 only
    const s = await (await fetch(base + "/local/health/api/summary?date=2026-12-26")).json();
    assert.equal(s.sleep.source, "ring"); assert.equal(s.sleep.stale, false); assert.equal(s.sleep.asleepMin, 360);
    const own = await (await fetch(base + "/local/health/api/summary?date=2026-12-25")).json();
    assert.equal(own.sleep.source, "watch", "a watch night still wins on its own day");
  } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
});
