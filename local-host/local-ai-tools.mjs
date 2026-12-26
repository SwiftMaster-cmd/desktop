// Tools for the owner's Local AI (a small model on the shared GPU PC). Every tool runs HERE on the laptop; only its
// text result travels to the model. Reading is free; the one write tool hands a task to the overnight queue, where
// Claude/Codex build it through the staged flow with tests — so the small model can ask for anything but break nothing.
// Never exposed: the Vault, secrets, shell, deleting, money transfers. Trading only through the guarded CLIs:
// Webull/Alpaca PAPER (fake money), Alpaca buys (real money, owner's guard) and Kalshi orders (real money, owner granted full access 2026-12-13;
// ~/.local/bin/kalshi guard: cash, preview unless confirm, stop switch). No live Alpaca sells. Members never get owner tools.
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve, relative, isAbsolute, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { readLive, watchTicker } from "./kalshi/live.mjs";
import { memberKalshiTools, runMemberKalshiCommand, memberHome } from "./member-kalshi.mjs";
import { mkdirSync, appendFileSync } from "node:fs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = homedir();
const DENY = /(^|\/)(\.env|\.dev\.vars|node_modules|\.git)(\/|$)|secret|vault|token|credential|\.pem$|\.key$/i;
const clip = (s, n = 6000) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters cut)` : s; };

function run(cmd, args, { cwd = REPO, timeout = 20_000 } = {}) {
  return new Promise((ok) => {
    let out = "", err = "";
    const p = spawn(cmd, args, { cwd, env: { ...process.env, LOCAL_AI_TOOL: "1" } });
    const t = setTimeout(() => p.kill("SIGKILL"), timeout);
    p.stdout.on("data", (c) => { out += c; if (out.length > 200_000) p.kill("SIGKILL"); });
    p.stderr.on("data", (c) => { err += c; });
    p.on("close", (code) => { clearTimeout(t); ok({ code, out, err }); });
    p.on("error", (e) => { clearTimeout(t); ok({ code: -1, out: "", err: e.message }); });
  });
}

export const TOOL_DEFS = [
  { name: "kalshi_status", description: "Read whether the owner's private Kalshi account connection is available, fresh and verified read-only. Does not trade, fund, cancel or change settings.", parameters: { type: "object", properties: { mode: { type: "string", enum: ["live", "demo"] } }, additionalProperties: false } },
  { name: "kalshi_account", description: "Read the owner's Kalshi account balance, positions and bounded historical activity for accounting. Read-only; no betting recommendations or trade execution. Check coverage and timestamps before treating results as complete or current.", parameters: { type: "object", properties: { mode: { type: "string", enum: ["live", "demo"] } }, additionalProperties: false } },
  { name: "kalshi_live", description: "What is happening in the owner's Kalshi account right now (updated every 3 seconds while anything is in play): cash, positions with live bid/ask, resting orders and the latest events (fills, cancels, price moves, closing soon).", parameters: { type: "object", properties: {} } },
  { name: "kalshi_watch", description: "Watch a Kalshi market live for some minutes (0 = stop watching), so its price moves show up in kalshi_live. Up to 6 markets.", parameters: { type: "object", properties: { ticker: { type: "string" }, minutes: { type: "number" } }, required: ["ticker"] } },
  { name: "kalshi_market", description: "Read one Kalshi market by ticker: title, status, YES/NO bid and ask in dollars, close time, price grid. Uses the owner's connection.", parameters: { type: "object", properties: { ticker: { type: "string" } }, required: ["ticker"] } },
  { name: "kalshi_buy", description: "Buy YES or NO contracts in the owner's REAL Kalshi account (real money). price = that side's price in dollars (0-1, e.g. 0.42); it is a limit price. Without confirm=true this only previews (cost, fee, checks). Stake per market is capped by the odds you buy at (longshot <35¢, toss-up 35–65¢, favorite >65¢; see kalshi_rules caps) — size count to fit. The guard refuses if cash is short, the market isn't active or the price is off-grid. rest=true leaves an unfilled remainder resting (good-till-canceled); otherwise unfilled contracts are canceled. Preview first and tell the owner the cost before confirming.", parameters: { type: "object", properties: { ticker: { type: "string" }, outcome: { type: "string", enum: ["yes", "no"] }, count: { type: "number" }, price: { type: "number" }, prob: { type: "number", description: "Your own chance (0-1) this side wins, from research — not the market price" }, why: { type: "string", description: "Who/what this is, recent form or history, and why the price is wrong" }, legs: { type: "array", items: { type: "number" }, description: "Parlays only: your chance for each leg, in order" }, confirm: { type: "boolean" }, rest: { type: "boolean" } }, required: ["ticker", "outcome", "count", "price", "prob", "why"] } },
  { name: "kalshi_sell", description: "Sell YES or NO contracts the owner holds in REAL Kalshi (reduce-only, immediate-or-cancel). price = minimum price per contract in dollars. Without confirm=true this only previews.", parameters: { type: "object", properties: { ticker: { type: "string" }, outcome: { type: "string", enum: ["yes", "no"] }, count: { type: "number" }, price: { type: "number" }, confirm: { type: "boolean" } }, required: ["ticker", "outcome", "count", "price"] } },
  { name: "kalshi_cancel", description: "Cancel a resting Kalshi order by order id and market ticker.", parameters: { type: "object", properties: { orderId: { type: "string" }, ticker: { type: "string" } }, required: ["orderId", "ticker"] } },
  { name: "kalshi_rules", description: "Kalshi trading guard status: approved, stopped, caps (null = none), today's and this week's spend, recent orders.", parameters: { type: "object", properties: {} } },
  { name: "kalshi_stop", description: "Stop all new Kalshi orders immediately (stop=true) or resume (stop=false). Cancels still work while stopped.", parameters: { type: "object", properties: { stop: { type: "boolean" } }, required: ["stop"] } },
  { name: "health_today", description: "Last night's sleep (score, hours, stages, HRV) and today's ring data for the owner.", parameters: { type: "object", properties: {} } },
  { name: "email_triage", description: "Scan the owner's personal Gmail inbox for recent bills, bank/investing alerts, receipts, orders, and security alerts (read-only).", parameters: { type: "object", properties: { days: { type: "integer", description: "Lookback days, 1-60 (default 14)" }, limit: { type: "integer", description: "Max emails to scan, 1-50 (default 40)" } } } },
  { name: "email_inbox", description: "List the owner's newest Gmail inbox messages (date, from, subject, category; read-only).", parameters: { type: "object", properties: { limit: { type: "integer", description: "How many, 1-50 (default 15)" }, unread: { type: "boolean" } } } },
  { name: "email_search", description: "Search the owner's personal Gmail inbox by sender, subject, or keyword (read-only).", parameters: { type: "object", properties: { query: { type: "string" }, days: { type: "integer" }, limit: { type: "integer" } }, required: ["query"] } },
  { name: "email_read", description: "Read one email's full plain-text body and attachment names by its numeric uid (from email_inbox/email_search/email_triage).", parameters: { type: "object", properties: { uid: { type: "string" } }, required: ["uid"] } },
  { name: "week_overview", description: "The owner's last 7 days: sleep minutes and score, steps, resting heart rate, calories, recovery, plus logged spending totals.", parameters: { type: "object", properties: {} } },
  { name: "alpaca_status", description: "The owner's Alpaca stock account: cash, value, positions, rules and this week's spending caps. Read-only.", parameters: { type: "object", properties: {} } },
  { name: "alpaca_paper_status", description: "The owner's own book in the shared Alpaca PAPER account (fake money), limits, holdings and pending money moves. Never uses live credentials.", parameters: { type: "object", properties: {} } },
  { name: "alpaca_paper_buy", description: "Buy with fake money in the owner's Alpaca PAPER account, only when explicitly requested. Saved paper rules, cash and market-hours checks still apply. Supply a unique requestId; reuse exactly that ID for a retry, never invent a new ID after an unconfirmed result. dryRun previews without placing an order.", parameters: { type: "object", properties: { symbol: { type: "string" }, usd: { type: "number" }, requestId: { type: "string" }, dryRun: { type: "boolean" } }, required: ["symbol", "usd", "requestId"] } },
  { name: "alpaca_paper_sell", description: "Sell held shares in the owner's Alpaca PAPER account (fake money), only for an explicit owner request. quantity is a positive share count or 'all'. Supply a stable requestId and reuse it on retries. dryRun previews without placing an order. Cannot sell in the live account.", parameters: { type: "object", properties: { symbol: { type: "string" }, quantity: { anyOf: [{ type: "number" }, { type: "string", enum: ["all"] }] }, requestId: { type: "string" }, dryRun: { type: "boolean" } }, required: ["symbol", "quantity", "requestId"] } },
  { name: "alpaca_paper_request_money_move", description: "Request adding (+) or removing (-) fake money in the owner's or Gabe's Alpaca paper book. This moves no real money and grants no approval: both the owner and Gabe must personally type approve P-xxxxxx within ten minutes. Supply a stable requestId and reuse it on retries.", parameters: { type: "object", properties: { book: { type: "string", enum: ["owner", "gabe"] }, amount: { type: "number" }, note: { type: "string" }, requestId: { type: "string" } }, required: ["book", "amount", "requestId"] } },
  { name: "alpaca_paper_set_my_limits", description: "Set the OWNER's own Alpaca paper book limits: allowed symbols (null = any US stock), per-order/day/week buy caps (null = no cap) and whether selling is allowed. Cannot change Gabe's limits.", parameters: { type: "object", properties: { allowedSymbols: { type: ["array", "null"], items: { type: "string" } }, maxOrderUSD: { type: ["number", "null"] }, maxDayUSD: { type: ["number", "null"] }, maxWeekUSD: { type: ["number", "null"] }, allowSales: { type: "boolean" } }, required: ["allowedSymbols", "maxOrderUSD", "maxDayUSD", "maxWeekUSD", "allowSales"] } },
  { name: "alpaca_paper_set_my_auto", description: "Auto trading rules for the OWNER's own Alpaca paper book (fake money; replaces the whole list; up to 5). Kinds: daily = buy usd of symbol on chosen weekdays (default mon-fri); dip = buy usd when the price is dropPct% under the book's average cost (or under the price when the rule was set); takeProfit = sell all of symbol when it is gainPct% above average cost; stopLoss = sell all when it is lossPct% below average cost; cycle = buy usd, sell all at +gainPct or -lossPct, then buy again (up to maxTradesPerDay, default 10), stopping for good once total realized gain reaches targetPct% of usd. agent = the AI manager (no symbol): plan is the person's strategy in their own words (10-600 chars); every everyMinutes (15-240, default 60) while a session is open, an AI looks at the book, decides and trades on its own inside the book's cash and limits, and writes a journal line the person sees in chat. One per book. To change one rule, read the current rules with the book status first and send the whole list back. At most one order per rule per trading day (cycle: up to maxTradesPerDay), checked every 15 minutes in market hours, always inside the book's cash and limits. enabled=false pauses everything.", parameters: { type: "object", properties: { enabled: { type: "boolean" }, rules: { type: "array", maxItems: 5, items: { type: "object", properties: { id: { type: "string" }, kind: { type: "string", enum: ["daily", "dip", "takeProfit", "stopLoss", "cycle", "agent"] }, symbol: { type: "string" }, usd: { type: "number" }, days: { type: "array", items: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri"] } }, dropPct: { type: "number" }, gainPct: { type: "number" }, lossPct: { type: "number" }, targetPct: { type: "number" }, maxTradesPerDay: { type: "integer" }, plan: { type: "string" }, everyMinutes: { type: "integer" } }, required: ["kind"] } } }, required: ["enabled", "rules"] } },
  { name: "overnight_queue", description: "The list of Desktop app tasks queued for the overnight builders, with status and results.", parameters: { type: "object", properties: {} } },
  { name: "usage_digest", description: "How the owner used the Desktop app this week: most used buttons and screens, never-used tools, errors, failed views, slow replies.", parameters: { type: "object", properties: {} } },
  { name: "local_ai_stats", description: "Speed, uptime and GPU share of this Local AI over the last 7 days.", parameters: { type: "object", properties: {} } },
  { name: "recent_changes", description: "Recent changes (commits) to the Desktop app's code.", parameters: { type: "object", properties: { count: { type: "integer", description: "How many, 1-30" } } } },
  { name: "search_code", description: "Search the Desktop app's source code for text. Returns matching lines with file paths.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "read_code", description: "Read part of one Desktop app source file (path relative to the repo, as returned by search_code).", parameters: { type: "object", properties: { path: { type: "string" }, start: { type: "integer" }, count: { type: "integer" } }, required: ["path"] } },
  { name: "webull_paper_status", description: "The owner's book in the shared Webull PAPER account (fake money): cash, positions, profit/loss, rules, pending money transfers.", parameters: { type: "object", properties: {} } },
  { name: "stock_quote", description: "Latest price and today's change for a US stock or ETF symbol.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
  { name: "webull_paper_buy", description: "Buy a US stock/ETF in the Webull PAPER account (fake money) for a dollar amount. Market hours only; cash account; max $5000 per order.", parameters: { type: "object", properties: { symbol: { type: "string" }, usd: { type: "number" } }, required: ["symbol", "usd"] } },
  { name: "webull_paper_sell", description: "Sell shares in the Webull PAPER account (fake money). quantity is a number or \"all\".", parameters: { type: "object", properties: { symbol: { type: "string" }, quantity: { type: "string" } }, required: ["symbol", "quantity"] } },
  { name: "alpaca_buy", description: "Ask to buy in the owner's REAL Alpaca account (real money) for a dollar amount. A guard enforces the owner's approved symbols (VTI/VOO), caps ($50 order/day, $100 week), settled cash and market hours, and refuses everything until the owner approves the rules. Only use when the owner explicitly asks to buy real shares.", parameters: { type: "object", properties: { symbol: { type: "string" }, usd: { type: "number" } }, required: ["symbol", "usd"] } },
  { name: "queue_for_overnight", description: "Ask the overnight builders (Claude/Codex) to change or fix something in the Desktop app. They build and test it tonight. Use this for ANY change instead of trying to change things yourself. Describe the problem and what the owner wants, in plain words.", parameters: { type: "object", properties: { task: { type: "string" } }, required: ["task"] } },
].map((f) => ({ type: "function", function: f }));

const KALSHI = join(homedir(), ".local/bin/kalshi");
const ktick = (t) => { const v = String(t ?? "").trim(); if (!/^[A-Z0-9][A-Z0-9._-]{0,99}$/i.test(v)) throw new Error(`"${t}" isn't a Kalshi ticker.`); return v; };
const kOrder = (action, { ticker, outcome, count, price, confirm, rest, prob, why, legs, ...extra } = {}) => {
  if (Object.keys(extra).length) throw new Error("Unexpected order fields: " + Object.keys(extra).join(", "));
  if (!["yes", "no"].includes(outcome)) throw new Error("outcome must be yes or no.");
  const n = Number(count), p = Number(price);
  if (!Number.isFinite(n) || n <= 0) throw new Error("count must be a positive number of contracts.");
  if (!Number.isFinite(p) || p <= 0 || p >= 1) throw new Error("price is dollars between 0 and 1.");
  if (confirm !== undefined && typeof confirm !== "boolean" || rest !== undefined && typeof rest !== "boolean") throw new Error("confirm/rest must be true or false.");
  // The owner granted their own Local AI full Kalshi access, so it acts with owner authority (sells, resting orders).
  return [action, ktick(ticker), outcome, String(n), String(p), "--owner", "--by=local-ai", ...(prob !== undefined ? ["--prob=" + Number(prob)] : []), ...(typeof why === "string" ? ["--why=" + why.replace(/[\r\n]+/g, " ").slice(0, 500)] : []), ...(Array.isArray(legs) ? ["--legs=" + legs.map(Number).join(",")] : []), ...(rest ? ["--rest"] : []), ...(confirm ? ["--confirm"] : [])];
};
// Trading helpers: symbols are validated before they reach a command line; results come back as parsed JSON or the error text.
const sym = (s) => { const v = String(s ?? "").trim().toUpperCase(); if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(v)) throw new Error(`"${s}" isn't a stock symbol.`); return v; };
const parsed = (r) => { if (r.code !== 0) throw new Error(clip(r.err || r.out, 400)); try { return JSON.parse(r.out); } catch { return clip(r.out, 2000); } };
const paperRequest = (id, dryRun) => {
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id)) throw new Error("Supply a stable requestId; reuse it when retrying the same paper order.");
  if (dryRun !== undefined && typeof dryRun !== "boolean") throw new Error("dryRun must be true or false.");
  return ["--paper", `--request-id=${id}`, ...(dryRun ? ["--dry"] : [])];
};
const paperNumber = (value, label) => { if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`${label} must be a positive number.`); return String(value); };
const paperMove = value => {
  if (typeof value !== "number" || !Number.isFinite(value) || value === 0 || !Number.isSafeInteger(Math.round(value * 100)) || Math.abs(value * 100 - Math.round(value * 100)) > 1e-7) throw new Error("Money move must be a nonzero amount in dollars and cents.");
  return String(value);
};
const paperLimits = ({ allowedSymbols, maxOrderUSD, maxDayUSD, maxWeekUSD, allowSales } = {}) => {
  if ((allowedSymbols !== null && (!Array.isArray(allowedSymbols) || !allowedSymbols.length || allowedSymbols.length > 100)) || typeof allowSales !== "boolean") throw new Error("Choose allowed symbols (or null for any), all three limits and whether sales are allowed.");
  const symbols = allowedSymbols === null ? null : [...new Set(allowedSymbols.map(sym))];
  for (const cap of [maxOrderUSD, maxDayUSD, maxWeekUSD]) if (cap !== null && (typeof cap !== "number" || !Number.isFinite(cap) || cap <= 0 || !Number.isSafeInteger(Math.round(cap * 100)) || Math.abs(cap * 100 - Math.round(cap * 100)) > 1e-7)) throw new Error("Each limit must be a positive dollar-and-cent amount or null for no cap.");
  return { allowedSymbols: symbols, maxOrderUSD, maxDayUSD, maxWeekUSD, allowSales };
};
const paperResult = (result) => {
  // Preserve the guarded engine's blocked/unknown receipt so a retry can retain its identity.
  let data; try { data = JSON.parse(result.out); } catch {}
  if (data && typeof data === "object" && data.mode !== undefined && data.mode !== "paper") throw new Error("The Alpaca response did not match paper mode.");
  if (data && typeof data === "object" && typeof data.ok === "boolean") {
    return { ...data, mode: "paper" };
  }
  return parsed(result);
};

