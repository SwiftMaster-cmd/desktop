import test from 'node:test';
import assert from 'node:assert/strict';
import {paginateText,packPageHeights} from '../src/presence-pagination.mjs';
test('a long note begins below its heading and preserves exact source text through the final page',()=>{
 const source='A complete synthetic paragraph with spaces.\n\n'.repeat(30)+'END',parts=paginateText(source,s=>s.length<=100,s=>s.length<=60);
 const pages=packPageHeights([40,...parts.map(s=>s.length)],100);
 assert.ok(pages[0].length>1,'the first page must include text after the heading');assert.ok(parts[0].length<=60);assert.ok(parts.slice(1).every(s=>s.length<=100));assert.equal(parts.join(''),source);assert.match(parts.at(-1),/END$/);
});
test('first-page fitting is used once while full pages retain whole grapheme clusters',()=>{
 const segmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'}),count=s=>[...segmenter.segment(s)].length,source='👩🏽‍💻'.repeat(21);
 const parts=paginateText(source,s=>count(s)<=8,s=>count(s)<=3);
 assert.deepEqual(parts.map(count),[3,8,8,2]);assert.equal(parts.join(''),source);
});
test('a remainder without one readable unit falls back to a full page without discarding source text',()=>{
 const source='Read every character.\n  Last line.';const parts=paginateText(source,s=>s.length<=12,()=>false);
 assert.equal(parts.join(''),source);assert.ok(parts.every(s=>s.length<=12));assert.ok(parts[0].length>0);
 assert.throws(()=>paginateText(source,()=>false,()=>false),/readable/);
});
test('uniform callers retain their original lossless pagination and an empty source needs no measurement',()=>{
 const source='one two three four five six seven eight nine';assert.deepEqual(paginateText(source,s=>s.length<=12),paginateText(source,s=>s.length<=12,s=>s.length<=12));
 assert.deepEqual(paginateText('',()=>{throw Error('unexpected measurement');},()=>{throw Error('unexpected measurement');}),[]);
});
test('a permissive first-page predicate cannot override the full readable-page bound',()=>{
 const source='A very long unbroken source: '+ 'x'.repeat(100),parts=paginateText(source,s=>s.length<=17,()=>true);
 assert.equal(parts.join(''),source);assert.ok(parts.every(s=>s.length<=17));
});
