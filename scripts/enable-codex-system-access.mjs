#!/usr/bin/env node
// The owner runs this from the laptop terminal. It does not alter the current agent sandbox.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const exec = promisify(execFile);
const probeHostService = () => exec('systemctl', ['--user', 'show', 'bossmans-desktop-local', '--property=ActiveState', '--value'], { encoding: 'utf8', timeout: 5000 });
const reloadHost = () => new Promise((resolveReload, reject) => {
  const child = spawn(process.execPath, [join(root, 'scripts/safe-reload.mjs')], { cwd: root, stdio: 'inherit', env: process.env });
  child.once('error', reject);
  child.once('exit', (code, signal) => code === 0 ? resolveReload() : reject(new Error(`Safe reload did not finish successfully (${signal ?? `exit ${code}`}). The access setting was saved; run the helper again from the host terminal.`)));
});

export function isDesktopServiceCgroup(value) {
  return String(value).split('\n').some(line => {
    const path = line.split(':').slice(2).join(':');
    return path.split('/').includes('bossmans-desktop-local.service');
  });
}

export async function scheduleHostReload({ execCommand = exec } = {}) {
  const unit = `bossmans-desktop-safe-reload-${randomUUID()}`;
  try {
    await execCommand('systemd-run', [
      '--user', '--quiet', '--collect', `--unit=${unit}`, '--property=Type=exec',
      `--working-directory=${root}`,
      `--setenv=DESKTOP_URL=${process.env.DESKTOP_URL ?? 'http://127.0.0.1:3000'}`,
      process.execPath, join(root, 'scripts/safe-reload.mjs'),
    ], { encoding: 'utf8', timeout: 5000 });
  } catch {
    throw new Error('The access setting was saved, but idle-safe reload could not be scheduled. Run this helper from the laptop native terminal.');
  }
  return { unit };
}

export async function reloadCodexHost({
  readCgroup = () => readFile('/proc/self/cgroup', 'utf8'),
  runReload = reloadHost,
  scheduleReload = scheduleHostReload,
} = {}) {
  let cgroup;
  try { cgroup = await readCgroup(); }
  catch { throw new Error('The access setting was saved, but the reload context could not be checked. Run this helper from the laptop native terminal.'); }
  if (isDesktopServiceCgroup(cgroup)) {
    // A Desktop terminal is part of the service being restarted. A transient user unit
    // survives that restart, and scheduling it lets this command return so the terminal can close.
    const scheduled = await scheduleReload();
    return { reloadCompleted: false, reloadScheduled: true, reloadUnit: scheduled.unit };
  }
  await runReload();
  return { reloadCompleted: true, reloadScheduled: false };
}

export function parseSystemAccessArgs(args) {
  if (args.length === 0) return { enabled: true };
  if (args.length === 1 && args[0] === '--disable') return { enabled: false };
  throw new Error('Usage: node scripts/enable-codex-system-access.mjs [--disable]');
}

export async function enableCodexSystemAccess({
  enabled = true,
  dataDir = resolve(process.env.DESKTOP_DATA ?? join(root, '..', 'desktop-local')),
  probe = probeHostService,
  runReload = reloadCodexHost,
  now = () => new Date().toISOString(),
} = {}) {
  if (typeof enabled !== 'boolean') throw new Error('Choose enable or disable for Codex system access.');
  let state;
  try {
    const result = await probe();
    state = String(typeof result === 'string' ? result : result?.stdout ?? '').trim();
  } catch {
    throw new Error('Cannot access the laptop user service. Run this command in a terminal on the laptop; no access setting was changed.');
  }
  if (state !== 'active') throw new Error('The Desktop user service is not active; no access setting was changed.');

  const directory = join(resolve(dataDir), 'codex-chat'), file = join(directory, 'access.json');
  const temporary = file + '.' + randomUUID() + '.tmp';
  const marker = { schema: 1, autoFullAccess: enabled, updatedAt: now() };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, JSON.stringify(marker, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
  const reload = await runReload();
  return { ...marker, file, reloadCompleted: reload?.reloadCompleted ?? true, reloadScheduled: reload?.reloadScheduled ?? false, ...(reload?.reloadUnit ? { reloadUnit: reload.reloadUnit } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await enableCodexSystemAccess(parseSystemAccessArgs(process.argv.slice(2)));
    if (result.reloadScheduled) {
      console.log(`Codex automatic full system access ${result.autoFullAccess ? 'enabled' : 'disabled'} setting saved; idle-safe host reload scheduled (${result.reloadUnit}).`);
      console.log('Close this Desktop Terminal after this command finishes: type exit, or use Close. The host waits for all assistants and terminals to be idle before restarting; activation has not completed yet.');
    } else {
      console.log(`Codex automatic full system access ${result.autoFullAccess ? 'enabled' : 'disabled'}; idle-safe host reload completed. Send the next Codex turn to use the new setting.`);
    }
  } catch (error) {
    console.error('enable-codex-system-access: ' + error.message);
    process.exitCode = 1;
  }
}