export function createLocalAiTools({ dataDir, base = "http://127.0.0.1:3000", fetchImpl = fetch, runImpl = run, maxQueuedPerDay = 3 } = {}) {
  const get = async (path, timeout = 10_000) => { const r = await fetchImpl(base + path, { signal: AbortSignal.timeout(timeout) }); if (!r.ok) throw new Error(`${path} answered ${r.status}`); return r.json(); };
  const kalshiMode = (args = {}) => {
    if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(k => k !== "mode") || args.mode !== undefined && !["live", "demo"].includes(args.mode)) throw new Error("Choose live or demo for the read-only Kalshi account.");
    return args.mode ?? "live";
  };
  const day = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const tools = {
    async kalshi_status(args = {}) { return get("/local/kalshi/api/status?mode=" + kalshiMode(args), 60_000); },
    async kalshi_live() { const o = readLive(dataDir ?? "", { maxAgeMs: 120_000 }); return o ? o.digest + (o.events?.length ? "\nEvents: " + o.events.slice(-10).map((e) => e.at.slice(11, 19) + " " + e.text).join(" | ") : "") : "Kalshi live watch is idle: no positions, resting orders, recent orders or watched markets."; },
    async kalshi_watch({ ticker, minutes = 120 } = {}) { if (!dataDir) throw new Error("No data folder."); return watchTicker(dataDir, ktick(ticker), minutes); },
    async kalshi_market({ ticker } = {}) { return parsed(await runImpl(KALSHI, ["market", ktick(ticker)])); },
    async kalshi_buy(a = {}) { return parsed(await runImpl(KALSHI, kOrder("buy", a), { timeout: 150_000 })); }, // risky buys wait for a second-opinion review
    async kalshi_sell(a = {}) { if (a.rest) throw new Error("Sells are immediate-or-cancel only."); return parsed(await runImpl(KALSHI, kOrder("sell", a))); },
    async kalshi_cancel({ orderId, ticker } = {}) { if (!/^[A-Za-z0-9-]{1,64}$/.test(String(orderId ?? ""))) throw new Error("Invalid order id."); return parsed(await runImpl(KALSHI, ["cancel", orderId, ktick(ticker), "--by=local-ai"])); },
    async kalshi_rules() { return parsed(await runImpl(KALSHI, ["rules"])); },
    async kalshi_stop({ stop } = {}) { if (typeof stop !== "boolean") throw new Error("stop must be true or false."); return parsed(await runImpl(KALSHI, [stop ? "stop" : "resume"])); },
    async kalshi_account(args = {}) { return get("/local/kalshi/api/snapshot?mode=" + kalshiMode(args), 60_000); },
    async health_today() {
      const d = await get("/local/health/api/summary"), s = d.sleep ?? {};
      return { date: d.date, sleep: { score: s.score, asleepMin: s.asleepMin, inBedMin: s.inBedMin, stages: s.stages, hrv: s.hrv, tosses: s.toss, start: s.start && new Date(s.start * 1000).toISOString(), end: s.end && new Date(s.end * 1000).toISOString() }, ring: d.ring };
    },
    async email_triage({ days = 14, limit = 40 } = {}) {
      const d = Math.max(1, Math.min(60, Number(days) || 14)), l = Math.max(1, Math.min(50, Number(limit) || 40));
      return get(`/local/email/triage?days=${d}&limit=${l}`, 25_000);
    },
    async email_inbox({ limit = 15, unread = false } = {}) {
      const l = Math.max(1, Math.min(50, Number(limit) || 15));
      return get(`/local/email/inbox?limit=${l}${unread ? "&unread=1" : ""}`, 25_000);
    },
    async email_search({ query, days = 90, limit = 15 } = {}) {
      const q = String(query ?? "").trim(); if (!q) throw new Error("Provide a search query.");
      const d = Math.max(1, Math.min(365, Number(days) || 90)), l = Math.max(1, Math.min(40, Number(limit) || 15));
      return get(`/local/email/search?q=${encodeURIComponent(q)}&days=${d}&limit=${l}`, 25_000);
    },
    async email_read({ uid } = {}) {
      const id = String(uid ?? "").trim(); if (!/^\d+$/.test(id)) throw new Error("Provide a numeric email uid.");
      return get(`/local/email/message?uid=${id}`, 25_000);
    },
    async week_overview() {
      const d = await get("/local/health/api/week");
      return { days: (d.days ?? []).map(({ date, sleepMin, sleepScore, steps, restingHr, hrv, recovery, kcal, protein }) => ({ date, sleepMin, sleepScore, steps, restingHr, hrv, recovery, kcal, protein })), averages: d.mean, spending: d.spend, goals: d.goals };
    },
    async alpaca_status() {
      const r = await runImpl(join(HOME, ".local/bin/alpaca"), ["status"]);
      if (r.code !== 0) throw new Error("Alpaca status unavailable: " + clip(r.err, 200));
      return JSON.parse(r.out);
    },
    async alpaca_paper_status() { return paperResult(await runImpl(join(HOME, ".local/bin/alpaca"), ["book", "status", "owner", "--paper"])); },
    async alpaca_paper_buy({ symbol, usd, requestId, dryRun } = {}) {
      const flags = paperRequest(requestId, dryRun);
      return paperResult(await runImpl(join(HOME, ".local/bin/alpaca"), ["buy", sym(symbol), paperNumber(usd, "Buy amount"), "--book", "owner", ...flags]));
    },
    async alpaca_paper_sell({ symbol, quantity, requestId, dryRun } = {}) {
      const flags = paperRequest(requestId, dryRun), qty = quantity === "all" ? "all" : paperNumber(quantity, "Share quantity");
      return paperResult(await runImpl(join(HOME, ".local/bin/alpaca"), ["sell", sym(symbol), qty, "--book", "owner", "--owner", ...flags]));
    },
    async alpaca_paper_request_money_move({ book = "gabe", amount, note = "", requestId } = {}) {
      if (!["owner", "gabe"].includes(book)) throw new Error("Book must be owner or gabe.");
      const flags = paperRequest(requestId);
      return paperResult(await runImpl(join(HOME, ".local/bin/alpaca"), ["book", "transfer", book, paperMove(amount), "--by", "owner", "--note", String(note).slice(0, 100), ...flags]));
    },
    async alpaca_paper_set_my_auto({ enabled, rules } = {}) { return paperResult(await runImpl(join(HOME, ".local/bin/alpaca"), ["book", "auto", "owner", "--by", "owner", `--auto-json=${JSON.stringify({ enabled, rules })}`, "--paper"])); },
    async alpaca_paper_set_my_limits(input) { return paperResult(await runImpl(join(HOME, ".local/bin/alpaca"), ["book", "rules", "owner", "--by", "owner", `--rules-json=${JSON.stringify(paperLimits(input))}`, "--paper"])); },
    async overnight_queue() {
      const r = await runImpl(join(HOME, ".local/bin/overnight"), ["list"]);
      return clip(r.out || r.err, 5000);
    },
    async usage_digest() {
      const r = await runImpl(process.execPath, ["scripts/ux-digest.mjs", "--week", "--json"], { timeout: 60_000 });
      const d = JSON.parse(r.out);
      return { days: d.days?.length, sessions: d.sessions, taps: d.taps, mostUsed: d.elements?.most?.slice(0, 10), screens: d.screens?.slice(0, 8), neverUsed: d.neverUsed?.map((x) => x.name), errors: d.errorCount, newErrors: d.newErrors, rageTaps: d.rage?.slice(0, 5), deadTaps: d.dead?.slice(0, 5), chatTurns: d.turns?.count, kit: d.kit && { renders: d.kit.renders, failed: d.kit.renderFails, pieces: d.kit.pieces } };
    },
    async local_ai_stats() { return get("/local/ollama/stats?days=7"); },
    async recent_changes({ count = 10 } = {}) {
      const n = Math.max(1, Math.min(30, Number(count) || 10));
      return (await runImpl("git", ["log", "--no-merges", `-${n}`, "--date=short", "--pretty=format:%h %ad %s"])).out;
    },
    async search_code({ query } = {}) {
      const q = String(query ?? "").slice(0, 200); if (!q.trim()) throw new Error("Give some text to search for.");
      const r = await runImpl("git", ["grep", "-n", "-I", "-F", "--max-count=5", "-e", q, "--", ".", ":!*.lock", ":!package-lock.json"]);
      const lines = r.out.split("\n").filter((l) => l && !DENY.test(l.split(":")[0])).slice(0, 40).map((l) => l.slice(0, 220));
      return lines.length ? lines.join("\n") : "No matches.";
    },
    async read_code({ path: p, start = 1, count = 120 } = {}) {
      const rel = String(p ?? "").replace(/^\/+/, ""), full = resolve(REPO, rel), r = relative(REPO, full);
      if (!rel || r.startsWith("..") || isAbsolute(r) || DENY.test(r)) throw new Error("That file isn't readable from here.");
      const text = await readFile(full, "utf8"), all = text.split("\n");
      const s = Math.max(1, Number(start) || 1), n = Math.max(1, Math.min(200, Number(count) || 120));
      return `${r} lines ${s}-${Math.min(all.length, s + n - 1)} of ${all.length}\n` + all.slice(s - 1, s - 1 + n).map((l, i) => `${s + i}: ${l.slice(0, 300)}`).join("\n");
    },
    async webull_paper_status() { return parsed(await runImpl(join(HOME, ".local/bin/webull"), ["book", "status", "owner"])); },
    async stock_quote({ symbol } = {}) { return parsed(await runImpl(join(HOME, ".local/bin/webull"), ["quote", sym(symbol)])); },
    async webull_paper_buy({ symbol, usd } = {}) { return parsed(await runImpl(join(HOME, ".local/bin/webull"), ["buy", sym(symbol), String(Number(usd)), "--book", "owner"])); },
    async webull_paper_sell({ symbol, quantity } = {}) { const q = String(quantity).trim().toLowerCase() === "all" ? "all" : String(Number(quantity)); return parsed(await runImpl(join(HOME, ".local/bin/webull"), ["sell", sym(symbol), q, "--book", "owner"])); },
    async alpaca_buy({ symbol, usd } = {}) { return parsed(await runImpl(join(HOME, ".local/bin/alpaca"), ["buy", sym(symbol), String(Number(usd))])); },
    async queue_for_overnight({ task } = {}) {
      const t = String(task ?? "").replace(/\s+/g, " ").trim().slice(0, 1500);
      if (t.length < 15) throw new Error("Describe the change in a sentence or two.");
      const f = join(dataDir, "local-ai-queue.json"); let log = {};
      try { log = JSON.parse(await readFile(f, "utf8")); } catch {}
      const today = (log[day()] ??= []);
      if (today.length >= maxQueuedPerDay) throw new Error(`Already queued ${maxQueuedPerDay} tasks today; the owner can add more in a Claude chat.`);
      if (today.some((x) => x.toLowerCase() === t.toLowerCase())) return "Already queued today.";
      const r = await runImpl(join(HOME, ".local/bin/overnight"), ["add", `From the owner via Local AI: ${t}`]);
      if (r.code !== 0) throw new Error("The overnight queue didn't accept it: " + clip(r.err, 200));
      today.push(t); for (const k of Object.keys(log)) if (k < day()) delete log[k];
      await mkdir(dataDir, { recursive: true }); await writeFile(f, JSON.stringify(log), { mode: 0o600 });
      return r.out.trim() + " — it will be built and tested tonight; the 7am report says how it went.";
    },
  };
  async function call(name, args) {
    const fn = tools[name]; if (!fn) return `Unknown tool ${name}.`;
    try { const out = await fn(typeof args === "string" ? JSON.parse(args || "{}") : args ?? {}); return clip(typeof out === "string" ? out : JSON.stringify(out)); }
    catch (e) { return "Tool error: " + clip(e.message, 300); }
  }
  return { defs: TOOL_DEFS, call, names: Object.keys(tools) };
}

