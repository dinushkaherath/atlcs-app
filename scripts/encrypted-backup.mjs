import {randomBytes,scryptSync,createCipheriv,createDecipheriv} from 'node:crypto';
import {readFile,writeFile,mkdir,rm,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {verifyBackup,sealBackup} from './backup-integrity.mjs';
import {DatabaseSync} from 'node:sqlite';
const magic=Buffer.from('ATLCSBK1');
const max=256*1024*1024;
function key(password,salt){if(typeof password!=='string'||password.length<16)throw Error('Use a backup passphrase of at least 16 characters.');return scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});}
export async function encryptBackup(folder,output,password){
 await verifyBackup(folder);
 const path=join(folder,'database.sql');if((await lstat(path)).size>max)throw Error('Backup exceeds 256 MiB limit.');
 const data=await readFile(path);const salt=randomBytes(16),iv=randomBytes(12),header=Buffer.concat([magic,salt,iv]);
 const cipher=createCipheriv('aes-256-gcm',key(password,salt),iv);cipher.setAAD(header);
 const encrypted=Buffer.concat([header,cipher.update(data),cipher.final(),cipher.getAuthTag()]);
 await writeFile(output,encrypted,{flag:'wx',mode:0o600});
}
export async function decryptBackup(input,password){
 const stat=await lstat(input);if(!stat.isFile()||stat.size>max+52||stat.size<53)throw Error('Invalid encrypted backup size or type.');
 const data=await readFile(input);if(!data.subarray(0,8).equals(magic))throw Error('Unknown backup format.');
 const header=data.subarray(0,36),decipher=createDecipheriv('aes-256-gcm',key(password,header.subarray(8,24)),header.subarray(24));
 decipher.setAAD(header);decipher.setAuthTag(data.subarray(-16));return Buffer.concat([decipher.update(data.subarray(36,-16)),decipher.final()]);
}
export async function restoreEncrypted(input,folder,password){
 const sql=await decryptBackup(input,password);await mkdir(folder,{mode:0o700});
 try{await writeFile(join(folder,'database.sql'),sql,{mode:0o600,flag:'wx'});await sealBackup(folder);await verifyBackup(folder);}catch(e){await rm(folder,{recursive:true,force:true});throw e;}
}
// Only execute SQL from a trusted export in an isolated in-memory database.
export async function drillBackup(folder){
 await verifyBackup(folder);const path=join(folder,'database.sql');if((await lstat(path)).size>max)throw Error('Backup exceeds drill size limit.');
 const db=new DatabaseSync(':memory:',{allowExtension:false});
 try{db.exec('PRAGMA foreign_keys=OFF;');db.exec(await readFile(path,'utf8'));const integrity=db.prepare('PRAGMA integrity_check').all();if(integrity.length!==1||Object.values(integrity[0])[0]!=='ok')throw Error('SQLite integrity check failed.');if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Foreign key check failed.');const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();if(!tables.length)throw Error('No application tables restored.');return tables.length;}finally{db.close();}
}
