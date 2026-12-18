import {execFileSync} from 'node:child_process';
import {mkdir,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createSet,verifySet} from './recovery-set.mjs';
import {reportBackup} from './backup-run-status.mjs';
import {backupTarget} from './backup-target.mjs';
import {drillRecoverySet} from './recovery-drill.mjs';

process.umask(0o077);
const env=process.env;
const password=env.ATLCS_BACKUP_PASSPHRASE;
const [action,arg,destination]=process.argv.slice(2);
if(action==='verify'){
  console.log(await verifySet(arg,password));
}else if(action==='drill'){
  console.log(await drillRecoverySet(arg,destination,password));
}else if(action==='backup'&&arg==='--confirm-maintenance'&&(!destination||destination==='--staging')){
  const staging=destination==='--staging';
  const {bucket}=await backupTarget(staging);
  if(!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID||'')||env.ATLCS_R2_ACCOUNT_ID!==env.CLOUDFLARE_ACCOUNT_ID){
    throw Error('Set matching Cloudflare account IDs for the D1 export and R2 backup.');
  }
  if(env.ATLCS_R2_BUCKET&&env.ATLCS_R2_BUCKET!==bucket)throw Error('Backup R2 bucket disagrees with the selected Wrangler configuration.');
  if(staging&&(env.ATLCS_BACKUP_REPORT_URL||env.ACS_BACKUP_REPORT_TOKEN))throw Error('Use a separate local backup log for the isolated staging run.');
  const run=(script,args,extraEnv={})=>execFileSync(process.execPath,[script,...args],{env:{...env,...extraEnv},stdio:'inherit'});
  let result;
  try{
    const retentionDays=env.ATLCS_BACKUP_RETENTION_DAYS?Number(env.ATLCS_BACKUP_RETENTION_DAYS):undefined;
    if(retentionDays!==undefined&&(!Number.isInteger(retentionDays)||retentionDays<1||retentionDays>3650))throw Error('Set backup retention to 1–3650 days.');
    result=await createSet({
      root:env.ATLCS_PRODUCTION_BACKUP_DIR,replica:env.ATLCS_BACKUP_REPLICA_DIR,password,retentionDays,
      fullMedia:env.ATLCS_BACKUP_FULL_MEDIA==='1',
      async exportDatabase(work){
        const dir=join(work,'d1');
        await mkdir(dir,{mode:0o700});
        run('scripts/backup-production.mjs',['--confirm',...(staging?['--staging']:[])],{ATLCS_PRODUCTION_BACKUP_DIR:dir});
        const names=await readdir(dir);
        if(names.length!==1)throw Error('Unexpected database export.');
        return join(dir,names[0]);
      },
      async exportMedia(work,priorFolder){
        const dir=join(work,'r2');
        await mkdir(dir,{mode:0o700});
        run('scripts/r2-media.mjs',['backup',dir,'--confirm'],{ATLCS_MEDIA_PREVIOUS_BACKUP_DIR:priorFolder||'',ATLCS_R2_BUCKET:bucket});
        const names=await readdir(dir);
        if(names.length!==1)throw Error('Unexpected media export.');
        return join(dir,names[0]);
      }
    });
  }catch(error){
    await reportBackup(env,null).catch(reportError=>console.error(reportError.message));
    throw error;
  }
  console.log(result);
  await reportBackup(env,result);
}else throw Error('Pause production writes and scheduled deletions first. Usage: backup --confirm-maintenance | verify /private/recovery-set | drill /private/recovery-set /private/new-target');
