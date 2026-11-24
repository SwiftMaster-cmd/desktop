import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeUIPreferences,defaultUIPreferences,resolveUITheme} from '../src/ui-preferences.mjs';
test('Invalid or old preference data falls back safely without accepting arbitrary styles',()=>{
 for(const input of [null,[],42,'dark'])assert.deepEqual(normalizeUIPreferences(input),defaultUIPreferences);
 assert.deepEqual(normalizeUIPreferences({theme:'url(secret)',accent:'red',textSize:999,density:'tiny',reduceMotion:'false'}),defaultUIPreferences);
});
test('System theme tracks device appearance while explicit choices remain stable',()=>{
 const system=normalizeUIPreferences({theme:'system',accent:'ocean',textSize:'largest',density:'compact',reduceMotion:true});
 assert.equal(resolveUITheme(system,true),'dark');assert.equal(resolveUITheme(system,false),'light');
 assert.equal(resolveUITheme({...system,theme:'light'},true),'light');assert.equal(system.textSize,'largest');assert.equal(system.reduceMotion,true);
});
