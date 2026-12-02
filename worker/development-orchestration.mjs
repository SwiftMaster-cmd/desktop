// Firebase-authenticated Development Bridge archive. Reported laptop evidence is never a job queue.
import { AppError } from '../src/item.mjs';
import { validateOrchestrationSnapshot } from '../src/development-orchestration.mjs';

export const orchestrationArchiveNotice = 'Laptop-reported development evidence. This archive does not independently verify results, execute cloud jobs, or authorize work on a laptop.';
const fail = (status, message) => { throw new AppError(status, message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const source = value => { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value) || ['__proto__','prototype','constructor'].includes(value)) fail(400, 'Choose a valid orchestration source ID.'); return value; };
const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical(value)))))].map(value => value.toString(16).padStart(2, '0')).join('');

function find(root, sourceId) {
  const sources = root.orchestrationArchives ?? {};
  if (!object(sources)) fail(503, 'The orchestration archive needs repair. Existing evidence was left intact.');
  const archive = Object.hasOwn(sources, sourceId) ? sources[sourceId] : null;
  if (archive && (!object(archive) || !Number.isInteger(archive.version) || archive.version < 1 || !Array.isArray(archive.revisions) || !object(archive.operations) || !object(archive.snapshot) || !Number.isInteger(archive.snapshot.version))) fail(503, 'The orchestration archive needs repair. Existing evidence was left intact.');
  return archive;
}

export function getOrchestrationArchive(root, args) {
  if (!object(args) || Object.keys(args).some(key => key !== 'sourceId')) fail(400, 'Unsupported orchestration archive fields.');
  const sourceId = source(args.sourceId), archive = find(root, sourceId);
  return {
    sourceId, version: archive?.version ?? 0, snapshot: archive?.snapshot ?? null,
    recordedAt: archive?.recordedAt ?? null, snapshotHash: archive?.snapshotHash ?? null,
    history: archive ? [...archive.revisions.map(({ snapshot, ...revision }) => revision), { version: archive.version, snapshotVersion: archive.snapshot.version, recordedAt: archive.recordedAt, snapshotHash: archive.snapshotHash }] : [],
    notice: orchestrationArchiveNotice, executionAuthority: 'none',
  };
}

export async function applyOrchestrationArchive(root, args, { actor = 'assistant', now = new Date().toISOString() } = {}) {
  if (actor !== 'user') fail(403, 'Only the authenticated owner website can synchronize its laptop development archive.');
  if (!object(args) || Object.keys(args).some(key => !['sourceId','expectedVersion','snapshot','requestId'].includes(key))) fail(400, 'Unsupported orchestration archive fields.');
  const sourceId = source(args.sourceId);
  if (!Number.isInteger(args.expectedVersion) || args.expectedVersion < 0) fail(400, 'Read the current archive version before synchronizing.');
  if (typeof args.requestId !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(args.requestId) || ['__proto__','prototype','constructor'].includes(args.requestId)) fail(400, 'Supply a stable synchronization request ID.');
  validateOrchestrationSnapshot(args.snapshot);
  const snapshotHash = await digest(args.snapshot), fingerprint = await digest({ sourceId, expectedVersion: args.expectedVersion, snapshotHash, actor });
  const current = find(root, sourceId), receipt = current && Object.hasOwn(current.operations, args.requestId) ? current.operations[args.requestId] : null;
  if (receipt) {
    if (receipt.fingerprint !== fingerprint) fail(409, 'This synchronization request ID was used for different evidence.');
    return { root, replayed: true, receipt: structuredClone(receipt), archive: getOrchestrationArchive(root, { sourceId }) };
  }
  if ((current?.version ?? 0) !== args.expectedVersion) fail(409, 'The development archive changed. Refresh before synchronizing.');
  if (current && args.snapshot.version <= current.snapshot.version) fail(409, 'Only newer laptop snapshots can replace archived evidence. Reuse the original request ID for a retry.');
  if (!Number.isFinite(Date.parse(now))) fail(400, 'Use a valid synchronization time.');
  if (!current && Object.keys(root.orchestrationArchives ?? {}).length >= 10) fail(413, 'The orchestration source limit has been reached. Existing evidence was not removed.');
  if ((current?.revisions.length ?? 0) >= 1000 || Object.keys(current?.operations ?? {}).length >= 10000) fail(413, 'The orchestration history is full. Existing evidence was not removed.');
  const at = new Date(now).toISOString(), next = structuredClone(root), version = (current?.version ?? 0) + 1;
  const nextReceipt = { fingerprint, version, snapshotVersion: args.snapshot.version, snapshotHash, recordedAt: at };
  const revisions = current ? [...current.revisions, { version: current.version, snapshotVersion: current.snapshot.version, snapshotHash: current.snapshotHash, recordedAt: current.recordedAt, snapshot: current.snapshot }] : [];
  next.orchestrationArchives = {
    ...next.orchestrationArchives,
    [sourceId]: { version, snapshot: structuredClone(args.snapshot), snapshotHash, recordedAt: at, revisions, operations: { ...current?.operations, [args.requestId]: nextReceipt } },
  };
  if (new TextEncoder().encode(JSON.stringify(next)).length > 8_000_000) fail(413, 'Development archive capacity reached. No history was removed; a storage upgrade is needed.');
  return { root: next, replayed: false, receipt: structuredClone(nextReceipt), archive: getOrchestrationArchive(next, { sourceId }) };
}
