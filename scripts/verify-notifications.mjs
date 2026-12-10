#!/usr/bin/env node
// Read-only by default. --send-test sends ONE labeled push to ONE registered device.
// Success requires the expected running build and its worker's correlated background receipt.
import { pathToFileURL } from 'node:url';

export function notificationProof({ update, expectedBuild, deliveries = [], ids = [], background = true }) {
  const buildMatches = !!expectedBuild && update?.bootBuildId === expectedBuild;
  const rows = ids.map(id => deliveries.find(row => row.id === id));
  const shown = rows.length > 0 && rows.every(row => row?.shownAt && (!background || row.shownFront === 0));
  return { verified: buildMatches && shown, buildMatches, background, receipts: rows.filter(Boolean).map(({ id, device, stage, acceptedAt, shownAt, openedAt, shownFront }) => ({ id, device, stage, acceptedAt, shownAt, openedAt, shownFront })) };
}

export async function verifyNotifications({ base = 'http://127.0.0.1:3000', expectedBuild, deviceId, sendTest = false, timeoutMs = 120000, pollMs = 2000, fetchImpl = fetch, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now } = {}) {
  const origin = new URL(base).origin;
  const request = async (path, body) => {
    const r = await fetchImpl(new URL(path, origin), { cache: 'no-store', ...(body ? { method: 'POST', headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || `${path}: HTTP ${r.status}`); return j;
  };
  let update = await request('/local/update-status'), state = await request('/local/notify/status');
  if (!sendTest) return { mode: 'read-only', runningBuild: update.bootBuildId, stagedBuild: update.pendingBuildId, devices: (state.devices ?? []).map(({ id, label, kind, active, lastOkAt }) => ({ id, label, kind, active, lastOkAt })), deliveries: (state.deliveries ?? []).slice(0, 10), verified: false };
  if (!expectedBuild) throw new Error('--send-test requires --expected-build so an older running build cannot pass.');
  if (update.bootBuildId !== expectedBuild) return { verified: false, stage: 'activation-pending', runningBuild: update.bootBuildId, expectedBuild };
  const phone = deviceId ? state.devices?.find(d => d.id === deviceId) : state.devices?.filter(d => d.kind === 'phone' && !d.disabled);
  const device = Array.isArray(phone) ? (phone.length === 1 ? phone[0] : null) : phone;
  if (!device || device.disabled) throw new Error('Select one enabled device with --device ID (or have exactly one enabled phone).');
  const deadline = now() + timeoutMs;
  while (state.devices?.find(d => d.id === device.id)?.active && now() < deadline) { await pause(pollMs); state = await request('/local/notify/status'); }
  if (state.devices?.find(d => d.id === device.id)?.active) return { verified: false, stage: 'waiting-for-background', device: device.label };
  const result = await request('/local/notify/test', { endpoint: device.endpoint });
  const ids = (result.deliveries ?? []).map(row => row.id);
  if (!ids.length) return { verified: false, stage: 'no-correlated-delivery', accepted: result.sent ?? 0 };
  do {
    [update, state] = await Promise.all([request('/local/update-status'), request('/local/notify/status')]);
    const proof = notificationProof({ update, expectedBuild, deliveries: state.deliveries, ids });
    if (proof.verified) return { ...proof, stage: 'background-shown', checkedAt: new Date(now()).toISOString() };
    if (!proof.buildMatches) return { ...proof, stage: 'running-build-changed' };
    if (now() >= deadline) return { ...proof, stage: 'device-display-unconfirmed', accepted: result.sent ?? 0 };
    await pause(pollMs);
  } while (true);
}

async function main() {
  const args = process.argv.slice(2), option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const timeoutMs = Number(option('--timeout-ms') ?? 120000);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300000) throw new Error('--timeout-ms must be between 1000 and 300000.');
  const report = await verifyNotifications({ base: option('--base'), expectedBuild: option('--expected-build'), deviceId: option('--device'), sendTest: args.includes('--send-test'), timeoutMs });
  console.log(JSON.stringify(report, null, 2));
  if (args.includes('--send-test') && !report.verified) process.exitCode = 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
