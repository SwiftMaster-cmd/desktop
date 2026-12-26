import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,readFile,readdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createMusic,safeTrackName} from '../local-host/music.mjs';

const listen=server=>new Promise(r=>server.listen(0,'127.0.0.1',()=>r(server.address().port)));
const md5=s=>createHash('md5').update(s).digest('hex');

async function rig(){
 const seen=[],dir=await mkdtemp(join(tmpdir(),'music-test-'));
 const fake=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://x'),q=u.searchParams,name=u.pathname.replace('/rest/','').replace('.view','');seen.push({name,q:u.search,range:req.headers.range});
  const ok=q.get('u')==='me'&&q.get('t')===md5('pw'+q.get('s'));
  const send=body=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({'subsonic-response':ok?{status:'ok',version:'1.16.1',...body}:{status:'failed',error:{code:40,message:'Wrong username or password'}}}));};
  if(name==='stream'){res.writeHead(206,{'content-type':'audio/mpeg','content-range':'bytes 0-3/10','accept-ranges':'bytes'});return res.end('ABCD');}
  if(name==='getAlbumList2')return send({albumList2:{album:[{id:'al1',name:'Tape',artist:'Me',year:2024,coverArt:'al-al1',songCount:2,playCount:3}]}});
  if(name==='getAlbum')return send({album:{id:'al1',name:'Tape',artist:'Me',song:[{id:'s1',title:'One',track:1,duration:61,playCount:2,starred:'2026-01-01'},{id:'s2',title:'Two',track:2,duration:62}]}});
  if(name==='getScanStatus')return send({scanStatus:{scanning:false,count:2}});
  send({});
 });
 const fp=await listen(fake),root=join(dir,'data'),music=join(dir,'Music');
 const handler=createMusic({NAVIDROME_URL:`http://127.0.0.1:${fp}`,NAVIDROME_LOGIN_FILE:join(dir,'login.json'),MUSIC_DIR:music,DATA_DIR:root});
 const app=http.createServer((req,res)=>handler(req,res).then(h=>{if(!h){res.writeHead(404);res.end('x');}}));
 const ap=await listen(app),host=`127.0.0.1:${ap}`;
 const call=(path,opt={})=>fetch(`http://${host}${path}`,{...opt,headers:{origin:`http://${host}`,...(opt.headers??{})}});
 return {seen,dir,music,call,close:()=>{fake.close();app.close();}};
}

test('track names: audio only, no paths, no odd characters',()=>{
 assert.equal(safeTrackName('Song.mp3'),'Song.mp3');
 assert.equal(safeTrackName('../../etc/passwd.mp3'),'passwd.mp3');
 assert.equal(safeTrackName('C:\\Music\\a b.FLAC'),'a b.FLAC');
 assert.equal(safeTrackName('notes.txt'),null);
 assert.equal(safeTrackName('.mp3'),null);
 assert.equal(safeTrackName(''),null);
});

test('not connected until a login is saved; a wrong login is refused and not saved',async()=>{
 const t=await rig();
 try{
  assert.deepEqual(await (await t.call('/local/music/api/status')).json(),{connected:false,reason:'nologin'});
  assert.equal((await t.call('/local/music/api/albums')).status,401);
  const bad=await t.call('/local/music/api/login',{method:'POST',body:JSON.stringify({user:'me',password:'nope'})});
  assert.equal(bad.status,400);
  assert.deepEqual(await (await t.call('/local/music/api/status')).json(),{connected:false,reason:'nologin'});
  const good=await t.call('/local/music/api/login',{method:'POST',body:JSON.stringify({user:'me',password:'pw'})});
  assert.equal(good.status,200);
  assert.equal(((await stat(join(t.dir,'login.json'))).mode&0o777),0o600);
  assert.deepEqual(await (await t.call('/local/music/api/status')).json(),{connected:true,songs:2,scanning:false});
 }finally{t.close();}
});

