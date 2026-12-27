import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("typed music commands: only short command shapes are caught; play/shuffle need a library match before skipping the AI", () => {
  const src = fs.readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
  const rx = eval(/const MUSIC_RX = (\/.*\/i);/.exec(src)[1]);
  for (const t of ["play", "play witt", "Shuffle", "shuffle witt lowry", "pause", "next", "skip", "prev", "resume"]) assert.ok(rx.test(t), t);
  for (const t of ["can you play something chill for me and also explain why it fits my mood right now please ok", "what is playing", "is it next"]) assert.ok(!rx.test(t), t);
  assert.match(src, /if \(q \? !\(j\.songs\?\.length \|\| j\.albums\?\.length\) : !j\.songs\) return false;/); // no match → normal chat message
  assert.match(src, /if \(\["pause", "resume", "next", "prev"\]\.includes\(op\)\) \{ if \(q \|\| !musicDock\) return false;/); // "pause the bot" stays a chat message
});

test("kit.music quick start options exist", async () => {
  const { kitMain } = await import("../public/ct-kit.mjs"); const k = kitMain.toString();
  assert.match(k, /opts\.play != null \|\| opts\.shuffle/); assert.match(k, /ctMusicCmd/); assert.match(k, /NotAllowedError/);
});
