import test from "node:test";
import assert from "node:assert/strict";
import { parseDkEmail, updateStops, stopLines } from "../local-host/bet-stops.mjs";

const dep = (t, a) => ({ uid: "d" + t, subject: "Your deposit confirmation is inside.", text: `MICAH, your deposit is confirmed. Deposit Amount: $${a} Date: 12/29`, date: `2026-12-29T${t.slice(0, 5)}:00+00:00` });
const wd = (t, a) => ({ uid: "w" + t, subject: "Your withdrawal request has been received.", text: `We've received your withdrawal request in the amount of $${a} and`, date: `2026-12-29T${t.slice(0, 5)}:00+00:00` });

test("parses deposit and withdrawal amounts; skips processed copies", () => {
  assert.deepEqual(parseDkEmail(dep("16:27", "75.00")), { uid: "d16:27", kind: "deposit", amount: 75, at: "2026-12-29T16:27:00+00:00" });
  assert.equal(parseDkEmail(wd("16:45", "70.04")).amount, 70.04);
  assert.equal(parseDkEmail({ subject: "Your withdrawal has successfully been processed.", text: "$70.04" }), null);
  assert.equal(parseDkEmail({ subject: "Promo", text: "$5" }), null);
});

// Real Dec 29 replay (UTC times): peak +$1,308.89 at 1:52 PM CST, then the afternoon slide.
const day = [dep("16:27", "75"), wd("16:45", "70.04"), dep("16:54", "75"), dep("16:57", "150"), dep("17:18", "50"), wd("17:42", "350"), wd("17:43", "12.82"), dep("17:44", "150"), wd("18:00", "103.73"), wd("18:16", "41"), wd("18:17", "108.5"), dep("18:34", "350"), dep("18:48", "300"), wd("18:58", "350"), wd("18:59", "450"), wd("18:59b", "300"), wd("19:00", "50"), wd("19:04", "50"), wd("19:04b", "218.22"), dep("19:31", "50"), dep("19:32", "100"), dep("19:36", "100"), wd("19:46", "367.58"), wd("19:52", "137"), wd("19:52b", "100"), dep("20:05", "400"), dep("20:10", "200"), dep("20:23", "320")];

function replay(list) {
  let st = {}; const fired = []; let last = [];
  for (const e of list) { const r = updateStops(st, [parseDkEmail(e)], { date: "2026-12-29" }); st = r.state; last = r.events; fired.push(...r.events.filter((x) => !x.quiet).map((x) => x.type + (x.level ?? ""))); }
  return { st, fired, last };
}

test("tracks net and peak; deposits that dip under the stop lines fire levels", () => {
  const { st, fired } = replay(day);
  assert.ok(Math.abs(st.peak - 1308.89) < 0.01, `peak ${st.peak}`);
  assert.equal(st.net, 388.89);
  // 12:34 PM: up $186, then a $350 deposit drops under every line → Level 3 (deepest) fires.
  assert.equal(fired.find((f) => f.startsWith("level")), "level3");
  // After the 1:52 PM peak (+$1,308.89): the $400 deposit → Level 2, the $200 deposit → Level 3.
  const tail = replay(day.slice(0, 26)).fired.length;
  assert.deepEqual(fired.slice(tail).filter((f) => f.startsWith("level")), ["level3"]);
  assert.ok(replay(day.slice(0, 26)).fired.slice(-1)[0] === "level2", "400 deposit hits Level 2");
  assert.ok(fired.includes("streak"), "3 deposits in a row flagged");
});

test("same email twice is not double counted; a new day resets", () => {
  let { state } = updateStops({}, [parseDkEmail(dep("16:27", "75"))], { date: "2026-12-29" });
  ({ state } = updateStops(state, [parseDkEmail(dep("16:27", "75"))], { date: "2026-12-29" }));
  assert.equal(state.net, -75);
  ({ state } = updateStops(state, [parseDkEmail(dep("16:00", "20"))], { date: "2026-12-30" }));
  assert.equal(state.net, -20); assert.equal(state.date, "2026-12-30");
});

test("facts line is neutral and carries the numbers", () => {
  const { st, last } = replay(day);
  const s = stopLines(st, last);
  assert.match(s, /net today/i); assert.match(s, /peak/i); assert.match(s, /Level 1 \+\$\d+/);
  assert.doesNotMatch(s, /should|stop now|chasing/i);
});

test("notifier: a DraftKings deposit email lands in the coach prompt with stop facts", async (t) => {
  const { mkdtemp, rm, mkdir, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createNotifier } = await import("../local-host/notify.mjs");
  const dir = await mkdtemp(join(tmpdir(), "betstops-")); t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "notify"), { recursive: true });
  await writeFile(join(dir, "notify", "checkins.json"), JSON.stringify({ times: [], session: "2acf2298-05b4-4344-8d59-a8227cca404f" }));
  let clock = new Date(2026, 11, 29, 12, 0).getTime(), items = [], posts = [];
  const bodies = { 7: "We've received your withdrawal request in the amount of $300 and", 8: "Deposit Amount: $250.00 Date" };
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes("/local/email/triage")) return { ok: true, json: async () => ({ ok: true, items }) };
    if (u.includes("/local/email/message")) { const uid = new URL(u).searchParams.get("uid"); return { ok: true, json: async () => ({ ok: true, message: { text: bodies[uid] } }) }; }
    posts.push(JSON.parse(init?.body ?? "{}")); return { ok: true, status: 201, json: async () => ({}), body: null };
  };
  const n = createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, emailWatch: true, emailDoorbell: null, tickMs: 3600e3, startDelayMs: 3600e3 });
  await n.runEmailWatch();                                     // baseline
  const dk = (uid, subject) => ({ uid, category: "bank", from: "DraftKings <draftkings@account.draftkings.com>", subject, date: "2026-12-29T18:00:00+00:00" });
  clock += 16 * 60e3; items = [dk(7, "Your withdrawal request has been received.")]; await n.runEmailWatch();
  clock += 16 * 60e3; items = [dk(7, "Your withdrawal request has been received."), dk(8, "Your deposit confirmation is inside.")]; await n.runEmailWatch();
  const last = posts.filter((p) => /Automatic email scan/.test(p.prompt ?? "")).pop()?.prompt ?? "";
  assert.match(last, /Stop tracker/); assert.match(last, /net today \+\$50/); assert.match(last, /peak \+\$300/); assert.match(last, /Just crossed Level 3/);
});