/** A member's tools: only their verified own books in shared PAPER accounts. Money moves can be requested here but
 *  only approved by each person typing the provider's exact approval code themselves (never by an AI). */
export function logAgentAction(book, { tool, args, out }, opts = {}) {
  const file = join(memberHome(book, opts.root ? { root: opts.root } : {}), ".local/state/agent-actions.jsonl");
  const text = String(out ?? ""), ok = !/^(Tool error|Kalshi:|Unknown tool)/.test(text) && !/"blocked":\s*\[\s*"/.test(text);
  const a = JSON.stringify(args ?? {}).replace(/-----BEGIN[\s\S]*?-----END[^"]*/g, "[redacted]").slice(0, 300);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), tool, args: a, ok, out: text.replace(/\s+/g, " ").slice(0, 240) }) + "\n", { mode: 0o600 });
}
export function bookTools(book, { runImpl = run, kalshi = true, kalshiOpts = {} } = {}) {
  const base = paperBookTools(book, { runImpl });
  if (!kalshi) return base;
  // The member's own Kalshi (their key, rules and log in their own folder) rides along with their books.
  const k = memberKalshiTools(book, kalshiOpts);
  // Every tool the member's AI uses is logged in their own folder, so the owner's member review can see how they manage (and what failed).
  const call = async (name, args) => {
    let out; try { out = await (k.names.includes(name) ? k.call(name, args) : base.call(name, args)); } catch (e) { out = "Tool error: " + String(e?.message ?? e); }
    // Real member sessions only: a stubbed runImpl or a test process must never write into a real member's log (Dec 24 fix).
    if (kalshiOpts.root || (runImpl === run && !process.env.NODE_TEST_CONTEXT)) try { logAgentAction(book, { tool: name, args, out }, kalshiOpts); } catch {}
    return out;
  };
  return { defs: [...base.defs, ...k.defs], names: [...base.names, ...k.names], call };
}
function paperBookTools(book, { runImpl = run } = {}) {
  if (!/^[a-z]{2,20}$/.test(book) || book === "owner") throw new Error("bad book");
  const W = join(HOME, ".local/bin/webull"), A = join(HOME, ".local/bin/alpaca");
  const defs = [
    { name: "my_book", description: "Your book in the shared Webull PAPER account (fake money): cash, positions, profit/loss, your rules, pending transfers.", parameters: { type: "object", properties: {} } },
    { name: "stock_quote", description: "Latest price for a US stock or ETF.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
    { name: "buy", description: "Buy a stock/ETF for a dollar amount from YOUR book (paper). Market hours only.", parameters: { type: "object", properties: { symbol: { type: "string" }, usd: { type: "number" } }, required: ["symbol", "usd"] } },
    { name: "sell", description: "Sell shares from YOUR book (paper). quantity = number or 'all'.", parameters: { type: "object", properties: { symbol: { type: "string" }, quantity: { type: "string" } }, required: ["symbol", "quantity"] } },
    { name: "request_money_move", description: "Ask to add (+) or remove (-) money from YOUR book. Both people must then type 'approve <code>' within 10 minutes.", parameters: { type: "object", properties: { amount: { type: "number" }, note: { type: "string" } }, required: ["amount"] } },
    { name: "alpaca_my_book", description: "YOUR own Alpaca PAPER book (fake money): allocated cash, equity, positions, limits and pending moves. The brokerage account belongs to the owner; this is your separate allocation. Never reads another person's book.", parameters: { type: "object", properties: {} } },
    { name: "alpaca_buy", description: "Buy from YOUR Alpaca PAPER book. You may trade your own allocated balance repeatedly within your chosen limits; no owner approval per trade. Supply a stable requestId and reuse it on retries. dryRun previews without placing an order.", parameters: { type: "object", properties: { symbol: { type: "string" }, usd: { type: "number" }, requestId: { type: "string" }, dryRun: { type: "boolean" } }, required: ["symbol", "usd", "requestId"] } },
    { name: "alpaca_sell", description: "Sell only YOUR allocated Alpaca PAPER shares, within your chosen limits. quantity is a positive number or 'all'. Supply a stable requestId and reuse it on retries. dryRun previews without placing an order.", parameters: { type: "object", properties: { symbol: { type: "string" }, quantity: { anyOf: [{ type: "number" }, { type: "string", enum: ["all"] }] }, requestId: { type: "string" }, dryRun: { type: "boolean" } }, required: ["symbol", "quantity", "requestId"] } },
    { name: "alpaca_request_money_move", description: "Request adding (+) or removing (-) an internal fake-money allocation in YOUR Alpaca paper book. No actual loan or bank deposit occurs. Both you and the owner must personally type approve P-xxxxxx within ten minutes; this tool cannot approve. Supply a stable requestId and reuse it on retries.", parameters: { type: "object", properties: { amount: { type: "number" }, note: { type: "string" }, requestId: { type: "string" } }, required: ["amount", "requestId"] } },
    { name: "alpaca_set_my_limits", description: "Set YOUR Alpaca paper book's own allowed symbols (null = any US stock), buy caps and sales choice. A null cap means no cap for that period; available allocated cash and covered shares are always enforced. Does not fund your book or approve money moves.", parameters: { type: "object", properties: { allowedSymbols: { type: ["array", "null"], items: { type: "string" } }, maxOrderUSD: { type: ["number", "null"] }, maxDayUSD: { type: ["number", "null"] }, maxWeekUSD: { type: ["number", "null"] }, allowSales: { type: "boolean" } }, required: ["allowedSymbols", "maxOrderUSD", "maxDayUSD", "maxWeekUSD", "allowSales"] } },
    { name: "alpaca_set_my_auto", description: "Auto trading rules for YOUR own Alpaca paper book (fake money; replaces the whole list; up to 5). Kinds: daily = buy usd of symbol on chosen weekdays (default mon-fri); dip = buy usd when the price is dropPct% under the book's average cost (or under the price when the rule was set); takeProfit = sell all of symbol when it is gainPct% above average cost; stopLoss = sell all when it is lossPct% below average cost; cycle = buy usd, sell all at +gainPct or -lossPct, then buy again (up to maxTradesPerDay, default 10), stopping for good once total realized gain reaches targetPct% of usd. agent = the AI manager (no symbol): plan is the person's strategy in their own words (10-600 chars); every everyMinutes (15-240, default 60) while a session is open, an AI looks at the book, decides and trades on its own inside the book's cash and limits, and writes a journal line the person sees in chat. One per book. To change one rule, read the current rules with the book status first and send the whole list back. At most one order per rule per trading day (cycle: up to maxTradesPerDay), checked every 15 minutes in market hours, always inside the book's cash and limits. enabled=false pauses everything.", parameters: { type: "object", properties: { enabled: { type: "boolean" }, rules: { type: "array", maxItems: 5, items: { type: "object", properties: { id: { type: "string" }, kind: { type: "string", enum: ["daily", "dip", "takeProfit", "stopLoss", "cycle", "agent"] }, symbol: { type: "string" }, usd: { type: "number" }, days: { type: "array", items: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri"] } }, dropPct: { type: "number" }, gainPct: { type: "number" }, lossPct: { type: "number" }, targetPct: { type: "number" }, maxTradesPerDay: { type: "integer" }, plan: { type: "string" }, everyMinutes: { type: "integer" } }, required: ["kind"] } } }, required: ["enabled", "rules"] } },
  ].map((f) => ({ type: "function", function: f }));
  const fns = {
    my_book: async () => parsed(await runImpl(W, ["book", "status", book])),
    stock_quote: async ({ symbol } = {}) => parsed(await runImpl(W, ["quote", sym(symbol)])),
    buy: async ({ symbol, usd } = {}) => parsed(await runImpl(W, ["buy", sym(symbol), String(Number(usd)), "--book", book])),
    sell: async ({ symbol, quantity } = {}) => parsed(await runImpl(W, ["sell", sym(symbol), String(quantity).trim().toLowerCase() === "all" ? "all" : String(Number(quantity)), "--book", book])),
    request_money_move: async ({ amount, note = "" } = {}) => parsed(await runImpl(W, ["book", "transfer", book, String(Number(amount)), "--by", book, "--note", String(note).slice(0, 100)])),
    alpaca_my_book: async () => paperResult(await runImpl(A, ["book", "status", book, "--paper"])),
    alpaca_buy: async ({ symbol, usd, requestId, dryRun } = {}) => {
      const flags = paperRequest(requestId, dryRun);
      return paperResult(await runImpl(A, ["buy", sym(symbol), paperNumber(usd, "Buy amount"), "--book", book, ...flags]));
    },
    alpaca_sell: async ({ symbol, quantity, requestId, dryRun } = {}) => {
      const flags = paperRequest(requestId, dryRun), qty = quantity === "all" ? "all" : paperNumber(quantity, "Share quantity");
      return paperResult(await runImpl(A, ["sell", sym(symbol), qty, "--book", book, ...flags]));
    },
    alpaca_request_money_move: async ({ amount, note = "", requestId } = {}) => {
      const flags = paperRequest(requestId);
      return paperResult(await runImpl(A, ["book", "transfer", book, paperMove(amount), "--by", book, "--note", String(note).slice(0, 100), ...flags]));
    },
    alpaca_set_my_auto: async ({ enabled, rules } = {}) => paperResult(await runImpl(A, ["book", "auto", book, "--by", book, `--auto-json=${JSON.stringify({ enabled, rules })}`, "--paper"])),
    alpaca_set_my_limits: async input => paperResult(await runImpl(A, ["book", "rules", book, "--by", book, `--rules-json=${JSON.stringify(paperLimits(input))}`, "--paper"])),
  };
  return { defs, names: Object.keys(fns), async call(name, args) { const fn = fns[name]; if (!fn) return `Unknown tool ${name}.`; try { const o = await fn(typeof args === "string" ? JSON.parse(args || "{}") : args ?? {}); return clip(typeof o === "string" ? o : JSON.stringify(o)); } catch (e) { return "Tool error: " + clip(e.message, 300); } } };
}

/** Typed (not AI) commands every chat understands: "approve T-xxxxxx", "my book" / "books",
 *  and for a member "kalshi …" on that member's own real account. Identity comes from the login. */
export async function bookCommand(text, who, { runImpl = run, kalshiRun = runMemberKalshiCommand } = {}) {
  const W = join(HOME, ".local/bin/webull"), t = String(text).trim();
  if (/^(?:\/)?kalshi\b/i.test(t) && /^[a-z]{2,20}$/.test(who) && who !== "owner") return kalshiRun(who, t);
  const pm = t.match(/^approve\s+(p-?[0-9a-f]{6})$/i);
  if (pm) {
    const r = await runImpl(join(HOME, ".local/bin/alpaca"), ["book", "approve", pm[1], "--by", who, "--paper"]);
    if (r.code !== 0) return `Couldn't approve: ${clip(r.err || r.out, 200)}`;
    const x = JSON.parse(r.out);
    if (x.already) return `${x.id} was already finished earlier; nothing changed.`;
    if (x.status === "done") return `Done: ${x.id} approved by both. $${Math.abs(x.amount)} ${x.amount > 0 ? "added to" : "removed from"} ${x.book}'s Alpaca paper book.`;
    return `You approved ${x.id} (Alpaca paper). Waiting for: ${["owner", "gabe"].filter((p) => !x.approvals[p]).join(", ")} (expires in ${x.expiresInMin} min).`;
  }
  const m = t.match(/^approve\s+(t-?[0-9a-f]{6})$/i);
  if (m) {
    const r = await runImpl(W, ["book", "approve", m[1], "--by", who]);
    if (r.code !== 0) return `Couldn't approve: ${clip(r.err || r.out, 200)}`;
    const x = JSON.parse(r.out);
    if (x.status === "done" && x.doneAt && Date.now() - x.doneAt > 5000) return `${x.id} was already finished earlier; nothing changed.`;
    if (x.status !== "done" && x.status !== "pending") return `${x.id} is ${x.status}; nothing changed. Start a new one.`;
    if (x.status === "done") return `Done: ${x.id} approved by both. $${Math.abs(x.amount)} ${x.amount > 0 ? "added to" : "removed from"} ${x.book}'s book.`;
    return `You approved ${x.id}. Waiting for: ${["owner", "gabe"].filter((p) => !x.approvals[p]).join(", ")} (expires in ${Math.max(0, Math.round((x.expires - Date.now()) / 60e3))} min).`;
  }
  if (/^(show\s+(me\s+)?)?(my\s+)?(book|books|book status|balance)[.!?]*$/i.test(t)) { const r = await runImpl(W, ["book", "status", who === "owner" ? "all" : who]); return r.code ? clip(r.err, 200) : "```json\n" + clip(r.out, 3000) + "\n```"; }
  return null;
}

export const TOOL_GUIDE = `You can look things up with tools. Tools run on the owner's laptop and only read data, except queue_for_overnight. Use a tool whenever the answer depends on the owner's real data or the app's code; don't guess numbers. For ANY request to change, fix or build something in the app, call queue_for_overnight with a clear description — never claim you changed anything yourself. Keep replies short, in Markdown.`;

/** The AI manager's tools for ONE book (owner or gabe) in the Alpaca PAPER account: look, quote, buy, sell, and write a
 *  journal line. It can't move money in or out, change limits or rules, or touch any other book or the live account. */
export function agentBookTools(book, { runImpl = run } = {}) {
  if (!["owner", "gabe"].includes(book)) throw new Error("bad book");
  const A = join(HOME, ".local/bin/alpaca");
  const defs = [
    { name: "my_book", description: "This book in the Alpaca PAPER account: cash, holdings with cost/value/gain, limits, rules and recent journal.", parameters: { type: "object", properties: {} } },
    { name: "quote", description: "Latest bid/ask for a US stock or ETF.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
    { name: "buy", description: "Buy a dollar amount of a stock/ETF with this book's cash. Day: market order. Night: limit order near the quote. Book cash and limits are enforced. requestId must be unique per decision.", parameters: { type: "object", properties: { symbol: { type: "string" }, usd: { type: "number" }, requestId: { type: "string" } }, required: ["symbol", "usd", "requestId"] } },
    { name: "sell", description: "Sell shares this book holds. quantity = number or 'all'. requestId must be unique per decision.", parameters: { type: "object", properties: { symbol: { type: "string" }, quantity: { anyOf: [{ type: "number" }, { type: "string", enum: ["all"] }] }, requestId: { type: "string" } }, required: ["symbol", "quantity", "requestId"] } },
    { name: "journal", description: "Write one short line explaining a decision (or why you held). The person reads it in their chat.", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  ].map((f) => ({ type: "function", function: f }));
  const fns = {
    my_book: async () => paperResult(await runImpl(A, ["book", "status", book, "--paper"])),
    quote: async ({ symbol } = {}) => paperResult(await runImpl(A, ["quote", sym(symbol), "--paper"])),
    buy: async ({ symbol, usd, requestId } = {}) => paperResult(await runImpl(A, ["buy", sym(symbol), paperNumber(usd, "Buy amount"), "--book", book, ...paperRequest(`ai-${requestId}`)])),
    sell: async ({ symbol, quantity, requestId } = {}) => paperResult(await runImpl(A, ["sell", sym(symbol), quantity === "all" ? "all" : paperNumber(quantity, "Share quantity"), "--book", book, ...paperRequest(`ai-${requestId}`)])),
    journal: async ({ text } = {}) => paperResult(await runImpl(A, ["book", "note", book, "--by", "agent", "--text", String(text ?? "").slice(0, 600), "--paper"])),
  };
  return { defs, names: Object.keys(fns), async call(name, args) { const fn = fns[name]; if (!fn) return `Unknown tool ${name}.`; try { const o = await fn(typeof args === "string" ? JSON.parse(args || "{}") : args ?? {}); return clip(typeof o === "string" ? o : JSON.stringify(o)); } catch (e) { return "Tool error: " + clip(e.message, 300); } } };
}
