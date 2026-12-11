#!/usr/bin/env node
// Real chat controllers + scripted Local stream. No connected assistants or private data.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'local-chat-verify-'));
const reports = new Map(), holds = new Map();
const pixel = Buffer.from('R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', 'base64');
const release = key => { const response = holds.get(key); if (response && !response.writableEnded) { response.writeHead(200, { 'content-type': 'image/gif' }); response.end(pixel); } holds.delete(key); };
const html = key => `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>html,body{height:100%;margin:0}body{display:block;padding:12px;background:#000;box-sizing:border-box}#claude-screen{display:flex;width:100%;height:calc(100vh - 24px);min-height:0;box-sizing:border-box}</style></head><body><section id="claude-screen" class="claude-screen"></section><script type="module" src="/local-chat-fixture.mjs"></script><img hidden src="/hold?key=${key}" alt=""></body></html>`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://qa.invalid'), key = url.searchParams.get('key');
  if (url.pathname === '/report') {
    let text = ''; req.on('data', chunk => { text += chunk; }); req.on('end', () => {
      try { reports.set(key, JSON.parse(text)); } catch { reports.set(key, { errors: ['Invalid report'] }); }
      res.end('ok'); setTimeout(() => release(key), 150);
    }); return;
  }
  if (url.pathname === '/hold') { holds.set(key, res); const timer = setTimeout(() => release(key), 20000); res.once('close', () => clearTimeout(timer)); return; }
  if (url.pathname === '/page') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html(key)); return; }
  if (url.pathname.startsWith('/local/')) { res.writeHead(204); res.end(); return; }
  const known = {
    '/local-chat-fixture.mjs': path.join(root, 'scripts/qa/local-chat-fixture.mjs'),
    '/fixtures.mjs': path.join(root, 'twin/fixtures.mjs'),
  };
  const file = known[url.pathname] ?? path.resolve(root, 'public', '.' + url.pathname);
  if (!known[url.pathname] && !file.startsWith(path.join(root, 'public') + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (error, content) => {
    if (error) { res.writeHead(404); res.end(); return; }
    const type = file.endsWith('.mjs') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type }); res.end(content);
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
let failed = 0;
try {
  const selectedWidths = process.argv.slice(2).map(Number);
  for (const width of selectedWidths.length ? selectedWidths : [320, 390, 900]) {
    const key = `local-${width}`, screenshot = path.join(output, `${key}.png`), profile = path.join(output, `profile-${width}`);
    fs.mkdirSync(profile);
    const exit = await new Promise(resolve => {
      const child = spawn('firefox', ['--headless', '--no-remote', '--profile', profile, '--screenshot', screenshot, `--window-size=${width},760`, `http://127.0.0.1:${port}/page?key=${key}`], { stdio: 'ignore' });
      const timeout = setTimeout(() => child.kill(), 30000);
      child.on('error', error => { clearTimeout(timeout); resolve({ error: error.message }); });
      child.on('exit', (code, signal) => { clearTimeout(timeout); resolve({ code, signal }); });
    });
    const report = reports.get(key) ?? { errors: ['No report from browser'], exit };
    if (!fs.existsSync(screenshot)) report.errors.push('No screenshot saved');
    fs.writeFileSync(path.join(output, `${key}.json`), JSON.stringify(report, null, 2));
    if (report.errors.length) failed++;
    console.log(`${report.errors.length ? 'FAIL' : 'ok'} ${width}px: ${report.passed?.length ?? 0} checks${report.errors.length ? '\n' + report.errors.join('\n') : ''}`);
  }
} finally { for (const key of holds.keys()) release(key); server.close(); }
console.log(`Screenshots and reports: ${output}`);
process.exitCode = failed ? 1 : 0;