test('library, album, play counts, stream ranges and repeated ids',async()=>{
 const t=await rig();
 try{
  await t.call('/local/music/api/login',{method:'POST',body:JSON.stringify({user:'me',password:'pw'})});
  const list=await (await t.call('/local/music/api/albums?type=recent')).json();
  assert.deepEqual(list.albums[0],{id:'al1',name:'Tape',artist:'Me',year:2024,art:'al-al1',songs:2,plays:3,starred:false});
  assert.equal((await t.call('/local/music/api/albums?type=bogus')).status,400);
  const al=await (await t.call('/local/music/api/album/al1')).json();
  assert.equal(al.songList.length,2);assert.equal(al.songList[0].starred,true);assert.equal(al.songList[0].plays,2);
  const s=await t.call('/local/music/stream/s1',{headers:{range:'bytes=0-3'}});
  assert.equal(s.status,206);assert.equal(await s.text(),'ABCD');
  assert.equal(t.seen.findLast(x=>x.name==='stream').range,'bytes=0-3');
  await t.call('/local/music/api/manage',{method:'POST',body:JSON.stringify({action:'star',ids:['s1','s2','bad id!']})});
  const star=t.seen.findLast(x=>x.name==='star');
  assert.deepEqual(new URLSearchParams(star.q).getAll('id'),['s1','s2']);
  await t.call('/local/music/api/manage',{method:'POST',body:JSON.stringify({action:'scrobble',ids:['s1'],now:true})});
  assert.equal(new URLSearchParams(t.seen.findLast(x=>x.name==='scrobble').q).get('submission'),'false');
  await t.call('/local/music/api/manage',{method:'POST',body:JSON.stringify({action:'scrobble',ids:['s1']})});
  assert.equal(new URLSearchParams(t.seen.findLast(x=>x.name==='scrobble').q).get('submission'),'true');
  assert.equal((await t.call('/local/music/api/manage',{method:'POST',body:JSON.stringify({action:'nope',ids:['s1']})})).status,400);
 }finally{t.close();}
});

test('upload saves audio into Music/Uploads, keeps both copies of a repeat, refuses other files and triggers a scan',async()=>{
 const t=await rig();
 try{
  await t.call('/local/music/api/login',{method:'POST',body:JSON.stringify({user:'me',password:'pw'})});
  const put=(name,body)=>t.call('/local/music/api/upload?name='+encodeURIComponent(name),{method:'POST',body,headers:{'content-type':'application/octet-stream'}});
  const a=await put('../../Evil Song.mp3','ID3-data-one');
  assert.equal(a.status,200);assert.equal((await a.json()).name,'Evil Song.mp3');
  const b=await put('Evil Song.mp3','ID3-data-two');
  assert.equal((await b.json()).name,'Evil Song (2).mp3');
  assert.equal((await put('virus.exe','x')).status,400);
  const files=(await readdir(join(t.music,'Uploads'))).sort();
  assert.deepEqual(files,['Evil Song (2).mp3','Evil Song.mp3']);
  assert.equal(await readFile(join(t.music,'Uploads','Evil Song.mp3'),'utf8'),'ID3-data-one');
  await new Promise(r=>setTimeout(r,100));
  assert.ok(t.seen.some(x=>x.name==='startScan'));
 }finally{t.close();}
});

test('the page and routes are owner-only and local',async()=>{
 const t=await rig();
 try{
  const page=await t.call('/local/music');
  assert.equal(page.status,200);assert.match(await page.text(),/<title>Music<\/title>/);
  const cross=await t.call('/local/music/api/login',{method:'POST',body:'{}',headers:{origin:'https://evil.example'}});
  assert.equal(cross.status,403);
  const viaCf=await t.call('/local/music/api/status',{headers:{'cf-ray':'1'}});
  assert.equal(viaCf.status,403);
 }finally{t.close();}
});

test('the page script parses and keeps its hidden panels hidden',async()=>{
 const {MUSIC_PAGE}=await import('../local-host/music-page.mjs');
 const script=MUSIC_PAGE.split('<script>')[1].split('</script>')[0];
 assert.doesNotThrow(()=>new Function(script));
 assert.match(MUSIC_PAGE,/\[hidden\]\{display:none!important\}/); // #grid sets display:grid, which would otherwise show it under an open album
 assert.ok(!MUSIC_PAGE.includes('${'));
});
