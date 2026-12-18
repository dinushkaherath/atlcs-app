import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
export async function digestFile(path){
 const st=await lstat(path);if(!st.isFile()||st.isSymbolicLink()||!st.size)throw Error('Expected a nonempty regular backup file.');
 const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return {bytes:st.size,sha256:hash.digest('hex')};
}
export async function sealBackup(folder){
 const data={format:1,created:new Date().toISOString(),database:await digestFile(join(folder,'database.sql'))};
 await writeFile(join(folder,'manifest.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});return data;
}
export async function verifyBackup(folder){
 const m=JSON.parse(await readFile(join(folder,'manifest.json'),'utf8'));const actual=await digestFile(join(folder,'database.sql'));
 if(m.format!==1||m.database?.bytes!==actual.bytes||m.database?.sha256!==actual.sha256)throw Error('Backup integrity check failed.');return actual;
}
