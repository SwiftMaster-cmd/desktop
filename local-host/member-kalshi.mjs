// A member's own Kalshi, fully separate from the owner's: own home folder (Vault with their key, rules, trade log, STOP),
// so the owner's key, rules and bots never touch it and the member's tools never touch the owner's.
//   ~/.local/state/desktop-members/<book>/            0700, one per member book (never "owner")
//     Vault/kalshi-readonly-live.json                the member's own key, saved only by the member through the door
//     .local/share/kalshi-bot/rules.json             the member's own rules (they approve and change them themselves)
//     .local/state/kalshi-bot/trades.jsonl           the member's own trade log
// The member is the "owner" of this Kalshi: rule changes and sells pass owner=true because the person asking is them.
import { readPlan, writePlan, PLAN_HELP } from "./kalshi/hunt-plan.mjs";
import { mkdirSync, lstatSync, chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { createKalshiConnection } from "./kalshi/connection.mjs";
import { createKalshiTrader } from "./kalshi/trade.mjs";
import { runCli } from "./kalshi/trade-cli.mjs";

export const MEMBER_ROOT = (home = homedir()) => join(home, ".local/state/desktop-members");
const BOOK = /^[a-z]{2,20}$/;

export function memberHome(book, { root = MEMBER_ROOT() } = {}) {
  if (!BOOK.test(String(book)) || book === "owner") throw new Error("Not a member book.");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = join(root, book);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const s = lstatSync(dir); if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid()) throw new Error("Member storage is not private.");
  if (s.mode & 0o077) chmodSync(dir, 0o700);
  return dir;
}

export function memberKalshi(book, { root, fetchImpl = fetch, now = () => Date.now() } = {}) {
  const home = memberHome(book, root ? { root } : {});
  const connection = createKalshiConnection({ home, fetchImpl, now });
  // Same second-opinion reviewer as the owner's (web research only, no account access), so longshot/parlay checks can pass.
  const trader = createKalshiTrader({ connection, home, now, reviewer: async (a) => { const { reviewBetSmart } = await import("./kalshi/antigravity-watch.mjs"); return reviewBetSmart(a, { prefer: trader.rules().aiProvider ?? "antigravity" }); } });
  return { home, connection, trader };
}

/** Connection state for the member's own page: never returns the key. */
export async function memberKalshiStatus(book, opts = {}) {
  const { connection } = memberKalshi(book, opts);
  const s = await connection.status("live");
  return { configured: s.configured, connected: s.connected, state: s.state, version: s.version, balanceUSD: s.account?.balanceUSD ?? null, portfolioValueUSD: s.account?.portfolioValueUSD ?? null, notice: s.notice ?? null };
}

/** The member saves (or replaces) their own key. Verified against Kalshi before it is kept. */
/** Phone pastes often turn the key's line breaks into spaces, add smart dashes or stray characters; rebuild a clean PEM. */
export function normalizePem(text) {
  const t = String(text).replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\r/g, "");
  const m = /-+\s*BEGIN ([A-Z ]*?PRIVATE KEY)\s*-+([\s\S]*?)-+\s*END \1\s*-+/.exec(t);
  if (!m) return t.trim() + "\n";
  const body = m[2].replace(/[^A-Za-z0-9+/=]/g, "");
  return `-----BEGIN ${m[1]}-----\n${body.match(/.{1,64}/g)?.join("\n") ?? ""}\n-----END ${m[1]}-----\n`;
}

export async function saveMemberKalshiKey(book, { keyId, privateKeyPem } = {}, opts = {}) {
  if (typeof keyId !== "string" || !/^[A-Za-z0-9-]{8,80}$/.test(keyId.trim())) throw Object.assign(new Error("That doesn't look like a Kalshi key ID."), { status: 400 });
  if (typeof privateKeyPem !== "string" || !/BEGIN [A-Z ]*PRIVATE KEY/.test(privateKeyPem) || privateKeyPem.length > 8000) throw Object.assign(new Error("Paste the whole private key, including the BEGIN and END lines."), { status: 400 });
  const { connection } = memberKalshi(book, opts);
  const current = await connection.status("live").catch(() => ({ version: "missing" }));
  await connection.save({ mode: "live", keyId: keyId.trim(), privateKeyPem: normalizePem(privateKeyPem), version: current.version ?? "missing" });
  return memberKalshiStatus(book, opts);
}

