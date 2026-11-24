import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeOrganizer,
  applyOrganizerUpdate,
  assertOrganizerLinks,
} from "../src/organizer.mjs";
import { callOrganizer } from "../worker/organizer.mjs";
test("Calendar timestamps require an explicit timezone and positive duration", () => {
  const event = {
    title: "Meeting",
    startAt: "2026-12-01T09:00:00-06:00",
    endAt: "2026-12-01T10:00:00-06:00",
    timeZone: "America/Chicago",
  };
  const result = normalizeOrganizer("events", event);
  assert.equal(result.startAt, "2026-12-01T15:00:00.000Z");
  assert.throws(
    () => normalizeOrganizer("events", { ...event, endAt: event.startAt }),
    /after/,
  );
  assert.throws(
    () =>
      normalizeOrganizer("events", { ...event, startAt: "2026-12-01T09:00" }),
    /timezone/,
  );
  assert.throws(
    () => normalizeOrganizer("events", { ...event, timeZone: "Mars/Base" }),
    /IANA/,
  );
});
test("Reminders preserve links and reject stale changes", () => {
  let current = applyOrganizerUpdate({}, "reminders", "r", {
    title: "Follow up",
    noteId: "n",
    contactId: "c",
    dueAt: "2026-12-01T15:00:00Z",
  });
  const old = current.reminders.r;
  current = applyOrganizerUpdate(current, "reminders", "r", {
    version: 1,
    completed: true,
  });
  assert.equal(current.reminders.r.noteId, "n");
  assert.equal(current.reminders.r.contactId, "c");
  assert.equal(current.reminders.r.createdAt, old.createdAt);
  assert.equal(current.reminders.r.completed, true);
  assert.throws(
    () =>
      applyOrganizerUpdate(current, "reminders", "r", {
        version: 1,
        title: "Stale",
      }),
    /changed/,
  );
  assert.throws(
    () => assertOrganizerLinks(old, { notes: [], contacts: [], events: [] }),
    /note/,
  );
  assert.doesNotThrow(() =>
    assertOrganizerLinks(old, {
      notes: [{ id: "n", kind: "note" }],
      contacts: [{ id: "c" }],
    }),
  );
});
test("Calendar and reminder MCP writes use only the linked account and conditional saves", async () => {
  const original = globalThis.fetch;
  let current = {},
    reject = false;
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url).pathname;
    assert.match(path, /^\/user-(organizer|desktops|people)\/u(?:\/|\.json)/);
    if (path === "/user-desktops/u/items.json")
      return Response.json({ n: { id: "n", kind: "note" } });
    if (path === "/user-people/u/contacts.json")
      return Response.json({ c: { id: "c" } });
    assert.equal(path, "/user-organizer/u.json");
    if (options.method === "PUT") {
      assert.equal(options.headers["if-match"], '"current"');
      if (reject) return new Response(null, { status: 412 });
      current = JSON.parse(options.body);
      return Response.json(current);
    }
    return Response.json(current, { headers: { etag: '"current"' } });
  };
  const token = { id_token: "secret", user_id: "u" };
  try {
    const result = await callOrganizer(
      "create_calendar_event",
      {
        title: "Visit",
        startAt: "2026-12-01T15:00:00Z",
        endAt: "2026-12-01T16:00:00Z",
        noteId: "n",
        contactId: "c",
      },
      token,
    );
    const reminder = await callOrganizer(
      "create_reminder",
      { title: "Prepare", eventId: result.record.id },
      token,
    );
    assert.equal(reminder.record.eventId, result.record.id);
    await assert.rejects(
      () =>
        callOrganizer(
          "create_reminder",
          { title: "Wrong", contactId: "foreign" },
          token,
        ),
      /contact/,
    );
    reject = true;
    await assert.rejects(
      () =>
        callOrganizer(
          "update_reminder",
          { id: reminder.record.id, version: 1, completed: true },
          token,
        ),
      /changed/,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("An event ending at midnight does not spill into the following calendar day", async () => {
  const { eventOccursOnDay } = await import("../src/organizer.mjs");
  assert.equal(
    eventOccursOnDay(
      { startAt: "2026-12-01T09:00:00", endAt: "2026-12-02T00:00:00" },
      "2026-12-01",
    ),
    true,
  );
  assert.equal(
    eventOccursOnDay(
      { startAt: "2026-12-01T09:00:00", endAt: "2026-12-02T00:00:00" },
      "2026-12-02",
    ),
    false,
  );
});
