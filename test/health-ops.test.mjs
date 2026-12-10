import test from "node:test";
import assert from "node:assert/strict";
import { mergeRow, checkRow, opsDigest, opsText, collectLocal, collectApi, writePart } from "../public/health-ops.mjs";
import { overnightJob, checkinsJob } from "../scripts/health-ops.mjs";
import { digest, digestText } from "../public/ux-digest.mjs";

const H = 36e5, NOW = Date.UTC(2026, 11, 10, 18);
const row = (at, extra = {}) => ({ at, src: { onepay: { t: at - 40 * H, s: "reauthorization-required" }, health: { t: at - 2 * H }, icloud: { t: at - H, s: "connected" }, hub: { t: at - 60e3, s: "running" } },
  job: { overnight: { t: at - 10 * H, ok: true, r: "1 shipped" }, codex: { t: at - 0.5 * H, ok: true, r: "no change" }, checkins: { t: at - 80 * H, ok: false, r: "0 of 3 due today" } },
  ins: { outdated: 65 }, q: { claude: { h5: 33, wk: 42 }, codex: { h5: 0, wk: 100, lim: true } }, ...extra });

test("mergeRow keeps other writers' entries and the latest time", () => {
  const m = mergeRow({ at: 5, src: { onepay: { t: 1 } }, job: { reload: { t: 2, ok: true } } }, { at: 9, src: { health: { t: 3 } } });
  assert.deepEqual(m.src, { onepay: { t: 1 }, health: { t: 3 } });
  assert.deepEqual(m.job, { reload: { t: 2, ok: true } });
  assert.equal(m.at, 9);
});

test("checkRow flags stale sources, bad statuses, failed or late jobs, outdated insights and spent quota", () => {
  const c = Object.fromEntries(checkRow(row(NOW)).map((x) => [x.id, x]));
  assert.equal(c["src:onepay"].tone, "bad"); assert.match(c["src:onepay"].text, /40h since sync · reauthorization required/);
  assert.equal(c["src:health"].tone, "ok"); assert.equal(c["src:hub"].tone, "ok"); assert.equal(c["src:icloud"].tone, "ok");
  assert.equal(c["job:overnight"].tone, "ok"); assert.equal(c["job:codex"].tone, "ok");
  assert.equal(c["job:checkins"].tone, "bad");
  assert.equal(c.ins.tone, "warn"); assert.equal(c.ins.text, "65 outdated");
  assert.equal(c["q:claude"].tone, "ok"); assert.equal(c["q:codex"].tone, "bad");
  assert.equal(checkRow({ at: NOW, job: { codex: { t: NOW - 5 * H, ok: true } } })[0].tone, "warn");
});

test("opsDigest counts how many recorded days in a row each item has been flagged, and flags a quiet log", () => {
  const store = { "2026-12-08": row(NOW - 48 * H, { ins: { outdated: 0 } }), "2026-12-09": row(NOW - 24 * H), "2026-12-10": row(NOW), junk: 1 };
  const o = opsDigest(store, NOW);
  assert.equal(o.recorded, 3); assert.equal(o.date, "2026-12-10");
  const by = Object.fromEntries(o.issues.map((x) => [x.id, x]));
  assert.equal(by["src:onepay"].days, 3); assert.equal(by.ins.days, 2); assert.equal(by["q:codex"].days, 3);
  assert.equal(o.issues[0].tone, "bad"); assert.ok(o.ok.some((x) => x.id === "src:health"));
  assert.ok(!by.log);
  const quiet = opsDigest(store, NOW + 40 * H);
  assert.equal(quiet.issues[0].id, "log"); assert.equal(quiet.issues[0].tone, "bad");
  assert.equal(opsDigest({}, NOW), null);
  assert.match(opsText(o), /BAD OnePay: 40h since sync/);
  assert.match(opsText(null), /not recorded yet/);
});

