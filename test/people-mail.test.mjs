import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPeopleChat } from "../local-host/people-chat.mjs";
import { createPeopleMail, plainNote } from "../local-host/people-mail.mjs";

const listen = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1", () => resolve(server));
});

test("a note stays out of the side chat, and the other person gets an unread dot", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mail-"));
  const mail = createPeopleMail({ dir: join(dataDir, "people-mail"), names: { owner: "Bossman", gabe: "Gabe" } });
  const chat = createPeopleChat({ dataDir, names: { owner: "Bossman", gabe: "Gabe" }, mail });
  const server = await listen(async (req, res) => { if (!(await chat.handle(req, res, req.headers["x-who"]))) { res.writeHead(404); res.end(); } });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = (who) => ({ "x-who": who, origin: base, "content-type": "application/json" });
  try {
    const sent = await (await fetch(base + "/local/people/mail", { method: "POST", headers: headers("owner"), body: JSON.stringify({ subject: "Need a screen", body: "The build list is too long in chat." }) })).json();
    assert.equal(sent.ok, true);
    assert.equal(sent.thread.subject, "Need a screen");
    const ownerList = await (await fetch(base + "/local/people/mail", { headers: headers("owner") })).json();
    assert.equal(ownerList.unread, 0);
    const gabeList = await (await fetch(base + "/local/people/mail", { headers: headers("gabe") })).json();
    assert.equal(gabeList.unread, 1);
    assert.equal(gabeList.threads[0].subject, "Need a screen");
    assert.equal(gabeList.threads[0].unread, true);
    const gabeHistory = await (await fetch(base + "/local/people/history", { headers: headers("gabe") })).json();
    assert.equal(gabeHistory.mail.unread, 1);
    assert.equal(gabeHistory.mail.with, "Bossman");
    assert.equal(gabeHistory.messages.length, 0, "the side chat does not get the note");
    const read = await (await fetch(base + "/local/people/mail/read", { method: "POST", headers: headers("gabe"), body: JSON.stringify({ thread: sent.thread.id }) })).json();
    assert.equal(read.unread, 0);
    const reply = await (await fetch(base + "/local/people/mail", { method: "POST", headers: headers("gabe"), body: JSON.stringify({ thread: sent.thread.id, body: "I need the button on the top right." }) })).json();
    assert.equal(reply.ok, true);
    const after = await (await fetch(base + "/local/people/mail", { headers: headers("owner") })).json();
    assert.equal(after.unread, 1);
    assert.equal((await fetch(base + "/local/people/mail", { method: "POST", headers: { ...headers("owner"), origin: "http://evil.example" }, body: "{}" })).status, 403);
    assert.equal((await fetch(base + "/local/people/mail", { headers: headers("guest") })).status, 404);
    const guestHistory = await (await fetch(base + "/local/people/history", { headers: headers("guest") })).json();
    assert.equal(guestHistory.mail, null);
    const roomFile = join(dataDir, "people-chat", "room.jsonl");
    assert.equal(existsSync(roomFile) && readFileSync(roomFile, "utf8").includes("Need a screen"), false);
  } finally { server.closeAllConnections(); server.close(); rmSync(dataDir, { recursive: true, force: true }); }
});

test("asking an assistant answers inside the note, and a mapped guest shares Gabe's box", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mail-ask-"));
  const asked = [];
  const mail = createPeopleMail({ dir: join(dataDir, "people-mail"), names: { owner: "Bossman", gabe: "Gabe" } });
  const agents = { claude: async (input) => { asked.push(input.question); return "```view\nkit.title(\"no\")\n```\nPut the button on the right."; } };
  const door = createPeopleChat({ dataDir, file: join(dataDir, "guests", "gabe.jsonl"), names: { owner: "Bossman", guest: "Gabe" }, mail, agents, mailParty: async (who) => (who === "owner" ? "owner" : who === "guest" ? "gabe" : null) });
  const server = await listen(async (req, res) => { if (!(await door.handle(req, res, req.headers["x-who"]))) { res.writeHead(404); res.end(); } });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = (who) => ({ "x-who": who, origin: base, "content-type": "application/json" });
  try {
    const sent = await (await fetch(base + "/local/people/mail", { method: "POST", headers: headers("guest"), body: JSON.stringify({ subject: "Button", body: "Where does it go?", ask: "claude" }) })).json();
    assert.equal(sent.message.from, "gabe");
    let thread;
    for (let n = 0; n < 50 && thread?.messages.length !== 2; n++) {
      thread = await (await fetch(base + "/local/people/mail?thread=" + sent.thread.id, { headers: headers("owner") })).json();
      if (thread.messages?.length === 2) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(thread.messages[1].from, "claude");
    assert.equal(thread.messages[1].body, "Put the button on the right.");
    assert.match(asked[0], /private note/);
    assert.equal(plainNote("```view\nkit.title(\"no\")\n```\nHi"), "Hi");
    const roomFile = join(dataDir, "guests", "gabe.jsonl");
    assert.equal(existsSync(roomFile) && readFileSync(roomFile, "utf8").includes("Where does it go?"), false);
    assert.equal((await (await fetch(base + "/local/people/history", { headers: headers("guest") })).json()).mail.asks.includes("claude"), true);
  } finally { server.closeAllConnections(); server.close(); rmSync(dataDir, { recursive: true, force: true }); }
});
