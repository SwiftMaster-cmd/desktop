// Health: Ultrahuman ring data (personal token, read-only) + a small food log with USDA lookups.
// Owner-only (same boundary as /local/codex). The token stays in ~/Vault and is never sent to the browser.
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { codexAccessError } from "./codex-tools.mjs";
import { createWatchStore, watchAccessError, readJsonBody, watchAsRing, watchAsSleep } from "./health-watch.mjs";

const UH = "https://partner.ultrahuman.com/api/v1/partner/daily_metrics";
const USDA = "https://api.nal.usda.gov/fdc/v1/foods/search";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EXTRA = ["sodium", "fiber", "sugar", "satfat", "potassium"]; // mg, g, g, g, mg
const GOALS = { kcal: 2200, protein: 120, carbs: 250, fat: 70, sodium: 2300, satfat: 24, sugar: 50, fiber: 28, potassium: 3400, sleepMin: 450, steps: 10000, daySpend: 18, weekSpend: 125 }; // placeholders until the user sets their own
const num = (v) => (Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : null);
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const readSecret = async (path) => { try { return (await readFile(path, "utf8")).trim() || null; } catch { return null; } };

// Boil a day of Ultrahuman metrics down to what the page shows.
import { healthViz } from "./viz-adapters.mjs";
export function summarizeRing(day) {
  const by = Object.fromEntries((day ?? []).map((m) => [m.type, m.object ?? {}]));
  const vals = (k) => (by[k]?.values ?? []).map((v) => v.value).filter((x) => typeof x === "number");
  const hr = vals("hr");
  const pick = (k) => num(by[k]?.value);
  return {
    steps: num(by.steps?.total),
    hrLast: num(by.hr?.last_reading), hrAvg: hr.length ? Math.round(hr.reduce((a, b) => a + b, 0) / hr.length) : null, hrMin: hr.length ? Math.min(...hr) : null,
    hrv: num(by.hrv?.avg), tempC: num(by.temp?.last_reading),
    restingHr: pick("sleep_rhr") ?? (vals("night_rhr").length ? Math.min(...vals("night_rhr")) : null),
    recovery: pick("recovery_index"), movement: pick("movement_index"), activeMinutes: pick("active_minutes"), vo2: pick("vo2_max"),
    sleepScored: by.sleep?.index_valid === true,
  };
}

export function summarizeSleep(day) {
  const o = (day ?? []).find((m) => m.type === "sleep")?.object;
  if (!o || o.index_valid === false || !o.bedtime_start) return null;
  const q = (t) => num((o.quick_metrics ?? []).find((x) => x.type === t)?.value);
  const g = (k) => (o[k]?.data ?? []).map((p) => [p.timestamp, p.value]);
  const st = Object.fromEntries((o.sleep_stages ?? []).map((x) => [x.type, Math.round((x.stage_time ?? 0) / 60)]));
  return {
    start: o.bedtime_start, end: o.bedtime_end, score: num(o.sleep_score?.score), asleepMin: q("total_sleep") == null ? null : Math.round(q("total_sleep") / 60),
    inBedMin: q("time_in_bed") == null ? null : Math.round(q("time_in_bed") / 60), efficiency: q("sleep_efficiency"), hr: q("avg_heart_rate"), hrv: q("avg_hrv"), toss: num(o.tosses_and_turns?.count),
    stages: { deep: st.deep_sleep ?? 0, light: st.light_sleep ?? 0, rem: st.rem_sleep ?? 0, awake: st.awake ?? 0 },
    segments: (o.sleep_graph?.data ?? []).map((x) => [x.start, x.end, x.type]), hrSeries: g("hr_graph"), hrvSeries: g("hrv_graph"),
  };
}

// USDA gives nutrients per 100 g; ids: 1003 protein, 1008 energy (kcal), 1004 fat, 1005 carbs.
export function foodFromUsda(f) {
  const n = (id) => num((f.foodNutrients ?? []).find((x) => x.nutrientId === id)?.value) ?? 0;
  return { id: f.fdcId, name: clip(f.description, 80), brand: clip(f.brandName ?? f.dataType, 40), per100: { protein: n(1003), kcal: n(1008), fat: n(1004), carbs: n(1005) } };
}