test("the ux digest carries the ops summary into its text", () => {
  const d = digest([{ date: "2026-12-10", data: [] }], { ops: { "2026-12-10": row(NOW) }, now: NOW });
  assert.equal(d.ops.issues.length, 4);
  assert.match(digestText(d, "Daily UX digest"), /Stale or broken \(4;/);
  assert.equal(digest([{ date: "2026-12-10", data: [] }]).ops, null);
});

test("collectors read ring sync, quotas and signed-in sources; failed calls are left out", async () => {
  const fake = async (url) => ({ ok: true, json: async () => url.endsWith("/summary") ? { ring: { syncedAt: 1796862822 } }
    : { quota: { claude: { primary: { usedPercent: 33 }, secondary: { usedPercent: 42 } }, codex: { status: "rejected", primary: { usedPercent: 0 }, secondary: { usedPercent: 100 } } } } });
  const l = await collectLocal(fake);
  assert.equal(l.src.health.t, 1796862822000);
  assert.deepEqual(l.q, { claude: { h5: 33, wk: 42 }, codex: { h5: 0, wk: 100, lim: true } });
  const api = async (p) => {
    if (p.startsWith("/api/data-hub")) return { hub: { lastSeenAt: "2026-12-10T07:00:00Z", state: "running", online: true }, sources: [{ id: "onepay", status: "reauthorization-required", lastSuccessAt: "2026-12-08T22:27:05Z" }] };
    if (p === "/api/icloud") throw new Error("offline");
    if (p.includes("get_development_review")) return { lastRun: { recordedAt: "2026-12-10T06:00:00Z", outcome: "no-change" } };
    return { mode: { outdatedCount: 65 } };
  };
  const a = await collectApi(api);
  assert.equal(a.src.onepay.s, "reauthorization-required"); assert.equal(a.src.hub.s, "running"); assert.ok(!a.src.icloud);
  assert.deepEqual(a.job.codex, { t: Date.parse("2026-12-10T06:00:00Z"), ok: true, r: "no change" });
  assert.deepEqual(a.ins, { outdated: 65 });
});

test("writePart merges into today's stored row", async () => {
  let posted;
  const fake = async (url, opt) => opt?.method === "POST" ? (posted = JSON.parse(opt.body), { ok: true }) : { ok: true, json: async () => ({ data: { "2026-12-10": { at: 1, job: { reload: { t: 1, ok: true } } } } }) };
  await writePart({ at: 2, job: { overnight: { t: 2, ok: true } } }, { fetchImpl: fake, day: "2026-12-10" });
  assert.equal(posted.ns, "health-ops"); assert.equal(posted.key, "2026-12-10"); assert.equal(posted.op, "set");
  assert.deepEqual(Object.keys(posted.value.job).sort(), ["overnight", "reload"]);
});

test("overnight and check-in jobs from the laptop files", () => {
  const nights = [{ start: "2026-12-07T10:16:34Z", end: "2026-12-07T10:55:14Z", items: [{ status: "blocked" }, { status: "shipped" }], stopReason: "queue empty" }];
  assert.deepEqual(overnightJob(nights), { t: Date.parse("2026-12-07T10:55:14Z"), ok: true, r: "1 shipped, 1 blocked · queue empty" });
  assert.equal(overnightJob([...nights, { start: new Date(NOW - H).toISOString(), end: null, items: [] }], NOW).r, "running");
  assert.equal(overnightJob([{ start: "2026-12-01T07:00:00Z", end: null, items: [] }], NOW).ok, false);
  assert.equal(overnightJob([{ start: "a", end: "2026-12-07T10:00:00Z", items: [{ status: "failed" }] }]).ok, false);
  assert.equal(overnightJob(null).r, "no nights yet");
  const now = new Date(2026, 11, 10, 18, 0);
  const cfg = { times: ["12:00", "15:00", "17:00", "20:00"] };
  const stale = checkinsJob({ sent: { "checkin:2026-12-06:23:00": "2026-12-07T05:00:10Z", "checkin:2026-12-06:23:00:fallback": "2026-12-07T05:00:11Z", "x:end": "2026-12-10T07:00:00Z" } }, cfg, now);
  assert.deepEqual(stale, { t: Date.parse("2026-12-07T05:00:10Z"), ok: false, r: "0 of 3 due today" });
  const fine = checkinsJob({ sent: { "checkin:2026-12-10:12:00": "2026-12-10T18:00:10Z" } }, cfg, now);
  assert.equal(fine.ok, true); assert.equal(fine.r, "1 of 3 due today");
  assert.deepEqual(checkinsJob({}, {}), { t: null, ok: null, off: true, r: "none scheduled" });
  assert.equal(checkinsJob({}, { times: [], retiredTimes: ["12:00"] }).r, "turned off");
  assert.equal(checkRow({ at: NOW, job: { checkins: checkinsJob({}, { times: [] }) } })[0].tone, "ok");
});
