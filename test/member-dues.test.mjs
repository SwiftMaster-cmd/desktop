import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgreements, AGREEMENT_VERSION, agreementText } from "../local-host/member-agreement.mjs";
import { createDues, weekId } from "../local-host/member-dues.mjs";

const all = () => agreementText().confirms.map(() => true);
const tuesday = Date.parse("2026-12-22T18:00:00Z"); // Tuesday noon Central, Dec 22 2026
const nextWeek = tuesday + 7 * 86400000;

test("the fee week starts on Saturday Central", () => {
  assert.equal(weekId(tuesday), "2026-12-19"); // Sat Dec 19 through Fri Dec 25
  assert.equal(weekId(Date.parse("2026-12-19T05:30:00Z")), "2026-12-12"); // Friday 11:30 PM Central is still the prior week
  assert.equal(weekId(Date.parse("2026-12-19T06:30:00Z")), "2026-12-19"); // Saturday 12:30 AM Central starts the new week
});

test("agreed people start paid, and only an owner mark changes that week", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dues-"));
  try {
    await writeFile(join(dir, "agreements.json"), JSON.stringify({ people: { "book:dan": { version: "2026-12-21", name: "Dan", acceptedAt: "2026-12-20T00:00:00Z" } } }));
    const agreements = createAgreements({ file: join(dir, "agreements.json") }); await agreements.ready;
    await agreements.accept("book:gabe", { name: "Gabe", version: AGREEMENT_VERSION, confirms: all() });
    const dues = createDues({ file: join(dir, "dues.json"), agreements, now: () => tuesday });
    assert.equal((await dues.gate("gabe")).ok, true);
    assert.match((await dues.gate("dan")).line, /hasn't accepted/);
    assert.match(await dues.command("who paid"), /Gabe paid/);
    assert.match(await dues.command("gabe didn't pay"), /Gabe is unpaid for the week of 2026-12-19/);
    assert.match((await dues.gate("gabe")).line, /unpaid/);
    assert.match(await dues.command("dan unpaid"), /hasn't accepted/);
    assert.match(await dues.command("paid gabe"), /Gabe is paid/);
    assert.equal((await dues.gate("gabe")).ok, true);
    assert.match(await dues.command("gabe owes 12.50"), /owes \$12\.50/);
    assert.match((await dues.gate("gabe")).line, /\$12\.50 for this week isn't paid yet/);
    assert.equal((await dues.recordPayment({ key: "book:gabe", week: "2026-12-19", cents: 1250, session: "cs_test_ok" })).ok, true);
    assert.equal((await dues.gate("gabe")).ok, true);
    assert.match(await dues.command("who paid"), /Gabe paid/);
    const later = createDues({ file: join(dir, "dues.json"), agreements, now: () => nextWeek });
    assert.equal((await later.gate("gabe")).ok, true, "a new Saturday starts paid");
    assert.match(await later.command("who paid"), /2026-12-26/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
