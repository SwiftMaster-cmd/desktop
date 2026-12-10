import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { notifyDigest, notifyText, armAct, takeParam, oldKeys, ACT_MS } from "../public/ux-notify.mjs";
import { digest, digestText, COVERAGE_GAPS } from "../public/ux-digest.mjs";

const NOW = new Date(2026, 11, 10, 18).getTime(), M = 60e3;
const day = (k) => { const d = new Date(NOW); d.setDate(d.getDate() - k); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const shown = (k, sub = "", front = 0) => [NOW, k, "s", -1, sub, front];

// The service worker in a fake worker scope: what it shows, what it saves and what it queues when saving fails.
async function loadSw({ failPost = false, clients = [] } = {}) {
  const handlers = {}, posts = [], shownN = [], cache = new Map(), opened = [];
  const self = {
    addEventListener: (t, f) => (handlers[t] = f), location: { origin: "https://desk.example" },
    registration: { showNotification: async (title, opts) => shownN.push({ title, ...opts }) },
    clients: { matchAll: async () => clients, claim: async () => {}, openWindow: async (u) => opened.push(u) },
  };
  const caches = { open: async () => ({ match: async (k) => (cache.has(k) ? new Response(cache.get(k)) : undefined), put: async (k, r) => cache.set(k, await r.text()), delete: async (k) => cache.delete(k) }) };
  const fetch = async (url, init) => { if (failPost) return { ok: false, status: 401 }; posts.push(JSON.parse(init.body)); return { ok: true }; };
  vm.runInNewContext(await readFile(new URL("../public/notify-sw.js", import.meta.url), "utf8"), { self, caches, fetch, Response, URL, Date, Number, JSON, Promise, String, Math });
  const fire = async (type, ev) => { let p; handlers[type]({ ...ev, waitUntil: (x) => (p = x) }); await p; };
  return { handlers, posts, shownN, cache, opened, fire, push: (data) => fire("push", { data: { json: () => data } }) };
}

test("service worker records shown with the type from the tag, never the text", async () => {
  const sw = await loadSw();
  await sw.push({ title: "Check-in", body: "secret words", tag: "checkin-evening", url: "/?view=claude" });
  await sw.push({ title: "Claude is working", tag: "task-abc", quiet: true });
  await sw.push({ title: "Claude replied", tag: "task-abc" });
  await sw.push({ title: "Budget", tag: "nudge-line-Food" });
  await sw.push({ title: "Reminder", tag: "reminder-9", dueAt: new Date(NOW).toISOString() });
  const ev = sw.posts.map((p) => p.value);
  assert.ok(sw.posts.every((p) => p.ns === "ux-notify" && p.op === "append" && /^\d{4}-\d\d-\d\d$/.test(p.key)));
  assert.deepEqual(ev.map((e) => [e[1], e[2], e[4]]), [["checkin", "s", "evening"], ["working", "s", ""], ["chat", "s", ""], ["nudge", "s", "line"], ["reminder", "s", ""]]);
  assert.ok(!JSON.stringify(sw.posts).includes("secret"));
  assert.equal(sw.shownN[4].data.nfy.sent, NOW); // reminders count from their due time
});

test("tapping records time since sent, adds ?nfy= for app pages and tells an open app; swiping records a dismiss", async () => {
  const msgs = [], client = { url: "https://desk.example/?view=home", navigate() {}, focus: async () => {}, focused: true, visibilityState: "visible", postMessage: (m) => msgs.push(m) };
  const sw = await loadSw({ clients: [client] });
  const n = { close() {}, data: { url: "/?view=calendar", nfy: { k: "shift", sub: "before", sent: Date.now() - 5 * M } } };
  await sw.fire("notificationclick", { notification: n });
  const [o] = sw.posts.map((p) => p.value);
  assert.equal(o[1], "shift"); assert.equal(o[2], "o"); assert.ok(o[3] >= 5 * M && o[3] < 6 * M); assert.equal(o[5], 1);
  assert.equal(new URL(msgs[0].url).searchParams.get("nfy"), "shift");
  await sw.fire("notificationclose", { notification: { data: { nfy: { k: "nudge", sub: "sleep", sent: Date.now() } } } });
  assert.deepEqual(sw.posts[1].value.slice(1, 3), ["nudge", "x"]);
  const sw2 = await loadSw();
  await sw2.fire("notificationclick", { notification: { close() {}, data: { url: "/local/health", nfy: { k: "nudge", sent: Date.now() } } } });
  assert.equal(sw2.opened[0], "https://desk.example/local/health"); // pages outside the app keep their address
});

test("events that can't be saved wait in the queue and go, in order, with the next one", async () => {
  const sw = await loadSw({ failPost: true });
  await sw.push({ tag: "checkin-morning" }); await sw.push({ tag: "shift-start" });
  assert.equal(JSON.parse(sw.cache.get("/__ux-notify-queue")).length, 2);
  const sw2 = await loadSw(); sw2.cache.set("/__ux-notify-queue", sw.cache.get("/__ux-notify-queue"));
  await sw2.push({ tag: "desktop-test" });
  assert.deepEqual(sw2.posts.map((p) => p.value[1]), ["checkin", "shift", "test"]);
  assert.ok(!sw2.cache.has("/__ux-notify-queue"));
});

test("notifyDigest: per type and sub-type opens, swipes, ignores, wait and acts; flags what to cut", () => {
  const store = {
    [day(0)]: [...Array(6).fill(shown("nudge", "spend")), [NOW, "nudge", "x", 1000, "spend", 0], [NOW, "nudge", "x", 1000, "spend", 0], [NOW, "nudge", "x", 1000, "spend", 0], [NOW, "nudge", "x", 1000, "spend", 0],
      shown("nudge", "sleep"), [NOW, "nudge", "o", 4 * M, "sleep", 0]],
    [day(1)]: [...Array(5).fill(shown("chat", "", 1)), [NOW, "chat", "o", 2 * M, "", 0], [NOW, "chat", "o", 4 * M, "", 0], [NOW, "chat", "a", 3000, "", 1], [NOW, "chat", "o", 30 * M, "", 0]],
    [day(2)]: Array(6).fill(shown("shift", "before")),
    [day(30)]: Array(50).fill(shown("checkin")), // outside the window
  };
  const n = notifyDigest(store, NOW), t = Object.fromEntries(n.types.map((x) => [x.type, x]));
  assert.deepEqual(Object.keys(t).sort(), ["chat", "nudge", "shift"]);
  assert.equal(t.chat.opened, 3); assert.equal(t.chat.acted, 1); assert.equal(t.chat.front, 5); assert.equal(t.chat.wait, 4 * M); assert.equal(t.chat.tone, "");
  assert.equal(t.nudge.base, 7); assert.equal(t.nudge.dismissed, 4); assert.equal(t.nudge.ignored, 2); assert.equal(t.nudge.subs.length, 2);
  const spend = t.nudge.subs.find((s) => s.sub === "spend"); assert.equal(spend.tone, "bad"); assert.equal(spend.dismissRate, 4 / 6);
  assert.equal(t.shift.tone, "warn"); assert.equal(t.shift.ignored, 6);
  assert.deepEqual(n.cut.map((r) => r.id), ["nudge:spend", "shift", "nudge"]); // a lone sub-type isn't listed twice
  assert.equal(n.total, 18);
  assert.match(notifyText(n), /CUT\s+spend: 0\/6 opened · 4 swiped · 2 ignored/);
  assert.equal(notifyDigest({}, NOW), null);
  assert.equal(notifyDigest({ [day(1)]: [[NOW, "chat", "o", 1000, "", 0]] }, NOW).types[0].openRate, 1); // a lost "shown" never pushes past 100%
});

test("the ux digest carries notifications, and opening a push is no longer listed as untracked", () => {
  const d = digest([{ date: day(0), data: [] }], { notify: { [day(0)]: [shown("checkin", "evening")] }, now: NOW });
  assert.equal(d.notify.total, 1);
  assert.match(digestText(d, "Daily"), /Notifications \(14 days: 1 shown, 0% opened\)/);
  assert.ok(!COVERAGE_GAPS.some((g) => g.id === "push"));
  assert.equal(digest([], {}).notify, null);
});

test("armAct records one act for the first tap within the window; takeParam and oldKeys", async () => {
  const listeners = {}, target = { addEventListener: (t, f) => (listeners[t] = f), removeEventListener: (t) => delete listeners[t] };
  const sent = []; let t = 1000;
  armAct("checkin", { target, now: () => t, fetchImpl: async (u, init) => { sent.push(JSON.parse(init.body)); return { ok: true }; } });
  t += 4000; listeners.pointerdown(); assert.equal(listeners.keydown, undefined);
  await Promise.resolve();
  assert.deepEqual(sent[0].value.slice(1, 4), ["checkin", "a", 4000]);
  const off = armAct("weird", { target, now: () => 0, fetchImpl: async () => ({}) }); off();
  assert.ok(ACT_MS >= 60e3);
  assert.deepEqual(takeParam("https://x/?view=calendar&nfy=shift"), { type: "shift", href: "https://x/?view=calendar" });
  assert.equal(takeParam("https://x/?view=home").type, null);
  assert.deepEqual(oldKeys({ [day(200)]: [], [day(3)]: [], x: 1 }, NOW), [day(200)]);
});
