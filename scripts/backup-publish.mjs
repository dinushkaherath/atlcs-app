import {mkdir,realpath,stat,copyFile,unlink,link,readFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {digestFile,verifyBackup} from './backup-integrity.mjs';
import {encryptBackup,decryptBackup,drillBackup} from './encrypted-backup.mjs';
export async function privateDirectory(path,project=process.cwd()){
 if(!path)throw Error('Configure backup directory.');
 const root=resolve(path),base=await realpath(project);
 const inside=p=>{const r=relative(base,p);return !r||(!r.startsWith('../')&&r!=='..'&&!isAbsolute(r));};
 if(inside(root))throw Error('Backup directory must be outside project.');
 await mkdir(root,{recursive:true,mode:0o700});const actual=await realpath(root);
 if(inside(actual)||(await stat(actual)).mode&0o077)throw Error('Backup directory must be private and outside project.');return actual;
}
export async function publishBackup(source,destination,password){
 const folder=await privateDirectory(destination);await verifyBackup(source);await drillBackup(source);
 const name='atlcs-'+new Date().toISOString().replaceAll(':','-')+'-'+randomUUID()+'.enc';
 const temporary=join(folder,'.'+name+'.partial'),final=join(folder,name);
 try{await encryptBackup(source,temporary,password);const recovered=await decryptBackup(temporary,password);
 if(!recovered.equals(await readFile(join(source,'database.sql'))))throw Error('Backup round trip mismatch.');
 await link(temporary,final);return {path:final,...await digestFile(final)};
 }finally{await unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
export async function replicateBackup(source,destination){
 const folder=await privateDirectory(destination);const name=source.split('/').pop();const final=join(folder,name),temp=join(folder,'.'+randomUUID()+'.partial');
 try{await copyFile(source,temp,constants.COPYFILE_EXCL);const a=await digestFile(source),b=await digestFile(temp);if(a.sha256!==b.sha256||a.bytes!==b.bytes)throw Error('Replica integrity mismatch.');await link(temp,final);return final;}finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
