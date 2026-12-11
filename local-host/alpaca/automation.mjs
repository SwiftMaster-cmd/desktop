import { createHash } from 'node:crypto';

const symbolPattern = /^[A-Z][A-Z0-9.-]{0,11}$/;
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const dateKey = timestamp => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(timestamp));

// Price thresholds are supplied by the owner. This module does not select securities,
// investment amounts or exit prices, and the execution engine still enforces every limit.
export function validateAutomation(config, mode) {
  if (!config || config.schemaVersion !== 1 || !Number.isInteger(config.version) || config.version < 1 ||
      !['paper', 'live'].includes(config.mode) || config.mode !== mode ||
      typeof config.enabled !== 'boolean' || !Array.isArray(config.rules) || config.rules.length > 20) {
    throw new Error('Automation configuration is invalid or does not match the selected account mode.');
  }
  const ids = new Set();
  for (const rule of config.rules) {
    if (!rule || !/^[a-zA-Z0-9_-]{1,40}$/.test(rule.id) || ids.has(rule.id) || !symbolPattern.test(rule.symbol) ||
        !['buy', 'sell'].includes(rule.side) || !['at-or-below', 'at-or-above'].includes(rule.when) || !positive(rule.price) ||
        (rule.side === 'buy' ? !positive(rule.usd) || rule.qty !== undefined : !(rule.qty === 'all' || positive(rule.qty)) || rule.usd !== undefined)) {
      throw new Error('Each automation rule needs a unique ID, an allowed equity symbol, an explicit price trigger, and a positive buy amount or sell quantity.');
    }
    ids.add(rule.id);
  }
  return config;
}

const ruleIdentity = rule => JSON.stringify([rule.id, rule.symbol, rule.side, rule.when, rule.price, rule.usd ?? null, rule.qty ?? null]);

export async function runAutomation({ broker, engine, config, mode, loadConfig, now = () => Date.now(), dryRun = true }) {
  validateAutomation(config, mode);
  const at = now(), result = { asOf: new Date(at).toISOString(), mode, dryRun, enabled: config.enabled, decisions: [] };
  if (!config.enabled) return { ...result, skipped: 'Automation is disabled.' };
  if (!config.rules.length) return { ...result, skipped: 'No owner-defined buy or sell rules are configured.' };
  const clock = await broker.clock();
  if (clock.is_open !== true) return { ...result, skipped: 'Regular market session is closed.' };
  for (const rule of config.rules) {
    const response = await broker.quote(rule.symbol), quote = response?.quote;
    const bid = Number(quote?.bp), ask = Number(quote?.ap);
    const price = rule.side === 'buy' ? ask : bid, quoteAt = Date.parse(quote?.t);
    if (!(bid > 0) || !(ask > 0) || !Number.isFinite(bid) || !Number.isFinite(ask) || bid > ask || !Number.isFinite(quoteAt) || at - quoteAt > 60_000 || quoteAt - at > 5_000) {
      result.decisions.push({ ruleId: rule.id, symbol: rule.symbol, state: 'stale-or-missing-quote' });
      continue;
    }
    const triggered = rule.when === 'at-or-below' ? price <= rule.price : price >= rule.price;
    if (!triggered) { result.decisions.push({ ruleId: rule.id, symbol: rule.symbol, state: 'no-signal', price }); continue; }
    // One identity per rule/config revision/local day. Repeated polling and restarts
    // reconcile that same intent rather than adding another order on a persistent signal.
    const fingerprint = createHash('sha256').update(JSON.stringify([mode, config.version, rule.id, dateKey(at)])).digest('hex').slice(0, 32);
    const beforeSubmit = async () => {
      if (!loadConfig) return dryRun ? true : ['Automatic execution requires a fresh policy check.'];
      const current = validateAutomation(await loadConfig(), mode);
      const candidate = current.rules.find(value => value.id === rule.id);
      return current.enabled && current.version === config.version && candidate && ruleIdentity(candidate) === ruleIdentity(rule)
        ? true : ['Automation was disabled or its rule changed during this check.'];
    };
    const execution = await engine.submit({ side: rule.side, symbol: rule.symbol, usd: rule.usd, qty: rule.qty,
      owner: false, requestId: `automation-${fingerprint}`, dryRun, beforeSubmit, reason: `price rule ${rule.id}` });
    result.decisions.push({ ruleId: rule.id, symbol: rule.symbol, state: 'triggered', price, quoteAt: quote.t, execution });
  }
  return result;
}
