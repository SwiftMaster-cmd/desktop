import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse, cleanTitle, question, find, scan } from "../scripts/music-moods.mjs";

const answer = (energy, feel, good) => "```json\n" + JSON.stringify({ meaning: "about something", feel, energy, tempo: energy > 6 ? "fast" : "slow", themes: ["x"], good_for: good, confidence: "medium" }) + "\n```\n- sources";

test("parses Antigravity's JSON answer and clamps it", () => {
  const m = parse(answer(12, ["Bitter", "Haunting"], ["late night drive"]));
  assert.equal(m.energy, 10); assert.deepEqual(m.feel, ["bitter", "haunting"]); assert.equal(m.tempo, "fast");
  assert.equal(parse("no json here"), null);
});

test("asks about the clean title, without the repeated artist or producer credit", () => {
  assert.equal(cleanTitle("Witt Lowry - Move On (Prod. By Dan Haynes)", "Witt Lowry"), "Move On");
  assert.match(question({ title: "Witt Lowry - Move On (Prod. By Dan Haynes)", artist: "Witt Lowry", year: 2015 }), /^Song "Move On" by Witt Lowry \(2015\)/);
});

test("scan looks up only songs without moods, saves after each, and retries failures next run", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "moods-")), "m.json");
  const lib = { "/local/music/api/albums?type=alphabeticalByName": { albums: [{ id: "a" }] }, "/local/music/api/album/a": { songList: [{ id: "s1", title: "One", artist: "X" }, { id: "s2", title: "Two", artist: "X" }] } };
  const get = async (p) => lib[p];
  let asked = 0; const research = async (q) => (asked++, q.includes('"Two"') ? "" : answer(8, ["hype"], ["workout"]));
  assert.deepEqual(await scan({ get, research, file, log() {} }), { library: 2, new: 2, done: 1, failed: 1 });
  assert.equal(asked, 2);
  asked = 0; const r = await scan({ get, research: async () => (asked++, answer(3, ["calm"], ["sleep"])), file, log() {} });
  assert.equal(asked, 1); assert.equal(r.done, 1); // only the one that failed
});

test("find maps words like hype / chill to energy and matches feel and situations", () => {
  const db = { songs: {
    a: { id: "a", title: "Loud", mood: { meaning: "", feel: ["aggressive", "confident"], energy: 9, tempo: "fast", themes: [], good_for: ["workout", "hype"] } },
    b: { id: "b", title: "Soft", mood: { meaning: "", feel: ["melancholic", "calm"], energy: 3, tempo: "slow", themes: ["heartbreak"], good_for: ["sleep", "sad"] } },
  } };
  assert.equal(find(db, "something hype")[0].id, "a");
  assert.equal(find(db, "chill")[0].id, "b");
  assert.equal(find(db, "sad heartbreak songs")[0].id, "b");
});

test("the chat player can play a picked queue (from a live reply only)", async () => {
  const { kitMain } = await import("../public/ct-kit.mjs");
  assert.match(kitMain.toString(), /if \(Array\.isArray\(opts\.queue\) && opts\.queue\.length && window\.__VIEW_LIVE !== false\) \{ setQueue\(/);
});
