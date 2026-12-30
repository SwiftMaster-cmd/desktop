#!/usr/bin/env node
// OnePay auto re-sign-in (owner, Dec 28: "have you re-login … you have email verification access").
// When the data hub's OnePay sync fails, start the hub's own read-only login (it opens in the agent browser), choose
// "Sign In With Email", read the one-time code from Gmail, enter the owner's passcode from ~/Vault/onepay.env, pick View-only and Connect.
// Never logs or stores the code, passcode or callback URL. At most one attempt every 30 minutes (owner, Dec 30: the 2-hour
// wait left OnePay offline ~45 min after a drop while "you sign in automatically"; a real fix of the drops is still open).
//   node scripts/onepay/auto-relogin.mjs          run if the last sync failed
//   node scripts/onepay/auto-relogin.mjs --force  run now
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { command } from "../../local-host/agent-browser.mjs";

const HUB = "http://127.0.0.1:41820", DESK = "http://127.0.0.1:3000";
export const RETRY_MS = 30 * 60e3;
const STATE = join(homedir(), ".local", "share", "onepay-relogin", "state.json");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(new Date().toISOString(), m);

export async function vault(path = join(homedir(), "Vault", "onepay.env")) {
  const env = Object.fromEntries((await readFile(path, "utf8")).split("\n").map((l) => l.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
  if (!env.ONEPAY_EMAIL || !/^\d{4,8}$/.test(env.ONEPAY_PIN ?? "")) throw new Error("~/Vault/onepay.env needs ONEPAY_EMAIL and ONEPAY_PIN.");
  return env;
}
/** Newest 6-digit OnePay code that arrived after `since` (ISO), or null. */
export function pickCode(messages, since) {
  const fresh = (messages ?? []).filter((m) => /one\.app|onepay/i.test(m.from ?? "") && Date.parse(m.date) >= Date.parse(since) - 5000)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  for (const m of fresh) { const c = /\b(\d{6})\b/.exec(m.subject ?? ""); if (c) return c[1]; }
  return null;
}
async function hub(path, body) {
  if (!body) return (await fetch(HUB + path)).json();
  const { csrf } = await (await fetch(HUB + "/api/status")).json();
  return (await fetch(HUB + path, { method: "POST", headers: { origin: HUB, "x-hub-csrf": csrf, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
}
const b = (op, args) => command(op, args).then((o) => { if (!o.ok) throw new Error(`${op}: ${o.error}`); return o; });
const host = async () => { try { return new URL((await b("url")).url).host; } catch { return ""; } };
async function until(fn, ms, what) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await wait(1000); } throw new Error(`Timed out waiting for ${what}.`); }
const pageHas = (re) => async () => host().then(async (h) => h === "web.one.app" && re.test((await b("text")).text));

export async function relogin() {
  const { ONEPAY_EMAIL, ONEPAY_PIN } = await vault();
  const started = new Date().toISOString();
  // Reuse a login the hub already started (its listener is waiting); otherwise start one.
  if ((await hub("/api/status")).authorization?.state !== "waiting-for-private-login") {
    const r = await hub("/api/control", { action: "authorize", providerId: "onepay" });
    if (!r.accepted) throw new Error(r.error ?? "Hub refused the sign-in.");
  }
  await until(pageHas(/phone number|your email/i), 45e3, "OnePay sign-in page");
  if (!/your email/i.test((await b("text")).text)) await b("click", { text: "Sign In With Email" });
  await until(pageHas(/your email/i), 15e3, "email step");
  const field = (await b("shot", { jpeg: true })).fields?.[0]; // OnePay's input isn't always visible to the field scan; its label sits on it
  await (field ? b("click", { x: field.x + field.w / 2, y: field.y + field.h / 2 }) : b("click", { text: "Email" })); await b("type", { text: ONEPAY_EMAIL }); await b("click", { text: "Next" });
  await until(pageHas(/verification code/i), 20e3, "code step");
  const code = await until(async () => pickCode((await (await fetch(`${DESK}/local/email/search?q=${encodeURIComponent("OnePay verification code")}&days=1`)).json()).messages, started), 120e3, "the emailed code");
  await b("type", { text: code });
  await until(pageHas(/passcode/i), 20e3, "passcode step");
  await b("type", { text: ONEPAY_PIN });
  await until(pageHas(/What can Codex do/i), 25e3, "access choice");
  // read-only, never "spend and trade". A tap before the page has settled doesn't select the card (Next stays grey), so retry the pair.
  await until(async () => { if (await pageHas(/wants to connect/i)()) return true; await wait(1500); await b("click", { text: "View-only" }); await wait(800); await b("click", { text: "Next" }); await wait(2500); return pageHas(/wants to connect/i)(); }, 45e3, "consent");
  if (!/Read-only access/i.test((await b("text")).text)) throw new Error("Consent screen isn't read-only; stopped.");
  // Connect only takes once the page has settled; retry while the consent screen is still up.
  await until(async () => { if (await pageHas(/all set/i)()) return true; await wait(2500); if (await pageHas(/wants to connect/i)()) await b("click", { text: "Connect" }); await wait(6000); return pageHas(/all set/i)(); }, 60e3, "confirmation");
  await b("click", { text: "Done" });
  await until(async () => (await hub("/api/status")).authorization?.state === "authorized", 60e3, "hub authorization");
  return true;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const force = process.argv.includes("--force");
  await mkdir(join(homedir(), ".local", "share", "onepay-relogin"), { recursive: true, mode: 0o700 });
  const st = JSON.parse(await readFile(STATE, "utf8").catch(() => "{}"));
  const status = await hub("/api/status").catch(() => null);
  const failed = status?.lastOnePayAttempt?.state === "failed" || (status?.sources ?? []).some((s) => s.id === "onepay" && s.stale);
  if (!force && (!failed || Date.now() - (st.lastTry ?? 0) < RETRY_MS)) process.exit(0);
  await writeFile(STATE, JSON.stringify({ ...st, lastTry: Date.now() }));
  try { await relogin(); log("OnePay re-sign-in done."); await writeFile(STATE, JSON.stringify({ lastTry: Date.now(), lastOk: Date.now() })); }
  catch (e) { log(`OnePay re-sign-in failed: ${e.message}`); process.exitCode = 1; }
}
