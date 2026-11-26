import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBottomTools,moveBottomTool,activeBottomTool} from '../src/bottom-navigation.mjs';
const allowed=['settings','notes','reminders','calendar','context','development','radar'];
test('new bottom bar omits Notes/Plan by default, respects removal and rejects stale or duplicate tools',()=>{
 assert.deepEqual(normalizeBottomTools(null,allowed),['settings']);
 assert.deepEqual(normalizeBottomTools([],allowed),[]);
 assert.deepEqual(normalizeBottomTools(['context','home','unknown','context',42,'development','tools','radar','settings'],allowed),['context','development','radar']);
 assert.deepEqual(normalizeBottomTools(['reminders'],['settings','notes']),[]);
});
test('reordering shortcuts preserves chosen tools and honors boundaries',()=>{
 const pins=['settings','development','radar'];
 assert.deepEqual(moveBottomTool(pins,'radar',-1),['settings','radar','development']);
 assert.deepEqual(moveBottomTool(pins,'settings',-1),pins);
 assert.deepEqual(moveBottomTool(pins,'radar',1),pins);
 assert.deepEqual(moveBottomTool(pins,'unknown',-1),pins);
 assert.deepEqual(pins,['settings','development','radar']);
});
test('custom tools select their own tab instead of Tools; notes fallback does not override an explicit pin',()=>{
 const pins=['context','notes','trash'];
 assert.equal(activeBottomTool('context',pins),'context');
 assert.equal(activeBottomTool('calendar',pins),'tools');
 assert.equal(activeBottomTool('Work',pins,['Work','trash']),'notes');
 assert.equal(activeBottomTool('trash',pins,['Work','trash']),'trash');
 assert.equal(activeBottomTool('home',pins),'home');
 assert.equal(activeBottomTool('tools',pins),'tools');
});