/** The member removes their own key from this laptop. */
export async function removeMemberKalshiKey(book, opts = {}) {
  const { connection } = memberKalshi(book, opts);
  await connection.remove("live");
  return memberKalshiStatus(book, opts);
}

// Public Kalshi market data (no key): open games per sport with real start times (milestones) and,
// for games already underway, the live score from Kalshi's own live feed. Live games first, then soonest.
const SERIES = { nba: ["KXNBAGAME"], nfl: ["KXNFLGAME"], nhl: ["KXNHLGAME"], mlb: ["KXMLBGAME"], ncaaf: ["KXNCAAFGAME"], ncaamb: ["KXNCAAMBGAME"], soccer: ["KXEPLGAME", "KXUCLGAME", "KXMLSGAME"] };
const KAPI = "https://api.elections.kalshi.com/trade-api/v2";
const getJson = async (fetchImpl, url) => { const r = await fetchImpl(url).catch(() => null); return r?.ok ? r.json().catch(() => null) : null; };
function scoreLine(d) {
  if (!d) return null;
  const pts = d.away_points ?? d.away_score, hpts = d.home_points ?? d.home_score;
  const clock = [d.period != null ? `${d.period_type === "quarter" ? "Q" : d.period_type === "half" ? "H" : "P"}${d.period}` : null, d.period_remaining_time ?? d.clock ?? null].filter(Boolean).join(" ");
  return [pts != null && hpts != null ? `away ${pts} - home ${hpts}` : null, clock || null].filter(Boolean).join(", ") || null;
}
export async function listGames(sport, { fetchImpl = fetch, now = Date.now(), live = false } = {}) {
  const key = String(sport ?? "").toLowerCase().trim(), series = key ? SERIES[key] : Object.values(SERIES).flat();
  if (!series) return "Tool error: sport is one of " + Object.keys(SERIES).join(", ") + ".";
  // Start times: one milestones sweep (games that started up to 8h ago onward), keyed by event ticker.
  const starts = new Map();
  let cursor = "";
  for (let page = 0; page < 4; page++) {
    const d = await getJson(fetchImpl, `${KAPI}/milestones?limit=500&category=Sports&minimum_start_date=${new Date(now - 8 * 3600e3).toISOString().replace(/\.\d+Z$/, "Z")}${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`);
    for (const m of d?.milestones ?? []) for (const t of m.related_event_tickers ?? []) if (!starts.has(t)) starts.set(t, m);
    cursor = d?.cursor ?? ""; if (!cursor) break;
  }
  const games = [];
  for (const st of series) {
    const d = await getJson(fetchImpl, `${KAPI}/events?status=open&with_nested_markets=true&limit=60&series_ticker=${st}`);
    for (const e of d?.events ?? []) {
      const ms = (e.markets ?? []).filter((m) => m.status === "active");
      if (!ms.length) continue;
      const mile = starts.get(e.event_ticker), start = mile?.start_date ?? null;
      games.push({ game: e.title, event: e.event_ticker, when: e.sub_title ?? null, starts: start, state: start && Date.parse(start) <= now ? "live" : "upcoming", mile, order: start ?? ms[0].occurrence_datetime ?? ms[0].close_time ?? "9",
        sides: ms.map((m) => ({ ticker: m.ticker, side: m.yes_sub_title ?? null, buyYes: m.yes_ask_dollars ?? null, buyNo: m.no_ask_dollars ?? null })) });
    }
  }
  // Underway games: ask Kalshi's live feed for the score; a finished game is dropped (nothing left to trade).
  for (const g of games.filter((x) => x.state === "live").slice(0, 20)) {
    const ld = (await getJson(fetchImpl, `${KAPI}/live_data/${g.mile.type}/milestone/${g.mile.id}`))?.live_data?.details;
    if (ld && (ld.status === "closed" || ld.widget_status === "finished")) g.state = "final";
    else g.score = scoreLine(ld);
  }
  const out = games.filter((g) => g.state !== "final" && (!live || g.state === "live")).sort((a, b) => (b.state === "live") - (a.state === "live") || String(a.order).localeCompare(String(b.order))).map(({ mile, order, ...g }) => g);
  if (!out.length) return live ? "No games are in progress on Kalshi for that sport right now." : "No open games found for that sport right now.";
  return clip(JSON.stringify(out.slice(0, 40)));
}
const clip = (s, n = 4000) => (s.length > n ? s.slice(0, n) + "…" : s);
const KALSHI_HELP = "Try: kalshi status | account | positions | history | market T | rules | buy T yes|no N PRICE [--confirm] | sell T yes|no N PRICE [--confirm] | cancel ID T | set KEY VALUE | stop | resume";