export function createHealth(env, { fetchImpl = fetch, now = () => Date.now(), tokenFile, usdaFile } = {}) {
  const dir = join(env.DATA_DIR, "health"), file = join(dir, "food.json");
  tokenFile ??= env.ULTRAHUMAN_TOKEN_FILE || join(homedir(), "Vault", "ultrahuman-token.txt");
  usdaFile ??= env.USDA_KEY_FILE || join(homedir(), "Vault", "usda-key.txt");
  let chain = Promise.resolve(); const ringCache = new Map();
  const watch = createWatchStore(env.DATA_DIR, { now });
  const loadFood = async () => { try { const v = JSON.parse(await readFile(file, "utf8")); return Array.isArray(v.entries) ? v : { entries: [] }; } catch { return { entries: [] }; } };
  const tx = (fn) => { const w = chain.then(async () => { const s = await loadFood(); const out = await fn(s); await mkdir(dir, { recursive: true, mode: 0o700 }); const tmp = `${file}.${randomUUID().slice(0, 6)}.tmp`; await writeFile(tmp, JSON.stringify(s), { mode: 0o600 }); await rename(tmp, file); return out; }); chain = w.catch(() => {}); return w; };
  const totals = (es) => es.reduce((t, e) => { const o = { protein: t.protein + e.protein, kcal: t.kcal + e.kcal, carbs: t.carbs + e.carbs, fat: t.fat + e.fat }; for (const k of EXTRA) o[k] = t[k] + (e[k] ?? 0); return o; }, { protein: 0, kcal: 0, carbs: 0, fat: 0, ...Object.fromEntries(EXTRA.map((k) => [k, 0])) });
  const extras = (b) => Object.fromEntries(EXTRA.map((k) => [k, Math.max(0, num(b[k]) ?? 0)]));
  const r1 = (x) => Math.round(x * 10) / 10;

  // Per-day notes (mood, stress, spend, bets) so a weekly review can see more than food and ring.
  const daysFile = join(dir, "days.json"); let dchain = Promise.resolve();
  const loadDays = async () => { try { const v = JSON.parse(await readFile(daysFile, "utf8")); return v && typeof v.days === "object" ? v : { days: {} }; } catch { return { days: {} }; } };
  const dtx = (fn) => { const w = dchain.then(async () => { const s = await loadDays(); const out = await fn(s); await mkdir(dir, { recursive: true, mode: 0o700 }); const tmp = `${daysFile}.${randomUUID().slice(0, 6)}.tmp`; await writeFile(tmp, JSON.stringify(s), { mode: 0o600 }); await rename(tmp, daysFile); return out; }); dchain = w.catch(() => {}); return w; };
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const shift = (date, n) => { const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() + n); return ymd(d); };
  const avg = (xs) => { const v = xs.filter((x) => typeof x === "number"); return v.length ? r1(v.reduce((a, b) => a + b, 0) / v.length) : null; };

  async function weekReview(end) {
    const food = await loadFood(), notes = (await loadDays()).days, days = [];
    for (let i = 6; i >= 0; i--) {
      const date = shift(end, -i), t = totals(food.entries.filter((e) => e.date === date)), n = notes[date] ?? {};
      const [rg, sl] = await Promise.all([bestRing(date), bestSleep(date)]);
      days.push({ date, logged: food.entries.some((e) => e.date === date), kcal: Math.round(t.kcal), protein: r1(t.protein), carbs: r1(t.carbs), fat: r1(t.fat), sodium: Math.round(t.sodium), fiber: r1(t.fiber), sugar: r1(t.sugar), satfat: r1(t.satfat), potassium: Math.round(t.potassium),
        steps: rg.error ? null : rg.steps, restingHr: rg.error ? null : rg.restingHr, hrv: rg.error ? null : rg.hrv, recovery: rg.error ? null : rg.recovery, sleepMin: sl?.asleepMin ?? null, sleepScore: sl?.score ?? null,
        mood: n.mood ?? null, stress: n.stress ?? null, spend: n.spend ?? null, bet: n.bet ?? null, note: n.note ?? "" });
    }
    const foodDays = days.filter((d) => d.logged), a = (k, src = days) => avg(src.map((d) => d[k]));
    const mean = { kcal: a("kcal", foodDays), protein: a("protein", foodDays), carbs: a("carbs", foodDays), fat: a("fat", foodDays), sodium: a("sodium", foodDays), fiber: a("fiber", foodDays), sugar: a("sugar", foodDays), satfat: a("satfat", foodDays), potassium: a("potassium", foodDays),
      steps: a("steps"), restingHr: a("restingHr"), hrv: a("hrv"), recovery: a("recovery"), sleepMin: a("sleepMin"), mood: a("mood"), stress: a("stress") };
    const spendDays = days.filter((d) => d.spend != null), spendTotal = r1(spendDays.reduce((s, d) => s + d.spend, 0)), bets = r1(days.reduce((s, d) => s + (d.bet ?? 0), 0));
    const plan = [];
    if (foodDays.length < 4) plan.push(`Only ${foodDays.length} of 7 days have food logged; log every meal so next week's plan is based on real numbers.`);
    else {
      if (mean.sodium > GOALS.sodium) plan.push(`Cut sodium: you averaged ${Math.round(mean.sodium)} mg against ${GOALS.sodium}. Swap one salty meal a day (bacon bits, olives, chips) for plain protein.`);
      if (mean.protein < GOALS.protein * 0.9) plan.push(`Raise protein: ${mean.protein} g average against ${GOALS.protein}. Add eggs, tuna or chicken at breakfast.`);
      if (mean.fiber < GOALS.fiber * 0.7) plan.push(`Add fiber: ${mean.fiber} g against ${GOALS.fiber}. Beans, oats or a fruit with each meal.`);
      if (mean.fat > GOALS.fat * 1.2) plan.push(`Trim fat: ${mean.fat} g against ${GOALS.fat}. Mostly from fried and processed snacks.`);
      if (mean.kcal > GOALS.kcal * 1.1) plan.push(`Calories ran high: ${Math.round(mean.kcal)} against ${GOALS.kcal}.`);
      if (mean.kcal < GOALS.kcal * 0.6) plan.push(`Eating too little: ${Math.round(mean.kcal)} kcal average. Skipped meals hurt sleep and mood.`);
    }
    if (mean.sleepMin != null && mean.sleepMin < GOALS.sleepMin - 30) plan.push(`Sleep: ${r1(mean.sleepMin / 60)} h average against ${GOALS.sleepMin / 60}. Fix a bedtime first.`);
    if (mean.steps != null && mean.steps < GOALS.steps * 0.7) plan.push(`Move more: ${Math.round(mean.steps)} steps average.`);
    if (spendDays.length && spendTotal > GOALS.weekSpend) plan.push(`Spend was $${spendTotal} against the $${GOALS.weekSpend} weekly limit. Trim the biggest category first.`);
    if (bets > 0) plan.push(`Betting was $${bets}; the cap is $0 until Dec 17.`);
    if (mean.mood != null && mean.mood <= 2.5) plan.push(`Mood averaged ${mean.mood}/5. Protect meals and sleep and talk to someone.`);
    if (!plan.length) plan.push("No big misses this week. Keep the same routine.");
    return { end, goals: GOALS, days, mean, spend: { logged: spendDays.length, total: spendTotal, bets }, plan };
  }

  const dayCache = new Map();
  async function rawDay(date) {
    const hit = dayCache.get(date); if (hit && now() - hit.at < 5 * 60e3) return hit.v;
    const token = await readSecret(tokenFile);
    if (!token) return { error: "No Ultrahuman token in the vault." };
    try {
      const r = await fetchImpl(`${UH}?date=${date}`, { headers: { authorization: token }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) return { error: r.status === 401 || r.status === 403 ? "Ultrahuman rejected the token (expired?)." : `Ultrahuman answered ${r.status}.` };
      const j = await r.json(), v = { day: j.data?.metrics?.[date], syncedAt: j.data?.last_synced_at ?? null };
      dayCache.set(date, { at: now(), v }); return v;
    } catch { return { error: "Couldn't reach Ultrahuman." }; }
  }
  async function sleepFor(date) {
    for (let i = 0; i < 2; i++) {
      const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() - i);
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const { day } = await rawDay(k); const sl = summarizeSleep(day); if (sl) return { ...sl, day: k, stale: k !== date };
    }
    return null;
  }
  async function ring(date) {
    const hit = ringCache.get(date); if (hit && now() - hit.at < 5 * 60e3) return hit.v;
    const token = await readSecret(tokenFile);
    if (!token) return { error: "No Ultrahuman token in the vault." };
    try {
      const r = await fetchImpl(`${UH}?date=${date}`, { headers: { authorization: token }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) return { error: r.status === 401 || r.status === 403 ? "Ultrahuman rejected the token (expired?)." : `Ultrahuman answered ${r.status}.` };
      const j = await r.json();
      const v = { ...summarizeRing(j.data?.metrics?.[date]), syncedAt: j.data?.last_synced_at ?? null };
      ringCache.set(date, { at: now(), v }); return v;
    } catch (e) { return { error: "Couldn't reach Ultrahuman." }; }
  }

  // Galaxy Watch first (owner's main source); Ultrahuman only fills days the watch has nothing for.
  async function bestRing(date) { return watchAsRing(await watch.day(date)) ?? { ...(await ring(date)), source: "ring" }; }
  // Tonight's night from either device beats an older one: when the watch dies overnight, the ring's fresh night wins
  // over the watch's previous night (owner, Dec 28). Same night on both: the watch wins.
  async function bestSleep(date) {
    const watchNight = async (k) => {
      const w = await watch.day(k), sl = watchAsSleep(w, [...((await watch.day(shift(k, -1))).hrSeries ?? []), ...(w.hrSeries ?? [])]);
      return sl ? { ...sl, day: k, stale: k !== date } : null;
    };
    const fresh = await watchNight(date); if (fresh) return fresh;
    const uh = await sleepFor(date), ringNight = uh ? { ...uh, source: "ring" } : null;
    if (ringNight && !ringNight.stale) return ringNight;
    return (await watchNight(shift(date, -1))) ?? ringNight;
  }
  async function lookup(q) {
    const key = (await readSecret(usdaFile)) || "DEMO_KEY";
    const u = new URL(USDA); u.searchParams.set("query", q); u.searchParams.set("pageSize", "8"); u.searchParams.set("api_key", key);
    for (const t of ["Foundation", "SR Legacy", "Branded"]) u.searchParams.append("dataType", t);
    const r = await fetchImpl(u, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(r.status === 429 ? "USDA rate limit; add a free key to the vault." : `USDA answered ${r.status}.`);
    return ((await r.json()).foods ?? []).map(foodFromUsda);
  }

  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(body)); return true; };
  const readBody = async (req) => { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > 20000) throw new Error("big"); c.push(x); } return JSON.parse(Buffer.concat(c).toString() || "{}"); };

  async function handle(req, res) {
    const u = new URL(req.url, "http://x"), p = u.pathname;
    if (p !== "/local/health" && !p.startsWith("/local/health/")) return false;
    if (p === "/local/health/api/watch/sync" && req.method === "POST") { // the phone's HC Webhook app posts here on its own schedule
      const no = watchAccessError(req, env.TAILSCALE_OWNER ?? ""); if (no) return json(res, 403, { error: no });
      try { const added = await watch.add(await readJsonBody(req)); return json(res, 200, { ok: true, added }); }
      catch (e) { return json(res, e.status ?? 500, { error: e.status ? e.message : "Could not save the watch data." }); }
    }
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? ""); if (denied) return json(res, 403, { error: denied });
    if (p === "/local/health" && req.method === "GET") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(PAGE); return true; }
    try {
      if (p === "/local/health/api/summary" && req.method === "GET") {
        const date = DAY.test(u.searchParams.get("date") ?? "") ? u.searchParams.get("date") : today();
        const food = await loadFood(), mine = food.entries.filter((e) => e.date === date);
        const week = []; for (let i = 6; i >= 0; i--) { const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() - i); const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; week.push({ date: k, protein: r1(totals(food.entries.filter((e) => e.date === k)).protein) }); }
        const t = totals(mine);
        return json(res, 200, { date, ring: await bestRing(date), sleep: await bestSleep(date), watch: await watch.day(date), food: { entries: mine, totals: { protein: r1(t.protein), kcal: Math.round(t.kcal), carbs: r1(t.carbs), fat: r1(t.fat), ...Object.fromEntries(EXTRA.map((k) => [k, r1(t[k])])) }, week } });
      }
      if (p === "/local/health/api/viz" && req.method === "GET") { // the same data as a structured viz spec for the chat renderer
        const date = DAY.test(u.searchParams.get("date") ?? "") ? u.searchParams.get("date") : today();
        return json(res, 200, healthViz(await weekReview(date), { ring: await bestRing(date), sleep: await bestSleep(date) }));
      }
      if (p === "/local/health/api/watch" && req.method === "GET") return json(res, 200, await watch.day(DAY.test(u.searchParams.get("date") ?? "") ? u.searchParams.get("date") : today()));
      if (p === "/local/health/api/week" && req.method === "GET") return json(res, 200, await weekReview(DAY.test(u.searchParams.get("date") ?? "") ? u.searchParams.get("date") : today()));
      if (p === "/local/health/api/day" && req.method === "POST") { // mood/stress 1-5, spend and bet in dollars, short note
        const b = await readBody(req), date = DAY.test(b.date ?? "") ? b.date : today(), r = {};
        for (const k of ["mood", "stress"]) if (num(b[k]) !== null) r[k] = Math.min(5, Math.max(1, Math.round(num(b[k]))));
        for (const k of ["spend", "bet"]) if (num(b[k]) !== null) r[k] = Math.min(100000, Math.max(0, Math.round(num(b[k]) * 100) / 100));
        if (b.note !== undefined) r.note = clip(b.note, 300);
        await dtx((s) => { s.days[date] = { ...(s.days[date] ?? {}), ...r }; }); return json(res, 200, { date, day: (await loadDays()).days[date] });
      }
      if (p === "/local/health/api/foods" && req.method === "GET") { const q = clip(u.searchParams.get("q"), 80); if (q.length < 2) return json(res, 200, { foods: [] }); return json(res, 200, { foods: await lookup(q) }); }
      if (p === "/local/health/api/food" && req.method === "POST") {
        const b = await readBody(req), name = clip(b.name, 80);
        const e = { id: randomUUID(), date: DAY.test(b.date ?? "") ? b.date : today(), at: new Date(now()).toISOString(), name, grams: num(b.grams), protein: Math.max(0, num(b.protein) ?? 0), kcal: Math.max(0, num(b.kcal) ?? 0), carbs: Math.max(0, num(b.carbs) ?? 0), fat: Math.max(0, num(b.fat) ?? 0), ...extras(b) };
        if (!name) return json(res, 400, { error: "Give it a name." });
        if (e.protein > 500 || e.kcal > 10000 || e.carbs > 1000 || e.fat > 1000 || e.sodium > 50000 || e.potassium > 20000 || e.fiber > 300 || e.sugar > 1000 || e.satfat > 1000) return json(res, 400, { error: "That looks too big." });
        await tx((s) => { s.entries.push(e); s.entries = s.entries.slice(-5000); }); return json(res, 200, { entry: e });
      }
      if (p === "/local/health/api/food" && req.method === "PATCH") { // fill in extra nutrients on an existing entry
        const id = u.searchParams.get("id"), b = await readBody(req); let hit = null;
        await tx((s) => { const e = s.entries.find((x) => x.id === id); if (!e) return; for (const k of EXTRA) if (num(b[k]) !== null) e[k] = Math.max(0, num(b[k])); hit = e; });
        return hit ? json(res, 200, { entry: hit }) : json(res, 404, { error: "No such entry." });
      }
      if (p === "/local/health/api/food" && req.method === "DELETE") { const id = u.searchParams.get("id"); await tx((s) => { s.entries = s.entries.filter((e) => e.id !== id); }); return json(res, 200, { ok: true }); }
    } catch (e) { return json(res, 502, { error: clip(e.message, 160) || "Something went wrong." }); }
    return json(res, 404, { error: "Not found." });
  }
  return Object.assign(handle, { summarizeRing, foodFromUsda });
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="color-scheme" content="dark light"><title>Health</title>
<style>
:root{--bg:#111;--card:#1b1b1d;--text:#f2f2f3;--muted:#9a9aa0;--line:#ffffff17;--acc:#e8e8ea}
@media(prefers-color-scheme:light){:root{--bg:#f4f4f6;--card:#fff;--text:#18181a;--muted:#6c6c72;--line:#0000001a;--acc:#18181a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.4 -apple-system,system-ui,sans-serif;padding:max(14px,env(safe-area-inset-top)) 14px calc(24px + env(safe-area-inset-bottom));max-width:620px;margin-inline:auto}
h1{font-size:1.35rem;margin:.2rem 0 .9rem;display:flex;justify-content:space-between;align-items:baseline}h1 small{font-size:.78rem;color:var(--muted);font-weight:400}
.card{background:var(--card);border-radius:18px;padding:14px 16px;margin-bottom:12px;box-shadow:inset 0 0 0 1px var(--line)}
.big{font-size:2.4rem;font-weight:700;letter-spacing:-.02em}.big small{font-size:1rem;color:var(--muted);font-weight:500;margin-left:4px}
.row{display:flex;gap:10px;flex-wrap:wrap}.stat{flex:1 1 90px}.stat b{display:block;font-size:1.25rem}.stat span{font-size:.75rem;color:var(--muted)}
.bars{display:flex;gap:6px;align-items:flex-end;height:64px;margin-top:10px}.bars div{flex:1;border-radius:6px;background:color-mix(in srgb,var(--acc) 30%,transparent);min-height:3px;position:relative}.bars div.today{background:var(--acc)}
.bars i{position:absolute;bottom:-17px;left:0;right:0;text-align:center;font-size:.65rem;color:var(--muted);font-style:normal}
input,button{font:inherit;color:inherit}input{width:100%;padding:11px 13px;border-radius:12px;border:0;background:color-mix(in srgb,var(--text) 8%,var(--card));outline:none}
button{border:0;border-radius:12px;padding:10px 14px;background:var(--acc);color:var(--bg);font-weight:600;cursor:pointer}button.q{background:color-mix(in srgb,var(--text) 10%,var(--card));color:var(--text)}
.item{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--line)}.item:first-child{border-top:0}.item .t{flex:1;min-width:0}.item .t b{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.item .t span{font-size:.78rem;color:var(--muted)}
.gl{margin:7px 0}.gl div{display:flex;justify-content:space-between;font-size:.78rem;color:var(--muted)}.gl b{color:var(--text);font-weight:600}.gl i{display:block;height:6px;border-radius:4px;background:color-mix(in srgb,var(--text) 10%,transparent);margin-top:3px;overflow:hidden}.gl em{display:block;height:100%;border-radius:4px;background:var(--acc)}.gl.over em{background:#e5604d}
.x{background:none;color:var(--muted);padding:6px 10px}.msg{color:var(--muted);font-size:.85rem;margin:.5rem 0 0}
.sl-h{display:flex;align-items:baseline;gap:10px}.sl-h .big{font-size:2rem}.sl-h span{color:var(--muted);font-size:.8rem}
.lg{display:flex;gap:14px;flex-wrap:wrap;margin-top:10px;font-size:.78rem;color:var(--muted)}.lg b{color:var(--text);margin-left:3px}.lg i{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:5px}
svg.hyp{width:100%;height:auto;display:block;margin-top:12px}.pick{display:flex;gap:8px;margin-top:8px}.pick input{width:84px;flex:none}
</style></head><body>
<h1>Health <small id="when"></small></h1>
<div class="card"><div class="big"><span id="p">–</span><small>g protein</small></div><div class="row" style="margin-top:8px"><div class="stat"><b id="k">–</b><span>kcal</span></div><div class="stat"><b id="c">–</b><span>carbs g</span></div><div class="stat"><b id="f">–</b><span>fat g</span></div></div><div id="ex" style="margin-top:14px"></div><div class="bars" id="week" style="margin:14px 0 18px"></div></div>
<div class="card"><div class="row" id="ring"></div><p class="msg" id="ringmsg"></p></div>
<div class="card" id="sleep" hidden></div>
<div class="card"><input id="q" type="search" placeholder="Search a food (chicken breast, oats…)" autocomplete="off"><div id="res"></div>
<div class="pick" style="margin-top:12px"><input id="mn" placeholder="Or quick add: name"><input id="mp" type="number" inputmode="decimal" placeholder="protein g"><button id="ma">Add</button></div><p class="msg" id="msg"></p></div>
<div class="card" id="log"></div>
<div class="card"><b>How are you today?</b><div class="pick" id="mood" style="margin-top:8px"></div><p class="msg" id="mmsg"></p></div>
<div class="card" id="wk" hidden></div>
<script>
const $=(i)=>document.getElementById(i),api=(p,o)=>fetch('/local/health/api/'+p,o).then(async r=>{const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Failed');return j});
const esc=(s)=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt=(v,u='')=>v==null?'–':v+u;

const SC={awake:['#f2994a',0],rem:['#a78bfa',1],light:['#60a5fa',2],deep:['#4f46e5',3]},SN={awake:'Awake',rem:'REM',light:'Light',deep:'Deep'};
const hm=(m)=>Math.floor(m/60)+'h '+String(m%60).padStart(2,'0')+'m',tt=(t)=>new Date(t*1000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
function sleepCard(s){const el=$('sleep');if(!s){el.hidden=true;return}el.hidden=false;const W=600,H=120,L=s.start,R=s.end,X=(t)=>(t-L)/(R-L)*W,Y=(k)=>8+SC[k][1]*30;
let bars='',links='',prev=null;for(const [a,b,ty] of s.segments){const k=SC[ty]?ty:'light',x=X(a),w=Math.max(2,X(b)-x);bars+='<rect x="'+x+'" y="'+(Y(k)-7)+'" width="'+w+'" height="14" rx="4" fill="'+SC[k][0]+'"/>';if(prev!=null&&prev.y!=Y(k))links+='<line x1="'+x+'" x2="'+x+'" y1="'+prev.y+'" y2="'+Y(k)+'" stroke="'+SC[k][0]+'" stroke-opacity=".45" stroke-width="2"/>';prev={y:Y(k)}}
const hs=s.hrSeries,lo=Math.min(...hs.map(p=>p[1])),hi=Math.max(...hs.map(p=>p[1])),hy=(v)=>H-4-(v-lo)/Math.max(1,hi-lo)*20,line=hs.map((p,i)=>(i?'L':'M')+X(p[0]).toFixed(1)+' '+hy(p[1]).toFixed(1)).join('');
const lab=['Awake','REM','Light','Deep'].map((n,i)=>'<text x="0" y="'+(8+i*30+3)+'" font-size="9" fill="currentColor" opacity=".5">'+n+'</text>').join('');
const st=s.stages;el.innerHTML='<div class="sl-h"><div class="big">'+(s.score??'–')+'<small>sleep score</small></div><span>'+tt(L)+' – '+tt(R)+'</span></div>'
+'<svg class="hyp" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Sleep stages through the night"><g transform="translate(26 0)"><svg viewBox="0 0 '+W+' '+H+'" width="'+(W-26)+'" preserveAspectRatio="none">'+links+bars+'<path d="'+line+'" fill="none" stroke="currentColor" stroke-opacity=".45" stroke-width="1.5"/></svg></g>'+lab+'</svg>'
+'<div class="lg">'+['deep','rem','light','awake'].map(k=>'<span><i style="background:'+SC[k][0]+'"></i>'+SN[k]+'<b>'+hm(st[k])+'</b></span>').join('')+'</div>'
+'<div class="row" style="margin-top:12px"><div class="stat"><b>'+hm(s.asleepMin||0)+'</b><span>asleep</span></div><div class="stat"><b>'+fmt(s.efficiency,'%')+'</b><span>efficiency</span></div><div class="stat"><b>'+fmt(s.hrv,' ms')+'</b><span>avg HRV</span></div><div class="stat"><b>'+fmt(s.hr,' bpm')+'</b><span>avg HR</span></div></div>'}
async function load(){try{const s=await api('summary');sleepCard(s.sleep);$('when').textContent=new Date(s.date+'T12:00').toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric'});
const t=s.food.totals;$('p').textContent=t.protein;$('k').textContent=t.kcal;$('c').textContent=t.carbs;$('f').textContent=t.fat;
const G=[['sodium','Sodium','mg',2300,1],['satfat','Sat fat','g',24,1],['sugar','Sugar','g',50,1],['fiber','Fiber','g',28,0],['potassium','Potassium','mg',3400,0]];$('ex').innerHTML=G.map(([k,n,u,g,lim])=>{const v=t[k]||0,pc=Math.round(v/g*100);return '<div class="gl'+(lim&&pc>100?' over':'')+'"><div><span>'+n+'</span><b>'+v+' / '+g+' '+u+' · '+pc+'%</b></div><i><em style="width:'+Math.min(100,pc)+'%"></em></i></div>'}).join('');
const mx=Math.max(1,...s.food.week.map(d=>d.protein));$('week').innerHTML=s.food.week.map((d,i)=>'<div class="'+(i==6?'today':'')+'" style="height:'+Math.max(5,d.protein/mx*100)+'%" title="'+d.protein+'g"><i>'+'SMTWTFS'[new Date(d.date+'T12:00').getDay()]+'</i></div>').join('');
const r=s.ring;if(r.error){$('ring').innerHTML='';$('ringmsg').textContent=r.error}else{$('ringmsg').textContent=r.syncedAt?'Ring synced '+new Date(r.syncedAt*1000).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}):'';
$('ring').innerHTML=[['Steps',r.steps==null?null:Math.round(r.steps).toLocaleString()],['Heart rate',fmt(r.hrLast,' bpm')],['HRV',fmt(r.hrv,' ms')],['Resting',fmt(r.restingHr,' bpm')],['Skin temp',fmt(r.tempC,'°C')],['VO₂ max',fmt(r.vo2)]].map(([a,b])=>'<div class="stat"><b>'+(b??'–')+'</b><span>'+a+'</span></div>').join('')}
$('log').innerHTML=s.food.entries.length?s.food.entries.slice().reverse().map(e=>'<div class="item"><div class="t"><b>'+esc(e.name)+'</b><span>'+(e.grams?e.grams+' g · ':'')+e.protein+' g protein · '+Math.round(e.kcal)+' kcal</span></div><button class="x" data-id="'+e.id+'" aria-label="Remove">✕</button></div>').join(''):'<p class="msg" style="margin:0">Nothing logged today.</p>'}catch(e){$('ringmsg').textContent=e.message}}
$('log').onclick=async(e)=>{const id=e.target.dataset?.id;if(id){await api('food?id='+id,{method:'DELETE'});load()}};
async function add(b){await api('food',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});load()}
$('ma').onclick=async()=>{try{await add({name:$('mn').value,protein:$('mp').value});$('mn').value=$('mp').value='';$('msg').textContent=''}catch(e){$('msg').textContent=e.message}};
let tm,foods=[];$('q').oninput=()=>{clearTimeout(tm);const q=$('q').value.trim();if(q.length<2){$('res').innerHTML='';return}tm=setTimeout(async()=>{try{foods=(await api('foods?q='+encodeURIComponent(q))).foods;$('msg').textContent='';
$('res').innerHTML=foods.map((f,i)=>'<div class="item"><div class="t"><b>'+esc(f.name)+'</b><span>'+esc(f.brand)+' · '+f.per100.protein+' g protein / 100 g</span></div><input type="number" inputmode="decimal" value="100" aria-label="grams" style="width:74px" id="g'+i+'"><button class="q" data-i="'+i+'">Add</button></div>').join('')||'<p class="msg">No matches.</p>'}catch(e){$('msg').textContent=e.message}},350)};
$('res').onclick=async(e)=>{const i=e.target.dataset?.i;if(i==null)return;const f=foods[i],g=Number($('g'+i).value)||100,k=g/100;try{await add({name:f.name,grams:g,protein:+(f.per100.protein*k).toFixed(1),kcal:Math.round(f.per100.kcal*k),carbs:+(f.per100.carbs*k).toFixed(1),fat:+(f.per100.fat*k).toFixed(1)});$('q').value='';$('res').innerHTML=''}catch(x){$('msg').textContent=x.message}};
$('mood').innerHTML=[1,2,3,4,5].map(n=>'<button class="q" data-m="'+n+'" style="flex:1">'+n+'</button>').join('');
$('mood').onclick=async(e)=>{const m=e.target.dataset?.m;if(!m)return;try{await api('day',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mood:m})});$('mmsg').textContent='Saved '+m+'/5 (1 low, 5 great)';week()}catch(x){$('mmsg').textContent=x.message}};
async function week(){try{const w=await api('week'),m=w.mean,el=$('wk');el.hidden=false;const mx=Math.max(1,...w.days.map(d=>d.kcal));
el.innerHTML='<b>This week</b><div class="bars" style="margin:10px 0 22px">'+w.days.map((d,i)=>'<div class="'+(i==6?'today':'')+'" style="height:'+Math.max(5,d.kcal/mx*100)+'%" title="'+d.kcal+' kcal"><i>'+'SMTWTFS'[new Date(d.date+'T12:00').getDay()]+'</i></div>').join('')+'</div>'
+'<div class="row"><div class="stat"><b>'+fmt(m.kcal&&Math.round(m.kcal))+'</b><span>kcal avg</span></div><div class="stat"><b>'+fmt(m.protein,' g')+'</b><span>protein avg</span></div><div class="stat"><b>'+fmt(m.sleepMin&&hm(Math.round(m.sleepMin)))+'</b><span>sleep avg</span></div><div class="stat"><b>'+fmt(m.mood,'/5')+'</b><span>mood avg</span></div></div>'
+'<div style="margin-top:12px"><b>Next week</b>'+w.plan.map(p=>'<p class="msg" style="color:var(--text)">'+esc(p)+'</p>').join('')+'</div>'}catch(e){}}
load();week();setInterval(()=>{if(!document.hidden)load()},120000);
</script></body></html>`;
