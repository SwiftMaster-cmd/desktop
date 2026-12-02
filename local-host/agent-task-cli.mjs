#!/usr/bin/env node
import { createAgentCoordination } from './agent-coordination.mjs';

const [command = 'list', ...args] = process.argv.slice(2);
const dataDir = process.env.DESKTOP_COORDINATION_DATA || process.env.DESKTOP_DATA;
let coordination;
try {
  if (!dataDir) throw new Error('DESKTOP_COORDINATION_DATA must point to the private shared task directory.');
  coordination = createAgentCoordination({ dataDir });
  const id = process.env.DESKTOP_TASK_ID, token = process.env.DESKTOP_TASK_TOKEN;
  const own = () => { if (!id || !token) throw new Error('This command needs the current task capability from its launcher.'); };
  let result;
  if (command === 'list') result = coordination.list();
  else if (command === 'context') result = coordination.context(id);
  else if (command === 'show') { if (!id) throw new Error('No current task.'); result = { task: coordination.get(id), history: coordination.history(id) }; }
  else if (command === 'note') { own(); result = coordination.update(id, { summary: args.join(' ') }, { token }); }
  else if (command === 'claim') { own(); if (!args.length) throw new Error('Supply path:/folder/file, record:provider/module/id, or browser:session.'); result = coordination.update(id, { resources: args }, { token }); }
  else if (command === 'finish') { own(); result = coordination.finish(id, args[0], args.slice(1).join(' '), { token }); }
  else throw new Error('Use list, context, show, note, claim, or finish.');
  process.stdout.write((typeof result === 'string' ? result : JSON.stringify(result, null, 2)) + '\n');
} catch (error) {
  process.stderr.write(JSON.stringify({ error: error.message, ...(error.conflicts ? { conflicts: error.conflicts } : {}) }) + '\n');
  process.exitCode = error.status === 409 ? 3 : 1;
} finally { coordination?.close(); }
