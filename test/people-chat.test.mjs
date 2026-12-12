import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPeopleChat, approvalCode } from "../local-host/people-chat.mjs";

test("approval codes are found in natural sentences", () => {
  assert.equal(approvalCode("approve T-3f9a21"), "T-3f9a21");
  assert.equal(approvalCode("ok I approve t-3f9a21 go ahead"), "t-3f9a21");
  assert.equal(approvalCode("approved"), null);
  assert.equal(approvalCode("T-3f9a21 looks good"), null, "needs the word approve");
});

test("two people chat live; an approval runs as the person who wrote it; @ai answers with the conversation", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "pc-")), approvals = [], asked = [];
  const chat = createPeopleChat({ dataDir, names: { owner: "Boss", gabe: "Gabe" },
    bookCommand: async (text, who) => { approvals.push([text, who]); return "Done: approved by both."; },
    askAI: async (q) => { asked.push(q); return "Approval went through; $100 is in Gabe's book."; } });
  const srv = http.createServer(async (req, res) => { const who = req.headers["x-who"]; if (!(await chat.handle(req, res, who))) { res.writeHead(404); res.end(); } });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}`, h = (who) => ({ "x-who": who, origin: base, "content-type": "application/json" });
  try {
    const got = []; const sr = await fetch(base + "/local/people/stream", { headers: { "x-who": "owner" } }); const rd = sr.body.getReader();
    (async () => { const dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) break; got.push(dec.decode(value)); } })().catch(() => {});
    await fetch(base + "/local/people/send", { method: "POST", headers: h("gabe"), body: JSON.stringify({ text: "hey, I approve T-abc123" }) });
    await fetch(base + "/local/people/send", { method: "POST", headers: h("owner"), body: JSON.stringify({ text: "@ai did it go through?" }) });
    await new Promise((ok) => setTimeout(ok, 150));
    assert.deepEqual(approvals, [["approve T-abc123", "gabe"]]);
    assert.match(asked[0].transcript, /Gabe: hey, I approve/);
    const hist = await (await fetch(base + "/local/people/history", { headers: h("gabe") })).json();
    assert.equal(hist.me, "gabe");
    assert.deepEqual(hist.messages.map((m) => m.from), ["gabe", "system", "owner", "ai"]);
    assert.match(hist.messages[1].text, /Gabe approved T-ABC123\. Done/);
    assert.equal(hist.presence.owner.online, true);
    assert.ok(got.join("").includes('"type":"message"'), "live stream delivered messages");
    assert.equal((await fetch(base + "/local/people/send", { method: "POST", headers: { ...h("gabe"), origin: "http://evil" }, body: "{}" })).status, 403);
    assert.ok(readFileSync(join(dataDir, "people-chat", "room.jsonl"), "utf8").split("\n").filter(Boolean).length === 4);
    rd.cancel().catch(() => {});
  } finally { srv.closeAllConnections(); srv.close(); }
});
