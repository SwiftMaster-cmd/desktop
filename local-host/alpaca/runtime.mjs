import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AlpacaClient } from './client.mjs';
import { createEngine } from './engine.mjs';
import { collectReport, writeReport } from './reports.mjs';
import { runAutomation, validateAutomation } from './automation.mjs';
import { createPaperBooks } from './books.mjs';
import { createPartnerPolicy } from './partner-policy.mjs';

const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const envValues = text => Object.fromEntries(text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#') && line.includes('=')).map(line => {
  const at = line.indexOf('=');
  return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/^(["'])(.*)\1$/, '$2')];
}));

export async function createTradingRuntime({ home = homedir(), botDir = join(home, '.local/share/alpaca-bot'), stateDir = join(home, '.local/state/alpaca-bot'), paper = false, fetchImpl = fetch, now = () => Date.now() } = {}) {
  const rulesFile = join(botDir, paper ? 'paper-rules.json' : 'rules.json');
  const loadRules = async () => {
    let rules;
    try { rules = await readJson(rulesFile); } catch { throw new Error('Trading rules are missing or invalid. Execution remains disabled.'); }
    if (!['paper', 'live'].includes(rules.mode) || (paper && rules.mode !== 'paper')) throw new Error('Rules must select exactly paper or live mode.');
    return rules;
  };
  const rules = await loadRules(), mode = rules.mode;
  const selectedState = mode === 'paper' ? join(stateDir, 'paper') : stateDir;
  let keyId, secretKey;
  try {
    const env = envValues(await readFile(join(home, 'Vault', mode === 'paper' ? 'alpaca-paper.env' : 'alpaca-live.env'), 'utf8'));
    keyId = env[mode === 'paper' ? 'ALPACA_PAPER_KEY_ID' : 'ALPACA_LIVE_KEY_ID'];
    secretKey = env[mode === 'paper' ? 'ALPACA_PAPER_SECRET' : 'ALPACA_LIVE_SECRET'];
  } catch { /* A separately configured paper connection is also supported below. */ }
  if (mode === 'paper' && (!keyId || !secretKey)) {
    try {
      const credentials = await readJson(join(home, '.config/alpaca-connector/credentials.json'));
      if (credentials.mode === 'paper') { keyId = credentials.keyId; secretKey = credentials.secretKey; }
    } catch { /* Never substitute live credentials for a paper connection. */ }
  }
  if (!keyId || !secretKey) throw new Error(`${mode === 'paper' ? 'Paper' : 'Live'} Alpaca credentials are not installed. Enter them only through private setup, never in chat.`);
  const broker = new AlpacaClient({ mode, keyId, secretKey, fetchImpl });
  const engine = await createEngine({ broker, loadRules, stateDir: selectedState, now });
  const partnerPolicy = createPartnerPolicy({ home, botDir, now });
  let booksPromise;
  const books = async () => {
    if (mode !== 'paper') throw new Error('Partner books are available only in the paper account.');
    return booksPromise ??= createPaperBooks({ broker, stateDir: selectedState, now, loadRules: () => partnerPolicy.executionRules(),
      engine: { async submit(input) {
        const scopedRules = async () => {
          const r = await partnerPolicy.executionRules(input.symbol);
          const account = await broker.account();
          if (!r.accountId) throw new Error("Trading isn't switched on for the paper books yet. The owner runs once: alpaca book enable --paper");
          if (account.id !== r.accountId) throw new Error('Paper partner policy belongs to a different account.');
          return r;
        };
        const scoped = await createEngine({ broker, loadRules: scopedRules, stateDir: selectedState, now });
        return scoped.submit(input);
      } } });
  };
  const automationFile = join(botDir, mode === 'paper' ? 'paper-automation.json' : 'automation.json');
  const loadAutomation = async () => {
    try { return validateAutomation(await readJson(automationFile), mode); }
    catch (error) { if (error.code === 'ENOENT') return { schemaVersion: 1, version: 1, mode, enabled: false, rules: [] }; throw error; }
  };
  const automationStatus = async () => {
    const config = await loadAutomation(), current = await loadRules();
    return { enabled: config.enabled, configuredRules: config.rules.length, mode, rulesApproved: current.approved === true,
      automaticSellingAllowed: current.sell?.allowed === true, allowedSymbols: current.allowedSymbols,
      buyLimits: current.buy, marketHoursOnly: current.marketHoursOnly, noMargin: current.noMargin,
      payday: current.payday, stopped: await readFile(join(selectedState, 'STOPPED'), 'utf8').then(() => true, error => {
        if (error.code === 'ENOENT') return false;
        throw new Error('The stop-switch state could not be verified.');
      }) };
  };
  return { broker, engine, books, partnerPolicy, mode, stateDir: selectedState, loadRules, loadAutomation, automationStatus,
    async automation({ dryRun = true } = {}) { return runAutomation({ broker, engine, config: await loadAutomation(), mode, loadConfig: loadAutomation, now, dryRun }); },
    async report({ days = 30, save = false } = {}) {
      const report = await collectReport({ broker, mode, now, days, automation: await automationStatus() });
      if (save) {
        const directory = join(selectedState, 'reports');
        const complete = !report.errors.length && Object.values(report.coverage).filter(value => typeof value === 'boolean').every(Boolean);
        await writePrivateJson(join(directory, complete ? `history/${report.asOf.replace(/[:.]/g, '-')}.json` : 'last-attempt.json'), report);
        // A failed provider read must not silently replace the last complete report.
        let existing = false;
        try { await readFile(join(directory, 'latest.json'), 'utf8'); existing = true; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        // An unfunded account can legitimately have no equity history yet. Its first
        // account/holdings snapshot is still useful, with the missing coverage visible.
        if (complete || (!existing && report.coverage.account && report.coverage.positions)) await writeReport({ report, directory });
      }
      return report;
    },
  };
}

export async function writePrivateJson(file, value) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await rename(temp, file);
}
