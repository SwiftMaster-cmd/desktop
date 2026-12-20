#!/usr/bin/env node
// Owner: save/load/list full Kalshi setups. node scripts/kalshi-setup.mjs save "worked low risk" --book=gabe | load NAME --book=gabe | list
import { homedir } from 'node:os'; import path from 'node:path';
import { saveSetup, loadSetup, listSetups } from '../local-host/kalshi/rulesets.mjs';
const [cmd, name] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const book = (process.argv.find((a) => a.startsWith('--book=')) ?? '--book=owner').slice(7);
if (!/^[a-z0-9_-]+$/.test(book)) throw new Error('bad book');
const home = book === 'owner' ? homedir() : path.join(homedir(), '.local/state/desktop-members', book);
const out = cmd === 'save' ? saveSetup({ name, by: 'owner', from: book, home }) : cmd === 'load' ? loadSetup({ name, home }) : listSetups();
console.log(JSON.stringify(out, null, 2));
