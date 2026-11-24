import test from "node:test";
import assert from "node:assert/strict";
import {
  parseVcard,
  normalizePerson,
  emptyQualities,
  contactImportId,
  applyPersonUpdate,
  harvest,
} from "../src/people.mjs";
test("Apple vCards handle multiple, folded, grouped and escaped fields without executing contact content", async () => {
  const cards = parseVcard(
    "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Alex\\, Jr.\r\nUID:stable-apple-id\r\nitem1.EMAIL;TYPE=HOME:alex@example.com\r\nTEL;TYPE=CELL:tel:+1-555-555-0100\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:<script>alert(1)</scr\r\n ipt>\r\nEND:VCARD\r\n",
  );
  assert.equal(cards.length, 2);
  assert.equal(cards[0].displayName, "Alex, Jr.");
  assert.equal(cards[0].email, "alex@example.com");
  assert.equal(cards[0].phone, "+1-555-555-0100");
  assert.equal(cards[1].displayName, "<script>alert(1)</script>");
  assert.equal(
    await contactImportId(cards[0]),
    await contactImportId({ ...cards[0], displayName: "New name" }),
  );
  assert.throws(() => parseVcard("BEGIN:VCARD\nFN:Incomplete"));
  assert.throws(() => parseVcard("not a vcard"));
});
test("Harvest preserves its full schema and enforces Have found implies Can find", () => {
  assert.equal(harvest.qualities.length, 14);
  const p = { displayName: "Alex", qualities: emptyQualities() };
  p.qualities.peace.haveFound = true;
  assert.throws(() => normalizePerson(p), /Have found/);
  p.qualities.peace.canFind = true;
  assert.equal(normalizePerson(p).qualities.peace.haveFound, true);
  p.qualities.peace.notes = "x".repeat(4001);
  assert.throws(() => normalizePerson(p), /4000/);
});
test("Contact updates keep stable contact links, save reflections and reject stale versions", () => {
  const current = applyPersonUpdate({}, "contact1", { displayName: "Alex" });
  const old = current.contacts.contact1;
  const changed = applyPersonUpdate(current, "contact1", {
    ...old,
    displayName: "Alex Smith",
    qualities: {
      ...old.qualities,
      love: {
        canFind: true,
        haveFound: true,
        notes: "Shared care",
        lastObservedAt: null,
      },
    },
  });
  assert.equal(changed.contacts.contact1.contactId, "contact1");
  assert.equal(changed.contacts.contact1.version, 2);
  assert.equal(changed.contacts.contact1.createdAt, old.createdAt);
  assert.equal(changed.contacts.contact1.qualities.love.notes, "Shared care");
  assert.throws(() => applyPersonUpdate(changed, "contact1", old), /changed/);
});
