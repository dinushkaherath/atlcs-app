import {constants} from 'node:fs';
import {copyFile,lstat,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHmac,randomUUID,scryptSync,timingSafeEqual} from 'node:crypto';
import {privateDirectory,publishBackup} from './backup-publish.mjs';
import {decryptBackup} from './encrypted-backup.mjs';
import {verifyMedia} from './media-backup.mjs';
import {digestFile} from './backup-integrity.mjs';
import {applyRecoveryRetention,recoverySets} from './backup-run-status.mjs';

async function inventory(folder){
  const names=(await readdir(folder)).sort().join(',');
  if(names!=='database.enc,media,set.json'&&names!=='database.enc,media')throw Error('Unexpected recovery set files.');
  const media=join(folder,'media');
  if(!(await lstat(media)).isDirectory())throw Error('Invalid media directory.');
  const files=['database.enc',...(await readdir(media)).sort().map(name=>'media/'+name)];
  const entries=[];
  for(const name of files)entries.push({name,...await digestFile(join(folder,name))});
  return entries;
}

function tag(data,password,id){
  return createHmac('sha256',scryptSync(password,id,32)).update(JSON.stringify(data)).digest('hex');
}

export async function verifySet(folder,password){
  const path=join(folder,'set.json');
  const stat=await lstat(path);
  if(!stat.isFile()||stat.size>4*1024*1024)throw Error('Invalid recovery manifest.');
  const {id,entries,mac}=JSON.parse(await readFile(path,'utf8'));
  if(!/^[a-f0-9-]{36}$/.test(id)||!/^[a-f0-9]{64}$/.test(mac)||
      !timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(tag(entries,password,id),'hex'))){
    throw Error('Recovery manifest authentication failed.');
  }
  if(JSON.stringify(entries)!==JSON.stringify(await inventory(folder)))throw Error('Recovery set integrity mismatch.');
  await decryptBackup(join(folder,'database.enc'),password);
  return {id,objects:await verifyMedia(join(folder,'media'),password)};
}

export async function createSet({root,replica,password,exportDatabase,exportMedia,retentionDays,fullMedia=false}){
  if(typeof password!=='string'||password.length<16)throw Error('Configure strong backup passphrase.');
  root=await privateDirectory(root);
  replica=await privateDirectory(replica);
  if(root===replica||root.startsWith(replica+'/')||replica.startsWith(root+'/'))throw Error('Choose separate backup roots.');
  const lock=join(root,'.recovery-lock');
  await mkdir(lock,{mode:0o700});
  let stage,copy;
  try{
    stage=await mkdtemp(join(root,'.set-staging-'));
    const work=join(stage,'work');
    const folder=join(stage,'set');
    await mkdir(work,{mode:0o700});
    await mkdir(folder,{mode:0o700});
    const source=await exportDatabase(work);
    const database=await publishBackup(source,work,password);
    await rename(database.path,join(folder,'database.enc'));
    const [previous]=fullMedia?[]:await recoverySets(root);
    const media=await exportMedia(work,previous&&join(root,previous.name,'media'));
    await rename(media,join(folder,'media'));

    const id=randomUUID();
    const name='recovery-'+id;
    const entries=await inventory(folder);
    await writeFile(join(folder,'set.json'),JSON.stringify({id,entries,mac:tag(entries,password,id)}),{mode:0o600,flag:'wx'});
    const {objects}=await verifySet(folder,password);

    copy=await mkdtemp(join(replica,'.set-staging-'));
    await mkdir(join(copy,'media'),{mode:0o700});
    for(const entry of entries)await copyFile(join(folder,entry.name),join(copy,entry.name),constants.COPYFILE_FICLONE);
    await copyFile(join(folder,'set.json'),join(copy,'set.json'));
    await verifySet(copy,password);

    const destination=join(root,name);
    const replicaDestination=join(replica,name);
    await rename(copy,replicaDestination);
    copy=null;
    await rename(folder,destination);
    const pruned=retentionDays===undefined?0:await applyRecoveryRetention(root,replica,retentionDays,name);
    return {primary:destination,replica:replicaDestination,bytes:entries.reduce((total,entry)=>total+entry.bytes,0),objects,pruned};
  }finally{
    if(stage)await rm(stage,{recursive:true,force:true});
    if(copy)await rm(copy,{recursive:true,force:true});
    await rm(lock,{recursive:true,force:true});
  }
}
