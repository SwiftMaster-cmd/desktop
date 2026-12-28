import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNintendo, newLogin, parseCallback, normalize, NINTENDO } from "../local-host/nintendo.mjs";

const SESSION = "SESSION-TOKEN-SECRET-abc123", ACCESS = "ACCESS-TOKEN-xyz", ID = "ID-TOKEN-777";
const HISTORY = { playHistories: [
  { titleId: "0100F2C0115B6000", titleName: "The Legend of Zelda: Tears of the Kingdom", platform: "Nintendo Switch", imageUrl: "https://img.example/zelda.jpg", firstPlayedAt: "2023-05-12T01:02:03+00:00", lastPlayedAt: "2026-12-26T22:10:00+00:00", lastUpdatedAt: "2026-12-26T23:00:00+00:00", totalPlayedDays: 140, totalPlayedMinutes: 9123 },
  { titleId: "01006A800016E000", titleName: "Super Smash Bros. Ultimate", deviceType: "HAC", imageUrl: "javascript:alert(1)", firstPlayedAt: "2019-01-01T00:00:00Z", lastPlayedAt: "2026-11-02T03:00:00Z", totalPlayedDays: 50, totalPlayedMinutes: 2400 },
  { titleName: "no id, dropped" } ],
  recentPlayHistories: [{ playedDate: "2026-12-26", dailyPlayHistories: [{ titleId: "0100F2C0115B6000", titleName: "The Legend of Zelda: Tears of the Kingdom", platform: "Nintendo Switch", totalPlayedMinutes: 95 }] }],
  hiddenTitleList: [], lastUpdatedAt: "2026-12-26T23:00:00+00:00" };

function mockNintendo(script = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url), method = init.method || "GET"; calls.push({ host: u.host, path: u.pathname, method, auth: init.headers?.Authorization, locale: init.headers?.["Gentry-Locale"], ua: init.headers?.["User-Agent"], body: init.body });
    const res = (status, body, headers = {}) => new Response(body == null ? "" : JSON.stringify(body), { status, headers });
    if (u.pathname === "/connect/1.0.0/api/session_token") return script.session?.() ?? res(200, { session_token: SESSION, code: "x" });
    if (u.pathname === "/connect/1.0.0/api/token") return script.token?.() ?? res(200, { access_token: ACCESS, id_token: ID, token_type: "Bearer", expires_in: 900 });
    if (u.pathname === "/api/v2.0/users/me/play_histories") return script.history?.(init) ?? res(200, HISTORY);
    return res(404, {});
  };
  return { fetchImpl, calls };
}
const tmp = async (t) => { const d = await mkdtemp(join(tmpdir(), "nin-")); t.after(() => rm(d, { recursive: true, force: true })); return { dataDir: join(d, "data"), vaultDir: join(d, "vault") }; };
const callbackFor = (state) => `npf5c38e31cd085304b://auth#session_token_code=CODE123&state=${state}&session_state=zzz`;

test("PKCE login URL and callback parsing follow the app's flow", () => {
  const l = newLogin(), u = new URL(l.url), q = u.searchParams;
  assert.equal(u.origin + u.pathname, "https://accounts.nintendo.com/connect/1.0.0/authorize");
  assert.equal(q.get("client_id"), NINTENDO.clientId); assert.equal(q.get("redirect_uri"), "npf5c38e31cd085304b://auth");
  assert.equal(q.get("response_type"), "session_token_code"); assert.equal(q.get("session_token_code_challenge_method"), "S256");
  assert.match(q.get("session_token_code_challenge"), /^[A-Za-z0-9_-]{43}$/); assert.ok(l.verifier.length >= 43);
  assert.deepEqual(parseCallback(callbackFor("S1")), { code: "CODE123", state: "S1" });
  assert.equal(parseCallback("https://example.com/?session_token_code=nope"), null);
});

test("normalize keeps title, id, platform, minutes, first/last played; drops unsafe images and id-less rows", () => {
  const n = normalize(HISTORY);
  assert.equal(n.titles.length, 2);
  assert.deepEqual(n.titles[0], { titleId: "0100F2C0115B6000", name: "The Legend of Zelda: Tears of the Kingdom", platform: "Nintendo Switch", minutes: 9123, days: 140, firstPlayed: "2023-05-12T01:02:03.000Z", lastPlayed: "2026-12-26T22:10:00.000Z", imageUrl: "https://img.example/zelda.jpg" });
  assert.equal(n.titles[1].platform, "HAC", "older deviceType field still read"); assert.equal(n.titles[1].imageUrl, null);
  assert.deepEqual(n.daily, [{ date: "2026-12-26", titleId: "0100F2C0115B6000", name: "The Legend of Zelda: Tears of the Kingdom", platform: "Nintendo Switch", minutes: 95 }]);
});

