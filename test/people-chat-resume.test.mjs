import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { syncRoomMessages } from "../public/people-chat.mjs";

const msg = (id, at, extra = {}) => ({ id, at, from: "owner", text: id, ...extra });

test("catch-up appends messages that arrived while the app was away", () => {
  const current = [msg("a", "2026-12-19T00:00:00.000Z"), msg("b", "2026-12-19T00:01:00.000Z")];
  const incoming = [...current, msg("c", "2026-12-19T00:02:00.000Z")];
  const result = syncRoomMessages(current, incoming);
  assert.equal(result.action, "append");
  assert.deepEqual(result.appended.map((m) => m.id), ["c"]);
  assert.deepEqual(result.messages.map((m) => m.id), ["a", "b", "c"]);
});

test("an unchanged snapshot does not repaint", () => {
  const current = [msg("a", "2026-12-19T00:00:00.000Z", { reactions: [{ emoji: "👍", count: 1 }] })];
  const result = syncRoomMessages(current, current.map((m) => ({ ...m })));
  assert.equal(result.action, "none");
  assert.equal(result.messages[0], current[0]);
});

test("a reaction change updates the row in place", () => {
  const current = [msg("a", "2026-12-19T00:00:00.000Z", { reactions: [] })];
  const incoming = [msg("a", "2026-12-19T00:00:00.000Z", { reactions: [{ emoji: "👍", count: 1 }], reactionVersion: 1 })];
  const result = syncRoomMessages(current, incoming);
  assert.equal(result.action, "append");
  assert.deepEqual(result.appended, []);
  assert.equal(result.updated.length, 1);
  assert.equal(result.updated[0].reactionVersion, 1);
});

test("a message the live stream already showed survives an older snapshot", () => {
  const current = [msg("a", "2026-12-19T00:00:00.000Z"), msg("b", "2026-12-19T00:02:00.000Z")];
  const incoming = [msg("a", "2026-12-19T00:00:00.000Z")];
  const result = syncRoomMessages(current, incoming);
  assert.equal(result.action, "none");
  assert.deepEqual(result.messages.map((m) => m.id), ["a", "b"]);
});

test("messages that scrolled out of the 200-message window are not stuck back on the end", () => {
  const current = [msg("old", "2026-12-19T00:00:00.000Z"), msg("b", "2026-12-19T00:01:00.000Z")];
  const incoming = [msg("b", "2026-12-19T00:01:00.000Z"), msg("c", "2026-12-19T00:03:00.000Z")];
  const result = syncRoomMessages(current, incoming);
  assert.equal(result.action, "replace");
  assert.deepEqual(result.messages.map((m) => m.id), ["b", "c"]);
});

test("the chat refetches when the phone comes back and opens on the newest messages", () => {
  const src = readFileSync(new URL("../public/people-chat.mjs", import.meta.url), "utf8");
  assert.match(src, /visibilitychange/);
  assert.match(src, /pageshow/);
  assert.match(src, /function catchUp\(/);
  assert.match(src, /overflowAnchor = "none"/);
  assert.match(src, /function stickBottom\(/);
  const door = readFileSync(new URL("../local-host/door/index.html", import.meta.url), "utf8");
  assert.match(door, /html,body\{[^}]*overflow:hidden/);
  assert.match(door, /overflow-anchor:none/);
});
