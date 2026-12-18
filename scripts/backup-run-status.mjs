import {randomUUID} from 'node:crypto';
import {lstat,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {digestFile} from './backup-integrity.mjs';

export async function reportBackup(env,recovery) {
  if(!env.ATLCS_BACKUP_REPORT_URL&&!env.ACS_BACKUP_REPORT_TOKEN)return;
  const url=new URL(env.ATLCS_BACKUP_REPORT_URL);
  const token=env.ACS_BACKUP_REPORT_TOKEN;
  if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/api/backup-report'||url.search||url.hash||!token||token.length<32){
    throw Error('Configure the HTTPS backup report endpoint and a dedicated token.');
  }
  let details={};
  if(recovery){
    const {bytes,sha256}=await digestFile(join(recovery.primary,'set.json'));
    details={bytes:recovery.bytes,checksum:sha256,objects:recovery.objects};
    if(!bytes)throw Error('Backup manifest is empty.');
  }
  const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({id:randomUUID(),finishedAt:Date.now(),outcome:recovery?'success':'failure',...details})});
  if(!response.ok)throw Error('Backup report failed with HTTP '+response.status+'.');
}

export async function recoverySets(root) {
  const names=(await readdir(root,{withFileTypes:true})).filter(entry=>entry.isDirectory()&&
    /^recovery-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entry.name));
  const sets=await Promise.all(names.map(async entry=>{
    const manifest=await lstat(join(root,entry.name,'set.json'));
    if(!manifest.isFile())throw Error('Invalid recovery manifest.');
    return {name:entry.name,modified:manifest.mtimeMs};
  }));
  return sets.sort((a,b)=>b.modified-a.modified||b.name.localeCompare(a.name));
}

export async function applyRecoveryRetention(root,replica,days,latest) {
  if(!Number.isInteger(days)||days<1||days>3650)throw Error('Set a retention period between 1 and 3650 days.');
  const cutoff=Date.now()-days*86400000;
  const copies=new Map((await recoverySets(replica)).map(item=>[item.name,item.modified]));
  const stale=(await recoverySets(root)).filter(({name,modified})=>name!==latest&&modified<cutoff&&copies.get(name)<cutoff);
  for(const {name} of stale){
    await rm(join(root,name),{recursive:true,force:true});
    await rm(join(replica,name),{recursive:true,force:true});
  }
  return stale.length;
}
