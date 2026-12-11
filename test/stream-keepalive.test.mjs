import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { keepChatStreamsAlive } from "../local-host/stream-keepalive.mjs";
import { consumeChatStream } from "../public/chat-transport.mjs";

test("a long silent chat step stays connected thanks to heartbeat lines, and the reader ignores them", async () => {
  const srv = http.createServer((req, res) => {
    keepChatStreamsAlive(res, 40);
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(JSON.stringify({ type: "local_run", runId: "r" }) + "\n");
    setTimeout(() => res.end(JSON.stringify({ type: "result", result: "done" }) + "\n"), 300); // silent for 300 ms
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const seen = [];
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/`);
    const final = await consumeChatStream(r, { idleMs: 120, onEvent: (e) => seen.push(e.type) });
    assert.equal(final.result, "done");
    assert.ok(seen.filter((t) => t === "keepalive").length >= 3, "heartbeats kept the idle timer from firing");
  } finally { srv.close(); }
});

test("non-stream responses get no heartbeat", async () => {
  const srv = http.createServer((req, res) => { keepChatStreamsAlive(res, 20); res.writeHead(200, { "content-type": "application/json" }); setTimeout(() => res.end("{}"), 100); });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try { assert.equal(await (await fetch(`http://127.0.0.1:${srv.address().port}/`)).text(), "{}"); } finally { srv.close(); }
});
