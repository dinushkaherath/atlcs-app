import {randomBytes,randomUUID,scryptSync,createCipheriv,createDecipheriv,createHash} from 'node:crypto';
import {constants,createReadStream,createWriteStream} from 'node:fs';
import {mkdtemp,open,readFile,writeFile,rm,rename,lstat,readdir,copyFile} from 'node:fs/promises';
import {Readable,Transform,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateDirectory} from './backup-publish.mjs';

const maxObjects=10000;
const blockSize=8*1024*1024;
const sealOverhead=28;
const keyFor=(password,salt)=>{
  if (typeof password!=='string'||password.length<16) throw Error('Backup passphrase must contain at least 16 characters.');
  return scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
};
function seal(data,key,aad){
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([nonce,cipher.update(data),cipher.final(),cipher.getAuthTag()]);
}
function unseal(data,key,aad){
  if (data.length<28) throw Error('Truncated encrypted object.');
  const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]);
}
async function boundedRead(path,max){
  const s=await lstat(path);
  if (!s.isFile()||s.size>max) throw Error('Invalid backup file type or size.');
  return readFile(path);
}
function validate(entries){
  if (!Array.isArray(entries)||entries.length>maxObjects) throw Error('Invalid media inventory.');
  const seen=new Set();
  for (const e of entries) {
    if (typeof e.key!=='string'||!e.key.length||Buffer.byteLength(e.key)>1024||e.key.includes('\0')||seen.has(e.key)||
        !Number.isSafeInteger(e.size)||e.size<0||typeof e.etag!=='string'||!e.etag) throw Error('Invalid media object.');
    seen.add(e.key);
  }
  return entries;
}
const inventory=entries=>JSON.stringify(entries.map(({key,size,etag,modified})=>({key,size,etag,modified})).sort((a,b)=>a.key.localeCompare(b.key)));
const sameObject=(entry,prior)=>Boolean(prior&&entry.modified&&entry.modified===prior.modified&&
  entry.etag===prior.etag&&entry.size===prior.size);
