import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPhotos } from './photos.mjs';

test('memories: only look-back photos from earlier years; cards and paperwork are filtered out', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mem-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'key.json'), JSON.stringify({ apiKey: 'k'.repeat(30) }));
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body), y = new Date(b.takenAfter).getUTCFullYear();
    const asset = (id) => ({ id, type: 'IMAGE', originalFileName: id + '.jpg', localDateTime: `${y}-12-30T12:00:00Z` });
    if (url.endsWith('/search/metadata')) return Response.json({ assets: { items: y === 2024 ? ['meal', 'card', 'form'].map(asset) : [] } });
    const neg = /card|document|receipt|brochure|screen/.test(b.query);
    return Response.json({ assets: { items: (neg ? ['card', 'form'] : ['meal', 'card']).map(asset) } });
  };
  const h = createPhotos({ IMMICH_KEY_FILE: join(dir, 'key.json') });
  let code, body; await h({ url: '/local/photos/api/memories?date=2026-12-30', method: 'GET', headers: { host: '127.0.0.1:3000' }, socket: { remoteAddress: '127.0.0.1' } }, { writeHead: (c) => { code = c; }, end: (x) => { body = x; } });
  const j = JSON.parse(body);
  assert.equal(code, 200);
  assert.deepEqual(j.groups.map((g) => [g.year, g.yearsAgo, g.items.map((i) => i.id)]), [[2024, 2, ['meal']]]);
});

test('fun glance: takes the music slot when idle, cycles by score, overlay starts music through the island player', async () => {
  const src = await readFile(new URL('../public/claude-terminal.mjs', import.meta.url), 'utf8');
  assert.match(src, /deck = \[mu, glFun, glHealth/);
  assert.match(src, /c === mu \? mu\.dataset\.s !== 'idle' \|\| glFun\.dataset\.ready !== '1'/);
  assert.match(src, /function funItems\(n, mem, mus, at = new Date\(\), fn = null\)/);
  assert.match(src, /e\.data\.funAct && glanceDock\?\.contains\(f\)/);
  assert.match(src, /getJ\(`\/local\/photos\/api\/memories\?date=/);
});

test('memories: "Not a memory" is saved on the laptop and drops the photo from later memories', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'memh-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'key.json'), JSON.stringify({ apiKey: 'k'.repeat(30) }));
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222';
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body), y = new Date(b.takenAfter ?? '2024-12-30').getUTCFullYear();
    const asset = (id) => ({ id, type: 'IMAGE', originalFileName: id + '.jpg', localDateTime: `${y}-12-30T12:00:00Z` });
    if (url.endsWith('/search/metadata')) return Response.json({ assets: { items: y === 2024 ? [A, B].map(asset) : [] } });
    return Response.json({ assets: { items: /card|document|receipt|brochure|screen/.test(b.query) ? [] : [A, B].map(asset) } });
  };
  const h = createPhotos({ IMMICH_KEY_FILE: join(dir, 'key.json'), PHOTOS_HIDDEN_FILE: join(dir, 'hidden.json') });
  const call = (method, url, body) => new Promise((ok) => { let code; const req = { url, method, headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }, socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } };
    h(req, { writeHead: (c) => { code = c; }, end: (x) => ok([code, JSON.parse(x || '{}')]) }); });
  const ids = async () => (await call('GET', '/local/photos/api/memories?date=2026-12-30'))[1].groups.flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual((await ids()).sort(), [A, B]);
  const [code] = await call('POST', '/local/photos/api/manage', { action: 'memoryHide', ids: [A] });
  assert.equal(code, 200);
  assert.deepEqual(await ids(), [B]);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'hidden.json'), 'utf8')), [A]);
});
