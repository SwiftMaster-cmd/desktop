// Kalshi rule presets and parallel rule sets ("splits").
// Each person's live rules stay in their own rules.json (owner: ~/.local/share/kalshi-bot, a member: their own home).
// Presets are a shared library of named rule snapshots: anyone can publish their rules as a preset; applying one only
// ever changes the applier's own rules, and never approves trading by itself.
// Splits run several rule sets side by side on one account, each on its own share (e.g. 60/40). A split treats its share
// as its own account: every %-of-account cap and the day/week $ caps are scaled by the share, and day/week spend is
// counted per split. Orders name their split (sleeve); without one they use the first split.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

export const presetsFile = (home = homedir()) => path.join(home, '.local/state/desktop-members/_presets.json');
// Never part of a preset: approval and mode stay each person's own decision.
const NOT_SHARED = new Set(['approved', 'mode']);
// Fractions of account value: scaled by the split's share.
const SCALE_PCT = ['maxTotalPct', 'deployTargetPct', 'maxLongshotPct', 'maxTossupPct', 'maxFavoritePct', 'maxParlayPct', 'swingTradePct'];
const SCALE_USD = ['maxDayUSD', 'maxWeekUSD'];
const NAME = /^[a-z0-9][a-z0-9 _-]{0,31}$/i;

function load(file) { try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return { presets: Array.isArray(d.presets) ? d.presets : [] }; } catch { return { presets: [] }; } }
function save(file, d) { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); const tmp = file + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, file); }

/** The shareable part of a rule set: only keys a person may set themselves, never approval or mode. */
export function shareable(rules, settable) {
  return Object.fromEntries(settable.filter((k) => !NOT_SHARED.has(k) && Object.hasOwn(rules, k)).map((k) => [k, rules[k]]));
}

export function listPresets({ file = presetsFile() } = {}) { return load(file).presets.map(({ name, by, at, rules }) => ({ name, by, at, keys: Object.keys(rules).length, rules })); }
export function getPreset(name, { file = presetsFile() } = {}) {
  const p = load(file).presets.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  if (!p) throw new Error(`No preset named "${name}".`);
  return p;
}
/** Publish (or update your own) preset from a rule set. Someone else's preset with that name can't be overwritten. */
export function savePreset({ name, by, rules, settable }, { file = presetsFile(), now = () => Date.now() } = {}) {
  if (!NAME.test(String(name ?? ''))) throw new Error('Preset name: 1-32 letters, numbers, spaces, dashes.');
  if (!by) throw new Error('Who is saving this preset?');
  const d = load(file), i = d.presets.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
  if (i >= 0 && d.presets[i].by !== by) throw new Error(`"${name}" belongs to ${d.presets[i].by}. Pick another name.`);
  const p = { name, by, at: new Date(now()).toISOString(), rules: shareable(rules, settable) };
  if (i >= 0) d.presets[i] = p; else d.presets.push(p);
  if (d.presets.length > 100) throw new Error('Too many presets; delete some first.');
  save(file, d); return p;
}
export function deletePreset(name, by, { file = presetsFile() } = {}) {
  const d = load(file), p = d.presets.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  if (!p) throw new Error(`No preset named "${name}".`);
  if (p.by !== by) throw new Error(`Only ${p.by} can delete "${p.name}".`);
  d.presets = d.presets.filter((x) => x !== p); save(file, d); return { deleted: p.name };
}