const validType=type=>typeof type==='string'&&type.length>0&&type.length<=255;
const asStream=body=>Buffer.isBuffer(body)?Readable.from([body]):body;
const emptySink=()=>new Writable({write(chunk,encoding,done){done();}});
function measure(expected){
  const hash=createHash('sha256');
  let size=0;
  const stream=new Transform({transform(chunk,encoding,done){
    size+=chunk.length;
    if (size>expected) return done(Error('Media size changed.'));
    hash.update(chunk);
    done(null,chunk);
  }});
  return {stream,digest(){
    if (size!==expected) throw Error('Media size changed.');
    return hash.digest('hex');
  }};
}
async function encryptObject(client,entry,path,key,file){
  const object=await client.get(entry);
  let destination;
  try {
    if (!validType(object.contentType)) throw Error('Media metadata invalid.');
    destination=await open(path,'wx',0o600);
    const hash=createHash('sha256');
    // Separate authenticated blocks keep encryption bounded for long recordings.
    const block=Buffer.allocUnsafe(Math.min(blockSize,entry.size));
    let used=0,total=0,index=0;
    for await (const chunk of asStream(object.body)) {
      total+=chunk.length;
      if (total>entry.size) throw Error('Media size changed.');
      hash.update(chunk);
      for (let offset=0;offset<chunk.length;) {
        const length=Math.min(block.length-used,chunk.length-offset);
        block.set(chunk.subarray(offset,offset+length),used);
        used+=length;
        offset+=length;
        if (used===block.length) {
          await destination.writeFile(seal(block,key,file+':'+index++));
          used=0;
        }
      }
    }
    if (total!==entry.size) throw Error('Media size changed.');
    if (used||!index) await destination.writeFile(seal(block.subarray(0,used),key,file+':'+index));
    return {contentType:object.contentType,sha256:hash.digest('hex')};
  } finally {
    try {await destination?.close();}
    finally {await object.cleanup?.();}
  }
}
export async function backupMedia(client,root,password,{priorFolder}={}){
  const base=await privateDirectory(root);
  const prior=priorFolder?await loadManifest(priorFolder,password):null;
  const reusable=prior?.version===3;
  const salt=reusable?prior.salt:randomBytes(16);
  const key=reusable?prior.key:keyFor(password,salt);
  const candidates=new Map(reusable?prior.records.map(entry=>[entry.key,entry]):[]);
  const entries=validate(await client.list()),folder=await mkdtemp(join(base,'.media-staging-'));
  try {
    const records=[];
    for (const entry of entries) {
      const candidate=candidates.get(entry.key);
      if(sameObject(entry,candidate)){
        await copyFile(join(priorFolder,candidate.file),join(folder,candidate.file),constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);
        records.push(candidate);
      }else{
        const file=randomUUID()+'.enc';
        const details=await encryptObject(client,entry,join(folder,file),key,file);
        records.push({...entry,file,...details});
      }
    }
    if (inventory(validate(await client.list()))!==inventory(entries)) throw Error('Bucket changed during backup; retry in a maintenance window.');
    const manifest=seal(Buffer.from(JSON.stringify({version:3,records})),key,'manifest');
    await writeFile(join(folder,'manifest.enc'),Buffer.concat([salt,manifest]),{flag:'wx',mode:0o600});
    await verifyMedia(folder,password);
    const final=join(base,'media-'+randomUUID());
    await rename(folder,final);
    return final;
  } catch(error){await rm(folder,{recursive:true,force:true});throw error;}
}
async function loadManifest(folder,password){
  const raw=await boundedRead(join(folder,'manifest.enc'),16*1024*1024);
  const salt=raw.subarray(0,16),key=keyFor(password,salt),manifest=JSON.parse(unseal(raw.subarray(16),key,'manifest'));
  if (![1,2,3].includes(manifest.version)) throw Error('Unsupported backup format.');
  validate(manifest.records);
  const fileNames=new Set();
  for (const [i,record] of manifest.records.entries()) {
    const validFile=manifest.version===3?/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.enc$/.test(record.file):record.file===i+'.enc';
    if(!validFile||fileNames.has(record.file)||!/^[a-f0-9]{64}$/.test(record.sha256)||!validType(record.contentType))throw Error('Invalid manifest.');
    fileNames.add(record.file);
  }
  const files=await readdir(folder);
  if (files.length!==manifest.records.length+1) throw Error('Unexpected backup files.');
  return {key,salt,records:manifest.records,version:manifest.version};
}
async function decryptLegacyObject(folder,key,record,destination){
  const path=join(folder,record.file),stat=await lstat(path);
  if (!stat.isFile()||stat.size!==record.size+28) throw Error('Invalid encrypted object size.');
  const handle=await open(path,'r');
  const nonce=Buffer.alloc(12),tag=Buffer.alloc(16);
  try {
    if ((await handle.read(nonce,0,12,0)).bytesRead!==12||
        (await handle.read(tag,0,16,12+record.size)).bytesRead!==16) throw Error('Truncated encrypted object.');
  } finally {await handle.close();}
  const decipher=createDecipheriv('aes-256-gcm',key,nonce);
  decipher.setAAD(Buffer.from(record.file));
  decipher.setAuthTag(tag);
  const meter=measure(record.size);
  const source=record.size?createReadStream(path,{start:12,end:11+record.size}):Readable.from([]);
  const sink=destination?createWriteStream(destination,{flags:'wx',mode:0o600}):emptySink();
  await pipeline(source,decipher,meter.stream,sink);
  if (meter.digest()!==record.sha256) throw Error('Media integrity check failed.');
}
async function readExactly(handle,buffer,position){
  let offset=0;
  while (offset<buffer.length) {
    const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,position+offset);
    if (!bytesRead) throw Error('Truncated encrypted object.');
    offset+=bytesRead;
  }
}
async function decryptObject(folder,key,record,version,destination){
  if (version===1) return decryptLegacyObject(folder,key,record,destination);
  const path=join(folder,record.file),stat=await lstat(path);
  const count=Math.max(1,Math.ceil(record.size/blockSize));
  if (!stat.isFile()||stat.size!==record.size+count*sealOverhead) throw Error('Invalid encrypted object size.');
  const source=await open(path,'r');
  let output;
  try {
    if (destination) output=await open(destination,'wx',0o600);
    const hash=createHash('sha256');
    let position=0;
    for (let index=0;index<count;index++) {
      const length=Math.min(blockSize,record.size-index*blockSize)+sealOverhead;
      const encrypted=Buffer.allocUnsafe(length);
      await readExactly(source,encrypted,position);
      const block=unseal(encrypted,key,record.file+':'+index);
      hash.update(block);
      if (output) await output.writeFile(block);
      position+=length;
    }
    if (hash.digest('hex')!==record.sha256) throw Error('Media integrity check failed.');
  } finally {
    try {await output?.close();}
    finally {await source.close();}
  }
}
export async function verifyMedia(folder,password){
  const {key,records,version}=await loadManifest(folder,password);
  for (const record of records) await decryptObject(folder,key,record,version);
  return records.length;
}
export async function restoreMedia(client,folder,password){
  await verifyMedia(folder,password);
  const {key,records,version}=await loadManifest(folder,password);
  if ((await client.list()).length) throw Error('Restore destination must be an empty recovery bucket.');
  const stage=await mkdtemp(join(tmpdir(),'atlcs-recovery-media-'));
  try {
    for (const record of records) {
      const path=join(stage,'object');
      await decryptObject(folder,key,record,version,path);
      if (client.putFile) await client.putFile(record,path);
      else await client.put(record,await readFile(path));
      await rm(path,{force:true});
      const restored=await client.get({...record,etag:undefined});
      try {
        const meter=measure(record.size);
        await pipeline(asStream(restored.body),meter.stream,emptySink());
        if (meter.digest()!==record.sha256||restored.contentType!==record.contentType) throw Error('Restored media verification failed.');
      } finally {await restored.cleanup?.();}
    }
    return records.length;
  } finally {await rm(stage,{recursive:true,force:true});}
}
