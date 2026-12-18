import {spawnSync} from 'node:child_process';
import {mkdtemp,readdir,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {privateDirectory,publishBackup,replicateBackup} from './backup-publish.mjs';
process.umask(0o077);
if(!process.argv.includes('--confirm'))throw Error('Run with --confirm only in a maintenance window: D1 export may block queries.');
const password=process.env.ATLCS_BACKUP_PASSPHRASE;if(!password||password.length<16)throw Error('Configure backup passphrase (at least 16 characters).');
const root=await privateDirectory(process.env.ATLCS_PRODUCTION_BACKUP_DIR),replica=await privateDirectory(process.env.ATLCS_BACKUP_REPLICA_DIR);
if(root===replica||replica.startsWith(root+'/')||root.startsWith(replica+'/'))throw Error('Choose separate backup directories.');
const staging=await mkdtemp(join(root,'.staging-'));
try{const result=spawnSync(process.execPath,['scripts/backup-production.mjs','--confirm'],{env:{...process.env,ATLCS_PRODUCTION_BACKUP_DIR:staging},stdio:'inherit'});
if(result.status!==0)throw Error('Export failed.');const folders=await readdir(staging);if(folders.length!==1)throw Error('Unexpected export output.');
const published=await publishBackup(join(staging,folders[0]),root,password);const copied=await replicateBackup(published.path,replica);console.log('Verified encrypted primary:',published.path,'\nVerified encrypted replica:',copied);
}finally{await rm(staging,{recursive:true,force:true});}