test("full flow: login → callback → session token (encrypted) → access token → play history saved; read-only", async (t) => {
  const dirs = await tmp(t), m = mockNintendo(), logs = [];
  const nin = createNintendo({ ...dirs, fetchImpl: m.fetchImpl, log: (x) => logs.push(x) }); t.after(() => nin.close());
  const { url } = await nin.startLogin(); const state = new URL(url).searchParams.get("state");
  const r = await nin.finishLogin(callbackFor(state));
  assert.equal(r.ok, true); assert.equal(r.sync.ok, true); assert.equal(r.sync.titles, 2);
  const sess = m.calls.find((c) => c.path.endsWith("/session_token")); assert.match(sess.body, /session_token_code=CODE123/); assert.match(sess.body, /session_token_code_verifier=/);
  const hist = m.calls.find((c) => c.path.endsWith("/play_histories"));
  assert.equal(hist.method, "GET"); assert.equal(hist.auth, `Bearer ${ACCESS}`); assert.equal(hist.locale, "en-US"); assert.match(hist.ua, /^com\.nintendo\.znej\//);
  assert.ok(m.calls.every((c) => c.method === "GET" ? c.host === "app-api.znej.nintendo.com" : c.host === "accounts.nintendo.com"), "only token calls POST; the app API is only read");
  // stored encrypted, file mode 600, key in the vault
  const files = await readdir(join(dirs.dataDir, "nintendo")); assert.ok(files.includes("credentials.enc"));
  const enc = await readFile(join(dirs.dataDir, "nintendo", "credentials.enc")); assert.ok(!enc.includes(SESSION) && !enc.includes("CODE123"));
  assert.equal((await stat(join(dirs.dataDir, "nintendo", "credentials.enc"))).mode & 0o777, 0o600);
  assert.equal((await stat(join(dirs.vaultDir, "nintendo-connector.key"))).mode & 0o777, 0o600);
  for (const f of files) assert.ok(!(await readFile(join(dirs.dataDir, "nintendo", f))).includes(SESSION), `${f} holds the token in plain text`);
  // saved rows
  const titles = nin.store.titles(); assert.equal(titles.length, 2); assert.equal(titles[0].minutes, 9123);
  const st = await nin.status(); assert.equal(st.connected, true); assert.equal(st.titles, 2); assert.ok(!JSON.stringify(st).includes(SESSION));
  assert.ok(!logs.join(" ").includes(SESSION));
  // cached access token: a second sync spends one request, not two
  const before = m.calls.length; await nin.sync({ force: true }); assert.equal(m.calls.length - before, 1);
});

test("callback guards: wrong state, stale sign-in, and a link with no code", async (t) => {
  const dirs = await tmp(t), m = mockNintendo(); let clock = Date.now();
  const nin = createNintendo({ ...dirs, fetchImpl: m.fetchImpl, now: () => clock }); t.after(() => nin.close());
  assert.equal((await nin.finishLogin("https://nope")).ok, false);
  await nin.startLogin(); assert.equal((await nin.finishLogin(callbackFor("other-state"))).ok, false);
  const { url } = await nin.startLogin(); clock += 16 * 60e3;
  const r = await nin.finishLogin(callbackFor(new URL(url).searchParams.get("state"))); assert.equal(r.ok, false); assert.match(r.error, /expired/);
  assert.equal(m.calls.length, 0, "nothing sent to Nintendo for bad callbacks");
});

test("expired credentials stop syncing until sign-in; rate limits and outages back off; hourly tick", async (t) => {
  const dirs = await tmp(t); let clock = Date.parse("2026-12-27T12:00:00Z"), mode = "ok";
  const m = mockNintendo({
    token: () => mode === "revoked" ? new Response(JSON.stringify({ error: "invalid_grant", error_description: "expired" }), { status: 400 }) : undefined,
    history: () => mode === "rate" ? new Response("{}", { status: 429, headers: { "retry-after": "7200" } }) : mode === "down" ? new Response("oops", { status: 503 }) : undefined });
  const nin = createNintendo({ ...dirs, fetchImpl: m.fetchImpl, now: () => clock }); t.after(() => nin.close());
  const { url } = await nin.startLogin(); await nin.finishLogin(callbackFor(new URL(url).searchParams.get("state")));
  assert.equal(await nin.tick(), null, "tick waits an hour after the last run");
  clock += 61 * 60e3; mode = "rate"; let r = await nin.tick(); assert.equal(r.reason, "rate");
  let st = await nin.status(); assert.ok(Date.parse(st.backoffUntil) >= clock + 7200e3 - 1, "honours Retry-After");
  clock += 61 * 60e3; assert.equal((await nin.sync()).reason, "backoff");
  clock += 70 * 60e3; mode = "down"; r = await nin.sync(); assert.equal(r.reason, "api"); assert.equal(nin.store.titles().length, 2, "saved data survives failures");
  clock += 6 * 3600e3; mode = "revoked"; r = await nin.sync(); assert.equal(r.reason, "auth");
  st = await nin.status(); assert.equal(st.needsSignIn, true);
  const n = m.calls.length; clock += 3 * 3600e3; assert.equal((await nin.tick()).reason, "needs-sign-in"); assert.equal(m.calls.length, n, "no calls while signed out");
});

test("id token fallback when the gateway rejects the access token", async (t) => {
  const dirs = await tmp(t);
  const m = mockNintendo({ history: (init) => init.headers.Authorization === `Bearer ${ACCESS}` ? new Response("{}", { status: 401 }) : undefined });
  const nin = createNintendo({ ...dirs, fetchImpl: m.fetchImpl }); t.after(() => nin.close());
  const { url } = await nin.startLogin(); const r = await nin.finishLogin(callbackFor(new URL(url).searchParams.get("state")));
  assert.equal(r.sync.ok, true); assert.equal(m.calls.filter((c) => c.path.endsWith("/play_histories")).at(-1).auth, `Bearer ${ID}`);
});

test("HTTP routes: owner check, no secrets in any response", async (t) => {
  const dirs = await tmp(t), m = mockNintendo();
  const nin = createNintendo({ ...dirs, fetchImpl: m.fetchImpl, accessCheck: (req) => req.headers["x-test-owner"] ? null : "Local access only." }); t.after(() => nin.close());
  const call = async (method, path, body, owner = true) => { let out = { code: 0, text: "" };
    const req = Object.assign((async function* () { if (body) yield JSON.stringify(body); })(), { method, url: path, headers: owner ? { "x-test-owner": "1" } : {} });
    const res = { writeHead(c) { out.code = c; }, end(x) { out.text = String(x ?? ""); } };
    assert.equal(await nin(req, res), true); return out; };
  assert.equal((await call("GET", "/local/nintendo/status", null, false)).code, 403);
  assert.match((await call("GET", "/local/nintendo/setup")).text, /Open Nintendo sign-in/);
  const login = JSON.parse((await call("POST", "/local/nintendo/login")).text); assert.match(login.url, /^https:\/\/accounts\.nintendo\.com\//); assert.ok(!("verifier" in login));
  const cb = await call("POST", "/local/nintendo/callback", { url: callbackFor(new URL(login.url).searchParams.get("state")) }); assert.equal(cb.code, 200);
  const play = await call("GET", "/local/nintendo/play");
  for (const o of [cb, play, await call("GET", "/local/nintendo/status"), await call("POST", "/local/nintendo/sync")]) for (const s of [SESSION, ACCESS, ID, "CODE123"]) assert.ok(!o.text.includes(s), "secret leaked in a response");
  assert.equal(JSON.parse(play.text).titles[0].name, "The Legend of Zelda: Tears of the Kingdom");
  assert.equal((await call("POST", "/local/nintendo/disconnect")).code, 200); assert.equal(JSON.parse((await call("GET", "/local/nintendo/status")).text).connected, false);
});

test("opening sign-in twice (app + Safari) doesn't orphan the first link; a quick reopen reuses the same sign-in", async (t) => {
  const dirs = await tmp(t), m = mockNintendo(); let clock = Date.now();
  const nin = createNintendo({ ...dirs, fetchImpl: m.fetchImpl, now: () => clock }); t.after(() => nin.close());
  const first = (await nin.startLogin()).url; assert.equal((await nin.startLogin()).url, first);
  clock += 8 * 60e3; const second = (await nin.startLogin()).url; assert.notEqual(second, first);
  const r = await nin.finishLogin(callbackFor(new URL(first).searchParams.get("state"))); assert.equal(r.ok, true, r.error);
});