/** A typed `kalshi …` line, or null when the text is an ordinary message. Never a shell command. */
export function memberKalshiArgv(text, book) {
  const raw = String(text ?? "").trim();
  const m = /^(?:\/)?kalshi\b(?:\s+([\s\S]*))?$/i.exec(raw);
  if (!m || !BOOK.test(String(book)) || book === "owner") return null;
  const body = (m[1] ?? "").trim();
  if (!body) return [];
  if (/[\r\n;|&$`]/.test(body)) return { error: "One Kalshi command at a time, with no shell syntax." };
  const tokens = [];
  for (const part of body.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S+/g) ?? []) {
    let token = part;
    if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) token = token.slice(1, -1);
    tokens.push(token.replace(/\\(["'])/g, "$1"));
  }
  const argv = tokens.filter((token) => !/^--by(?:$|=)/.test(token));
  const cmd = argv[0];
  if (["sell", "set", "preset", "splits"].includes(cmd) && !argv.includes("--owner")) argv.push("--owner");
  argv.push("--by=" + book);
  return argv;
}

/** Run one typed command on this member's own Kalshi. Null when the text is not a kalshi command. */
export async function runMemberKalshiCommand(book, text, opts = {}) {
  const argv = memberKalshiArgv(text, book);
  if (argv == null) return null;
  if (argv.error) return argv.error;
  if (!argv.length) return KALSHI_HELP;
  try {
    const { connection, trader } = memberKalshi(book, opts), out = [];
    await runCli(argv, { connection, trader, stdout: (t) => out.push(String(t)) });
    const body = out.join("\n").trim();
    return body ? "```json\n" + clip(body, 3500) + "\n```" : "Done.";
  } catch (e) { return "Kalshi: " + clip(String(e?.message ?? e).replace(/-----BEGIN[\s\S]*/g, "[redacted]"), 400); }
}
async function cli(book, argv, opts) {
  const { connection, trader } = memberKalshi(book, opts), out = [];
  try { await runCli(argv, { connection, trader, stdout: (t) => out.push(String(t)) }); return clip(out.join("\n")); }
  catch (e) { return "Tool error: " + clip(String(e?.message ?? e).replace(/-----BEGIN[\s\S]*/g, "[redacted]"), 400); }
}

/** Chat tools for the member's own Kalshi (merged into their book tools). They act only in this member's home. */
// Two auto approaches a member can run (owner, Dec 23): "favorites" = the hunt plan (buys likely winners near close),
// "swing" = the fair-value swing (buys a 50–59¢ side the live coin price says is underpriced, sells when Kalshi catches up).
// Owner Dec 24: the wide swing is a third setup (backtest on Kalshi's real lines: 130 trades, +9.3¢/share, 65% won; the 50–59¢ swing: 27 trades, +7.5¢).
export const SWING_SETUPS = { swing: { swingMinAsk: "0.5", swingMaxAsk: "0.59", swingMinEdge: "0.05", swingBuySlip: "0.01" }, wide: { swingMinAsk: "0.4", swingMaxAsk: "0.85", swingMinEdge: "0.03", swingBuySlip: "0.02" } };
export const STRATEGY_HELP = 'Your auto trading has two approaches. FAVORITES (your hunt plan): buys likely winners (e.g. 80–90¢) a few minutes before close and holds or stops out on your rules. SWING: on BTC/ETH/SOL/XRP/DOGE/BNB 15-minute markets, buys a 50–59¢ side when the live coin price says it is worth 5¢+ more (the edge must hold 60 s), sells when Kalshi catches up or 2 min before close; no stop-loss, 10% of the account per bet, 40% max in play, an AI check every 15 min can pause it for 15 min (pretend trades meanwhile). WIDE SWING: the same swing with wider entry: any 40–85¢ side worth 3¢+ more, paying up to 2¢ over the ask to get filled (more trades, backtested best on the real Kalshi lines). Pick favorites, swing, wide, both, or off. Turning the hunt plan on/off only controls FAVORITES.';
export function strategyState(book, opts = {}) {
  const home = memberHome(book, opts.root ? { root: opts.root } : {}), { trader } = memberKalshi(book, opts);
  let plan = {}; try { plan = readPlan(home); } catch {}
  let R = {}; try { R = trader.rules(); } catch {}
  let sw = {}; try { sw = JSON.parse(readFileSync(join(home, ".local/state/kalshi-swing/kalshi-swing.json"), "utf8")); } catch {}
  const favorites = plan.on !== false && Object.keys(plan).length > 0, swing = R.swing === true;
  const hist = (sw.history ?? []).slice(-20), green = hist.filter((h) => h.cents > 0).length, paused = (sw.supervisor?.pauseUntil ?? 0) > Date.now();
  const wide = swing && Number(R.swingMinAsk) === 0.4 && Number(R.swingMaxAsk) === 0.85;
  return { running: favorites && swing ? "both" : favorites ? "favorites" : swing ? (wide ? "wide" : "swing") : "off", setup: swing ? { prices: [R.swingMinAsk, R.swingMaxAsk], minEdge: R.swingMinEdge ?? 0.05, buyLeniency: R.swingBuySlip ?? 0 } : null, favorites: { on: favorites },
    swing: { on: swing, paperOnly: R.swingPaper === true, paused, perBetPct: R.swingTradePct ?? null, prices: [R.swingMinAsk ?? null, R.swingMaxAsk ?? null],
      trades: sw.stats?.trades ?? 0, pnlUSD: sw.stats?.pnl ?? 0, last20: hist.length ? `${green} of ${hist.length} green` : "none yet", lastCheck: sw.supervisor?.lastVerdict ?? null, open: Object.keys(sw.open ?? {}) },
    help: STRATEGY_HELP };
}
export async function setStrategy(book, strategy, opts = {}) {
  const want = String(strategy ?? "").toLowerCase().trim();
  if (!["favorites", "swing", "wide", "both", "off"].includes(want)) return "Pick favorites, swing, wide, both or off.";
  const home = memberHome(book, opts.root ? { root: opts.root } : {});
  writePlan(home, { on: want === "favorites" || want === "both" });
  const sw = want === "swing" || want === "wide" || want === "both";
  if (sw) { const { trader } = memberKalshi(book, opts), R = trader.rules(); // first-time swing gets the owner's tested settings
    const base = { swingExit: "fair", swingMinAsk: "0.5", swingMaxAsk: "0.59", swingEnterMin: "5", swingEnterMax: "14", swingCheap: "false", swingCoins: "BTC,ETH,SOL,XRP,DOGE,BNB", swingTradePct: "10" };
    for (const [k, v] of Object.entries(base)) if (R[k] == null) await cli(book, ["set", k, v, "--owner", "--by=" + book], opts);
    // Switching between the two swing setups sets their four entry numbers (exits and protections stay the same).
    const pick = want === "wide" ? SWING_SETUPS.wide : want === "swing" ? SWING_SETUPS.swing : null;
    if (pick) for (const [k, v] of Object.entries(pick)) if (String(R[k]) !== v) await cli(book, ["set", k, v, "--owner", "--by=" + book], opts); }
  await cli(book, ["set", "swing", String(sw), "--owner", "--by=" + book], opts);
  return JSON.stringify(strategyState(book, opts), null, 1);
}

export function memberKalshiTools(book, opts = {}) {
  memberHome(book, opts.root ? { root: opts.root } : {});
  const s = (props = {}, req = []) => ({ type: "object", properties: props, required: req });
  const defs = [
    { name: "my_kalshi", description: "YOUR own Kalshi account (real money, your key, separate from everyone else's): connection, cash, positions. what = status|account|positions|history.", parameters: s({ what: { type: "string" } }) },
    { name: "my_kalshi_games", description: "List open Kalshi game markets you can trade, with live prices, real start times, and the live score for games in progress (state live|upcoming; finished games are left out). sport = nba|nfl|nhl|mlb|ncaaf|ncaamb|soccer (default: all of them). live=true for in-progress games only. Use this instead of asking for links.", parameters: s({ sport: { type: "string" }, live: { type: "boolean" } }) },
    { name: "my_kalshi_market", description: "Prices and status of one Kalshi market by ticker.", parameters: s({ ticker: { type: "string" } }, ["ticker"]) },
    { name: "my_kalshi_buy", description: "Buy in YOUR Kalshi. price = that side's price in dollars (0-1). Without confirm it only previews; confirm:true sends a real order inside YOUR rules. prob = your own win chance (0-1), why = reasons.", parameters: s({ ticker: { type: "string" }, side: { type: "string", enum: ["yes", "no"] }, count: { type: "number" }, price: { type: "number" }, prob: { type: "number" }, why: { type: "string" }, confirm: { type: "boolean" } }, ["ticker", "side", "count", "price"]) },
    { name: "my_kalshi_sell", description: "Sell (reduce only) in YOUR Kalshi. Without confirm it previews; confirm:true sends.", parameters: s({ ticker: { type: "string" }, side: { type: "string", enum: ["yes", "no"] }, count: { type: "number" }, price: { type: "number" }, confirm: { type: "boolean" } }, ["ticker", "side", "count", "price"]) },
    { name: "my_kalshi_cancel", description: "Cancel one of YOUR resting Kalshi orders.", parameters: s({ orderId: { type: "string" }, ticker: { type: "string" } }, ["orderId", "ticker"]) },
    { name: "my_kalshi_rules", description: "YOUR Kalshi rules: caps, approval, stop switch. New accounts start unapproved with small caps until you approve your own numbers.", parameters: s() },
    { name: "my_kalshi_set_rule", description: "Change one of YOUR Kalshi rules (only with numbers you gave). e.g. approved true, maxOrderUSD 10, maxDayUSD 25, maxWeekUSD 100, maxTotalPct 40, stopLossPct 35, takeProfitPct 60, agentsAct true, preReview none. null = no cap.", parameters: s({ key: { type: "string" }, value: { type: "string" } }, ["key", "value"]) },
    { name: "my_kalshi_presets", description: "Shared Kalshi rule presets anyone here published (name, who, rules).", parameters: s() },
    { name: "my_kalshi_preset", description: "action save = publish YOUR current rules as preset NAME; apply = copy preset NAME into YOUR rules (never approves trading); delete = remove your own preset.", parameters: s({ action: { type: "string", enum: ["save", "apply", "delete"] }, name: { type: "string" } }, ["action", "name"]) },
    { name: "my_kalshi_splits", description: "Run 2-6 rule sets side by side on YOUR Kalshi, each on a % share, e.g. 'safe:60:Safe,wild:40:Wild' (name:pct:preset). 'off' removes splits. Orders then take sleeve=NAME (default first split).", parameters: s({ splits: { type: "string" } }, ["splits"]) },
    { name: "my_strategy", description: "Which auto approach is running on YOUR Kalshi (favorites, swing, both or off), how the swing is doing, and how both work. Check this before changing anything. " + STRATEGY_HELP, parameters: s() },
    { name: "my_strategy_set", description: "Switch YOUR auto approach: favorites | swing | wide (wider swing) | both | off. Use this (not my_hunt_plan_set on) when the member asks to start, stop or switch approaches.", parameters: s({ strategy: { type: "string", enum: ["favorites", "swing", "wide", "both", "off"] } }, ["strategy"]) },
    { name: "my_hunt_plan", description: "YOUR FAVORITES approach's plan (the hunt plan; the separate SWING approach is in my_strategy) (the hunter follows it every run; you and your Claude manage it). " + PLAN_HELP, parameters: s() },
    { name: "my_hunt_plan_set", description: "Change YOUR FAVORITES hunt plan (to start, stop or switch approaches use my_strategy_set instead): pass only the keys to change (null clears one = no hunter limit). playbook = the strategy in your words. Model is always the lightest one for members.", parameters: s({ on: { type: "boolean" }, everyMin: { type: "number" }, maxRunsPerDay: { type: "number" }, maxPicks: { type: "number" }, minEdge: { type: "number" }, maxPerBetUSD: { type: "number" }, maxPerRunUSD: { type: "number" }, hours: { type: "number" }, minVolume: { type: "number" }, minPrice: { type: "number" }, maxPrice: { type: "number" }, parlays: { type: "boolean" }, minCloseMin: { type: "number" }, maxCloseMin: { type: "number" }, onlySports: { type: "array", items: { type: "string" } }, mode: { type: "string", enum: ["rule", "ai"] }, sleeve: { type: "string" }, excludeSports: { type: "array", items: { type: "string" } }, lanes: { type: "array", items: { type: "object" } }, slipCents: { type: "number" }, playbook: { type: "string" } }) },
    { name: "my_risk_profile", description: "YOUR saved risk profiles (low | medium | high) for the crypto favorites hunter. action list = the three with the one in use; use NAME = switch the hunt plan to that profile (keeps your on/off, floor and blocked tickers); set NAME + plan = save your own numbers into that profile. When asked to show them, reply with a kit view: one card per profile with its numbers, the active one marked, and kit.ask([\"Use low profile\",\"Use medium profile\",\"Use high profile\"]) as the toggles.", parameters: s({ action: { type: "string", enum: ["list", "use", "set"] }, name: { type: "string", enum: ["low", "medium", "high"] }, plan: { type: "object" } }, ["action"]) },
    { name: "my_kalshi_stop", description: "Stop new orders in YOUR Kalshi (stop=true) or resume them (stop=false).", parameters: s({ stop: { type: "boolean" } }, ["stop"]) },
  ];
  const fns = {
    my_kalshi: ({ what = "status" } = {}) => cli(book, [["status", "account", "positions", "history"].includes(what) ? what : "status"], opts),
    my_kalshi_games: ({ sport, live } = {}) => listGames(sport, { ...opts, live: live === true || live === "true" }),
    my_kalshi_market: ({ ticker }) => cli(book, ["market", String(ticker)], opts),
    my_kalshi_buy: ({ ticker, side, count, price, prob, why, confirm, sleeve }) => cli(book, ["buy", String(ticker), String(side), String(count), String(price), "--by=member", ...(sleeve ? ["--sleeve=" + String(sleeve)] : []),
      ...(prob != null ? ["--prob=" + Number(prob)] : []), ...(why ? ["--why=" + String(why).slice(0, 600)] : []), ...(confirm === true ? ["--confirm"] : [])], opts),
    my_kalshi_sell: ({ ticker, side, count, price, confirm }) => cli(book, ["sell", String(ticker), String(side), String(count), String(price), "--owner", "--by=member", ...(confirm === true ? ["--confirm"] : [])], opts),
    my_kalshi_cancel: ({ orderId, ticker }) => cli(book, ["cancel", String(orderId), String(ticker), "--by=member"], opts),
    my_kalshi_rules: () => cli(book, ["rules"], opts),
    my_kalshi_set_rule: ({ key, value }) => cli(book, ["set", String(key), String(value), "--owner", "--by=member"], opts),
    my_kalshi_presets: () => cli(book, ["presets"], opts),
    my_kalshi_preset: ({ action, name }) => cli(book, ["preset", String(action), String(name), "--owner", "--by=" + book], opts),
    my_kalshi_splits: ({ splits }) => cli(book, ["splits", String(splits).replace(/\s+/g, ""), "--owner", "--by=" + book], opts),
    my_strategy: () => JSON.stringify(strategyState(book, opts), null, 1),
    my_strategy_set: ({ strategy }) => setStrategy(book, strategy, opts),
    my_hunt_plan: () => JSON.stringify(readPlan(memberHome(book, opts.root ? { root: opts.root } : {})), null, 1),
    my_hunt_plan_set: (patch = {}) => { const { model, ...rest } = patch ?? {}; void model; return JSON.stringify(writePlan(memberHome(book, opts.root ? { root: opts.root } : {}), rest), null, 1); },
    my_risk_profile: (a = {}) => JSON.stringify(riskProfile(memberHome(book, opts.root ? { root: opts.root } : {}), a), null, 1),
    my_kalshi_stop: ({ stop }) => cli(book, [stop === false ? "resume" : "stop"], opts),
  };
  return { defs: defs.map((f) => ({ type: "function", function: f })), names: Object.keys(fns), async call(name, args) { const fn = fns[name]; if (!fn) return `Unknown tool ${name}.`; const a = typeof args === "string" ? JSON.parse(args || "{}") : args ?? {}; return fn(a); } };
}

// Risk profiles (Gabe, Dec 30, owner-approved): three saved crypto-favorites setups the member flips between with one tap.
export const RISK_PROFILES = {
  low: { minPrice: 0.8, maxPrice: 0.9, minCloseMin: 1, maxCloseMin: 3, maxPerBetUSD: 2, maxPicks: 1, minEdge: 0.05, dayLossPct: 10, maxOpenPct: 20 },
  medium: { minPrice: 0.75, maxPrice: 0.9, minCloseMin: 1, maxCloseMin: 3, maxPerBetUSD: 3, maxPicks: 2, minEdge: 0.03, dayLossPct: 15, maxOpenPct: 30 },
  high: { minPrice: 0.75, maxPrice: 0.95, minCloseMin: 1, maxCloseMin: 3, maxPerBetUSD: 5, maxPicks: 2, minEdge: 0, dayLossPct: 25, maxOpenPct: 50 },
};
const profileFile = (home) => join(home, ".local/share/kalshi-bot/risk-profiles.json");
export function riskProfile(home, { action = "list", name, plan } = {}) {
  let saved = {}; try { saved = JSON.parse(readFileSync(profileFile(home), "utf8")); } catch {}
  const all = { ...RISK_PROFILES, ...(saved.profiles ?? {}) };
  const cur = readPlan(home);
  if (action === "list") return { active: cur.profile ?? null, profiles: all };
  if (!all[name]) return { error: "Pick low, medium or high." };
  if (action === "set") {
    const keep = ["minPrice", "maxPrice", "minCloseMin", "maxCloseMin", "maxPerBetUSD", "maxPicks", "minEdge", "dayLossPct", "maxOpenPct"];
    const next = { ...all[name] }; for (const k of keep) if (plan && typeof plan[k] === "number") next[k] = plan[k];
    saved.profiles = { ...(saved.profiles ?? {}), [name]: next };
    mkdirSync(dirname(profileFile(home)), { recursive: true }); writeFileSync(profileFile(home), JSON.stringify(saved, null, 1));
    return { saved: name, profile: next, active: cur.profile ?? null };
  }
  const p = all[name], { maxPicks, minEdge, dayLossPct, ...lane } = p;
  const written = writePlan(home, { mode: "rule", maxPicks, minEdge, dayLossPct, profile: name,
    lanes: [{ name: name + " crypto", sleeve: "crypto", onlySports: ["CRYPTO"], on: true, ...lane }] });
  return { using: name, profile: p, on: written.on ?? cur.on ?? false };
}
