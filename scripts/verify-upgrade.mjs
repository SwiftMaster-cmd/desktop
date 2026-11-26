import {spawnSync} from 'node:child_process';
import {readFile,realpath} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export const protectedUpgradePaths=new Set(['src/development-review.mjs','src/development-upgrade.mjs','worker/development.mjs','public/development-review.mjs','public/development-upgrade.mjs','scripts/verify-upgrade.mjs','docs/automatic-upgrades.md','package.json','package-lock.json','firebase.config.mjs','database.rules.json','worker/firebase-identity.mjs','scripts/validate-site.mjs']);
export function checkUpgradeDiff(changes){
 const errors=[];if(!changes.length)errors.push('No upgrade changes.');if(changes.length>30)errors.push('More than 30 changed files.');let lines=0;
 for(const c of changes){const path=c.path;
  if(typeof path!=='string'||! /^(public|src|worker|client|scripts|test|docs)\/[A-Za-z0-9_./ -]+$/.test(path)||path.split('/').includes('..')||path.split('/').includes('AGENTS.md')||protectedUpgradePaths.has(path))errors.push('Protected or unsupported path: '+path);
  if(c.binary||c.mode==='120000')errors.push('Binary/symlink changes require owner review: '+path);
  if(path.startsWith('test/')&&c.existed)errors.push('Existing baseline tests cannot be changed by the automatic worker: '+path);
  lines+=Number(c.added)||0;lines+=Number(c.deleted)||0;
 }
 if(lines>3000)errors.push('More than 3000 changed lines.');return {allowed:errors.length===0,errors,files:changes.length,lines};
}
function git(cwd,args){const r=spawnSync('git',['-C',cwd,...args],{encoding:'utf8',maxBuffer:4*1024*1024});if(r.status!==0)throw new Error(r.stderr||'Git validation failed.');return r.stdout.trim();}
async function run(){
 const args=process.argv.slice(2),base=args[args.indexOf('--base')+1],candidate=args[args.indexOf('--candidate')+1];if(!/^[a-f0-9]{40}$/.test(base??'')||!args.includes('--candidate')||!candidate)throw new Error('Use --base FULL_SHA --candidate ISOLATED_WORKTREE.');
 const worktree=await realpath(candidate);if(worktree===await realpath(root))throw new Error('Use an isolated worktree, not the main checkout.');
 if(git(root,['rev-parse','HEAD'])!==base||git(root,['status','--porcelain']))throw new Error('The main checkout changed or has user work. Stop without merging.');
 if(git(worktree,['status','--porcelain']))throw new Error('Commit the isolated candidate before validation.');
 const trusted=git(root,['show',base+':scripts/verify-upgrade.mjs']);if((await readFile(fileURLToPath(import.meta.url),'utf8')).trim()!==trusted)throw new Error('The baseline validator changed. Owner review required.');
 git(worktree,['merge-base','--is-ancestor',base,'HEAD']);const commit=git(worktree,['rev-parse','HEAD']);
 const raw=git(worktree,['diff','--numstat','-z','--no-renames',base,commit]);const tree=new Map(git(worktree,['ls-tree','-r','--format=%(objectmode)\t%(path)',commit]).split('\n').map(l=>l.split('\t').reverse()));
 const changes=raw.split('\0').filter(Boolean).map(line=>{const [added,deleted,...parts]=line.split('\t');const path=parts.join('\t');const exists=spawnSync('git',['-C',root,'cat-file','-e',base+':'+path],{stdio:'ignore'}).status===0;return {path,added,deleted,binary:added==='-'||deleted==='-',mode:tree.get(path),existed:exists};});
 const policy=checkUpgradeDiff(changes);if(!policy.allowed)throw new Error(policy.errors.join('\n'));
 const checks=[];for(const task of [['test'],['run','build'],['run','validate:site']]){const command='npm '+task.join(' '),r=spawnSync('npm',task,{cwd:worktree,encoding:'utf8',maxBuffer:8*1024*1024,timeout:15*60*1000});checks.push({command,passed:r.status===0});process.stderr.write(r.stdout??'');process.stderr.write(r.stderr??'');if(r.status!==0){process.stdout.write(JSON.stringify({commit,policy,checks})+'\n');process.exitCode=1;return;}}
 if(git(worktree,['rev-parse','HEAD'])!==commit||git(worktree,['status','--porcelain'])||git(root,['rev-parse','HEAD'])!==base||git(root,['status','--porcelain']))throw new Error('Source changed during validation. Stop without publishing.');
 process.stdout.write(JSON.stringify({commit,base,policy,checks})+'\n');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))run().catch(e=>{process.stderr.write(e.message+'\n');process.exitCode=1;});
