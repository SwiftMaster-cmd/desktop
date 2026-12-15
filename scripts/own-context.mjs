#!/usr/bin/env node
// Owner-held context (owner, 2026-12-15: "sync Claude Code's session context to Desktop so when I switch accounts or use another
// agent, I own the context, not Claude"). Copies what each assistant knows into one agent-neutral folder Desktop owns:
//   <data>/context/memory/*.md            Claude's memory files (the facts and preferences it keeps about the owner)
//   <data>/context/sessions/<agent>/*.md  every Claude Code and Codex conversation as plain text (what was said, not tool dumps)
//   <data>/context/OWNER_CONTEXT.md       one file any agent can read first: all memory facts + the recent conversations list
//   <data>/context/index.json             machine-readable list
// One-way, incremental (unchanged sources are skipped), private (0700/0600), outside Git. Likely secrets are redacted.
// Usage: node scripts/own-context.mjs [--data DIR]   (a systemd user timer runs it every 15 minutes)
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REDACT = [/sk-ant-[A-Za-z0-9_-]{10,}/g, /\bsk-[A-Za-z0-9_-]{20,}/g, /\bgh[pousr]_[A-Za-z0-9]{20,}/g, /\bAKIA[A-Z0-9]{16}\b/g, /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, /\b(?:api[_-]?key|secret|token|password|passwd|bearer)\b(["'\s:=]+)[A-Za-z0-9_.\/+=-]{12,}/gi, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g];
export const redact = s => REDACT.reduce((t, re) => t.replace(re, (m, sep) => typeof sep === 'string' && /^["'\s:=]+$/.test(sep) ? m.slice(0, m.indexOf(sep) + sep.length) + '[redacted]' : '[redacted]'), s);

const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b && (b.type === 'text' || b.type === 'input_text' || b.type === 'output_text') && typeof b.text === 'string').map(b => b.text).join('\n') : '';
// System-injected blocks are context plumbing, not conversation.
const clean = t => t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<(command-[a-z]+|local-command-stdout)>[\s\S]*?<\/\1>/g, '').trim();

/** Claude Code transcript (.jsonl) → { id, title, cwd, start, end, turns:[{role, at, text}] } */
export function parseClaude(lines) {
  const turns = []; let id = null, cwd = null, title = null;
  for (const l of lines) {
    let r; try { r = JSON.parse(l); } catch { continue; }
    id ??= r.sessionId; cwd ??= r.cwd; if (r.type === 'summary' && r.summary) title = r.summary;
    if ((r.type !== 'user' && r.type !== 'assistant') || r.isMeta || r.isSidechain) continue;
    const text = clean(textOf(r.message?.content)); if (!text) continue;
    turns.push({ role: r.type, at: r.timestamp ?? null, text });
  }
  return { id, cwd, title: title ?? turns.find(t => t.role === 'user')?.text.split('\n')[0].slice(0, 90) ?? null, turns };
}
/** Codex rollout (.jsonl) → same shape. Skips developer/system instructions, reasoning and tool traffic. */
export function parseCodex(lines) {
  const turns = []; let id = null, cwd = null;
  for (const l of lines) {
    let r; try { r = JSON.parse(l); } catch { continue; }
    const p = r.payload ?? {};
    if (r.type === 'session_meta') { id ??= p.id; cwd ??= p.cwd; if (p.thread_source === 'subagent') return { id, cwd, sub: true, turns: [] }; continue; }
    if (r.type !== 'response_item' || p.type !== 'message' || !['user', 'assistant'].includes(p.role)) continue;
    const text = clean(textOf(p.content)); if (!text || /^<(environment_context|user_instructions|permissions)/.test(text)) continue;
    turns.push({ role: p.role, at: r.timestamp ?? null, text });
  }
  return { id, cwd, title: turns.find(t => t.role === 'user')?.text.split('\n')[0].slice(0, 90) ?? null, turns };
}
const toMd = (agent, s) => [`# ${s.title ?? 'Untitled'}`, '', `- agent: ${agent}`, `- session: ${s.id}`, `- folder: ${s.cwd ?? '?'}`, `- from: ${s.turns[0]?.at ?? '?'}`, `- to: ${s.turns.at(-1)?.at ?? '?'}`, '',
  ...s.turns.map(t => `## ${t.role === 'user' ? 'Owner' : agent} · ${t.at ?? ''}\n\n${redact(t.text)}\n`)].join('\n');

function walk(dir, ext, out = []) { let es = []; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; } for (const e of es) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p, ext, out); else if (e.name.endsWith(ext)) out.push(p); } return out; }
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f + '.tmp', s, { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };

export function syncOwnerContext({ home = homedir(), out = path.resolve(process.env.DESKTOP_DATA ?? path.join(here, '../../desktop-local'), 'context') } = {}) {
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const STATE = path.join(out, '.state.json'); let st = {}; try { st = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch {}
  const index = []; let changed = 0;
  const sources = [
    ...walk(path.join(home, '.claude/projects'), '.jsonl').filter(f => !f.includes('/subagents/') && !f.includes('/tool-results/')).map(f => ['claude', f, parseClaude]),
    ...walk(path.join(home, '.codex/sessions'), '.jsonl').map(f => ['codex', f, parseCodex]),
  ];
  for (const [agent, f, parse] of sources) {
    let stat; try { stat = fs.statSync(f); } catch { continue; }
    const prev = st[f];
    if (prev && prev.mtime === stat.mtimeMs && prev.size === stat.size) { if (prev.entry) index.push(prev.entry); continue; }
    const s = parse(fs.readFileSync(f, 'utf8').split('\n'));
    let entry = null;
    if (!s.sub && s.id && s.turns.some(t => t.role === 'user')) {
      const day = (s.turns[0].at ?? '').slice(0, 10) || 'undated', rel = `sessions/${agent}/${day}-${s.id}.md`;
      write(path.join(out, rel), toMd(agent === 'claude' ? 'Claude' : 'Codex', s)); changed++;
      entry = { agent, id: s.id, title: redact(s.title ?? ''), cwd: s.cwd, from: s.turns[0].at, to: s.turns.at(-1).at, turns: s.turns.length, file: rel };
      index.push(entry);
    }
    st[f] = { mtime: stat.mtimeMs, size: stat.size, entry };
  }
  // Memory: the facts the assistants keep about the owner (Claude's file memory; copied verbatim, redacted).
  const memDirs = walk(path.join(home, '.claude/projects'), '.md').filter(f => /\/memory\/[^/]+\.md$/.test(f));
  const mem = [];
  for (const f of memDirs) { const body = redact(fs.readFileSync(f, 'utf8')); const name = path.basename(f); write(path.join(out, 'memory', name), body); if (name !== 'MEMORY.md') mem.push({ name, body }); }
  index.sort((a, b) => String(b.to).localeCompare(String(a.to)));
  write(path.join(out, 'index.json'), JSON.stringify({ updatedAt: new Date().toISOString(), sessions: index, memory: mem.map(m => m.name) }, null, 1));
  const strip = b => b.replace(/^---[\s\S]*?---\n/, '').trim();
  write(path.join(out, 'OWNER_CONTEXT.md'), [
    '# Owner context (owned by the owner, kept by Desktop)', '',
    'Read this first, whichever assistant or account you are. It is a copy of what earlier assistants learned about the owner and',
    'their projects. Facts reflect when they were written: verify files, numbers and live state before acting on them.', '',
    `Updated ${new Date().toISOString()} · ${index.length} conversations · ${mem.length} memory notes. Full text: sessions/<agent>/*.md`, '',
    '## What the assistants know', '', ...mem.map(m => `### ${m.name.replace(/\.md$/, '')}\n\n${strip(m.body)}\n`),
    '## Recent conversations', '', ...index.slice(0, 60).map(e => `- ${String(e.to ?? '').slice(0, 16)} · ${e.agent} · ${e.title} — ${e.file}`),
  ].join('\n'));
  fs.writeFileSync(STATE, JSON.stringify(st), { mode: 0o600 });
  return { out, sessions: index.length, changed, memory: mem.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--data');
  console.log(JSON.stringify(syncOwnerContext(i > 0 ? { out: path.resolve(process.argv[i + 1], 'context') } : {})));
}
