// Every live chat stream (NDJSON) gets a heartbeat line every 15 s, so a long silent tool step never looks like a dead
// connection to the phone (its reader gives up after 45 s of silence and shows "Reconnecting…").
export function keepChatStreamsAlive(res, everyMs = 15000) {
  const writeHead = res.writeHead;
  res.writeHead = function (status, ...rest) {
    const headers = rest.find((x) => x && typeof x === "object") ?? {};
    const type = String(headers["content-type"] ?? headers["Content-Type"] ?? res.getHeader?.("content-type") ?? "");
    const out = writeHead.call(this, status, ...rest);
    if (status === 200 && type.includes("application/x-ndjson")) {
      const beat = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write('{"type":"keepalive"}\n'); }, everyMs);
      beat.unref?.(); const stop = () => clearInterval(beat); res.once("finish", stop); res.once("close", stop);
    }
    return out;
  };
}
