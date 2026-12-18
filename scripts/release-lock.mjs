// One production release at a time, across every clone and worktree of this repository.
// The lock is a directory in the shared git directory, so all worktrees see the same one.
//   node scripts/release-lock.mjs acquire <session>   take the lock (clears one older than 30 minutes)
//   node scripts/release-lock.mjs release <session>   give it back (--force releases someone else's)
//   node scripts/release-lock.mjs status
import {mkdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {hostname} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const STALE_MS=30*60*1000;

export function lockPath(){
  const r=spawnSync('git',['rev-parse','--git-common-dir'],{encoding:'utf8'});
  if(r.status!==0)throw new Error('Not inside the ACS git repository.');
  return join(resolve(r.stdout.trim()),'acs-release.lock');
}

export function defaultSession(){
  return process.env.ACS_RELEASE_SESSION||`${process.env.USER||'user'}@${hostname()}:${process.pid}`;
}

export function readLock(path=lockPath()){
  let started;
  try{started=statSync(path).mtimeMs;}catch{return null;}
  let info={};
  try{info=JSON.parse(readFileSync(join(path,'owner.json'),'utf8'));}catch{}
  const at=Date.parse(info.time)||started;
  return {session:info.session||'(unknown)',time:new Date(at).toISOString(),age:Date.now()-at};
}

export function acquire(session,path=lockPath()){
  for(let attempt=0;attempt<2;attempt++){
    try{
      mkdirSync(path);
      writeFileSync(join(path,'owner.json'),JSON.stringify({session,time:new Date().toISOString(),cwd:process.cwd()})+'\n');
      return {ok:true};
    }catch(error){
      if(error.code!=='EEXIST')throw error;
      const held=readLock(path);
      if(held&&held.session===session)return {ok:true,already:true};
      if(held&&held.age>STALE_MS){
        console.warn(`Clearing stale release lock held by ${held.session} since ${held.time}.`);
        rmSync(path,{recursive:true,force:true});
        continue;
      }
      return {ok:false,held};
    }
  }
  return {ok:false,held:readLock(path)};
}

export function release(session,{force=false}={},path=lockPath()){
  const held=readLock(path);
  if(!held)return {ok:true,missing:true};
  if(held.session!==session&&!force)return {ok:false,held};
  rmSync(path,{recursive:true,force:true});
  return {ok:true};
}

const describe=held=>`${held.session} since ${held.time} (${Math.round(held.age/60000)} min ago)`;

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [command,name]=process.argv.slice(2).filter(arg=>!arg.startsWith('--'));
  const session=name||defaultSession();
  if(command==='acquire'){
    const r=acquire(session);
    if(!r.ok){console.error(`Another session is releasing: ${describe(r.held)}. Wait for it to finish, or it clears itself after 30 minutes.`);process.exit(1);}
    console.log(r.already?`Release lock already held by ${session}.`:`Release lock taken by ${session}.`);
  }else if(command==='release'){
    const r=release(session,{force:process.argv.includes('--force')});
    if(!r.ok){console.error(`The release lock belongs to ${describe(r.held)}, not ${session}. Use --force only if that session is gone.`);process.exit(1);}
    console.log(r.missing?'No release lock was held.':`Release lock released by ${session}.`);
  }else if(command==='status'){
    const held=readLock();
    console.log(held?`Held by ${describe(held)}${held.age>STALE_MS?' (stale)':''}.`:'No release in progress.');
  }else{
    console.error('Usage: node scripts/release-lock.mjs acquire|release|status [session] [--force]');
    process.exit(2);
  }
}