/** Splits: [{ name, preset | rules, pct }] → validated snapshot (preset rules are copied so a later preset edit never changes live trading). */
export function buildSplits(list, { settable, file = presetsFile() } = {}) {
  if (!Array.isArray(list) || list.length < 2 || list.length > 6) throw new Error('A split needs 2 to 6 rule sets.');
  const names = new Set(); let total = 0;
  const out = list.map((s, i) => {
    const name = String(s?.name ?? s?.preset ?? '').trim();
    if (!NAME.test(name)) throw new Error(`Split ${i + 1}: give it a name.`);
    if (names.has(name.toLowerCase())) throw new Error(`Split names must differ ("${name}" twice).`); names.add(name.toLowerCase());
    const pct = Number(s?.pct);
    if (!Number.isFinite(pct) || pct <= 0 || pct >= 100 || Math.round(pct * 100) !== pct * 100) throw new Error(`Split "${name}": pct must be between 0 and 100.`);
    total += pct;
    const rules = s.preset ? getPreset(s.preset, { file }).rules : shareable(s.rules ?? {}, settable);
    return { name, pct, ...(s.preset ? { preset: getPreset(s.preset, { file }).name } : {}), rules };
  });
  if (Math.abs(total - 100) > 1e-9) throw new Error(`Split shares must add up to 100 (they add up to ${total}).`);
  return out;
}

/** The rules one order runs under. No splits → the rules exactly as they are (nothing changes for accounts without splits). */
export function effectiveRules(R, sleeve = null) {
  const splits = Array.isArray(R.splits) ? R.splits : [];
  if (!splits.length) { if (sleeve) throw new Error(`No splits are set, so there is no "${sleeve}" rule set.`); return R; }
  const s = sleeve ? splits.find((x) => x.name.toLowerCase() === String(sleeve).toLowerCase()) : splits[0];
  if (!s) throw new Error(`No split named "${sleeve}". Splits: ${splits.map((x) => x.name).join(', ')}.`);
  const f = s.pct / 100, out = { ...R, ...s.rules, approved: R.approved, mode: R.mode, splits, sleeve: s.name, sleeveShare: s.pct };
  for (const k of SCALE_PCT) if (out[k] != null) out[k] = Math.round(out[k] * f * 100) / 100;
  for (const k of SCALE_USD) if (out[k] != null) out[k] = Math.round(out[k] * f * 100) / 100;
  return out;
}

// Saved setups: a full snapshot of one account's rules (incl. splits) and hunt plan, loadable later by name.
// Loading keeps the target's own approval and mode; everything else is replaced by the snapshot.
export const setupsFile = (home = homedir()) => path.join(home, '.local/state/desktop-members/_setups.json');
const rulesPath = (home) => path.join(home, '.local/share/kalshi-bot/rules.json');
const planPath = (home) => path.join(home, '.local/share/kalshi-bot/hunt-plan.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { const tmp = f + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, f); };
export function listSetups({ file = setupsFile() } = {}) { return (readJson(file, {}).setups ?? []).map(({ name, by, from, at }) => ({ name, by, from, at })); }
export function saveSetup({ name, by, from, home }, { file = setupsFile(), now = () => Date.now() } = {}) {
  if (!NAME.test(String(name ?? ''))) throw new Error('Setup name: 1-32 letters, numbers, spaces, dashes.');
  const raw = readJson(rulesPath(home), null); if (!raw) throw new Error('No rules to save.');
  const rules = Object.fromEntries(Object.entries(raw).filter(([k]) => !NOT_SHARED.has(k)));
  const d = { setups: readJson(file, {}).setups ?? [] }, i = d.setups.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
  const s = { name, by, from, at: new Date(now()).toISOString(), rules, plan: readJson(planPath(home), {}) };
  if (i >= 0) d.setups[i] = s; else d.setups.push(s);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); writeJson(file, d); return { name, from, at: s.at, keys: Object.keys(rules).length };
}
export function loadSetup({ name, home }, { file = setupsFile() } = {}) {
  const s = (readJson(file, {}).setups ?? []).find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  if (!s) throw new Error(`No setup named "${name}".`);
  const cur = readJson(rulesPath(home), {});
  writeJson(rulesPath(home), { ...s.rules, approved: cur.approved === true, mode: cur.mode ?? 'live' });
  writeJson(planPath(home), s.plan ?? {});
  return { loaded: s.name, from: s.from, savedAt: s.at };
}
