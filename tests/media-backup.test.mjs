import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readFile,writeFile,readdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {backupMedia,verifyMedia,restoreMedia} from '../scripts/media-backup.mjs';
test('encrypted media backup, recovery, wrong key and tamper protection',async()=>{const root=await mkdtemp(join(tmpdir(),'acs-media-test-'));const password='long-test-password-only';const map=new Map([['../arbitrary-key',{body:Buffer.from('photo'),contentType:'image/jpeg'}],['second',{body:Buffer.from('video'),contentType:'video/mp4'}]]);const client=m=>({list:async()=>[...m].map(([key,v])=>({key,size:v.body.length,etag:'test-etag'})),get:async e=>m.get(e.key),put:async(e,body)=>{assert(!m.has(e.key));m.set(e.key,{body,contentType:e.contentType});}});try{const folder=await backupMedia(client(map),root,password);assert.equal(await verifyMedia(folder,password),2);await assert.rejects(verifyMedia(folder,'wrong-long-password'));await assert.rejects(restoreMedia(client(map),folder,password),/empty/);const restored=new Map();assert.equal(await restoreMedia(client(restored),folder,password),2);assert.deepEqual(restored,map);const path=join(folder,(await readdir(folder)).find(name=>name!=='manifest.enc')),buf=await readFile(path);buf[15]^=1;await writeFile(path,buf);await assert.rejects(verifyMedia(folder,password));}finally{await rm(root,{recursive:true,force:true});}});

test('incremental generations reuse unchanged encrypted objects and restore after the base is removed',async()=>{
  const root=await mkdtemp(join(tmpdir(),'acs-media-incremental-'));
  const password='long-test-password-only';
  const objects=new Map([['first','AAA'],['second','BBB']]);
  const requested=[];
  const client={
    list:async()=>[...objects].map(([key,body])=>({key,size:body.length,etag:body,modified:'2026-12-01T00:00:00Z'})),
    async get({key}){requested.push(key);return {body:Buffer.from(objects.get(key)),contentType:'audio/mpeg'};}
  };
  try{
    const first=await backupMedia(client,root,password);
    requested.length=0;
    objects.set('second','CCC');
    const second=await backupMedia(client,root,password,{priorFolder:first});
    assert.deepEqual(requested,['second']);
    await rm(first,{recursive:true});
    assert.equal(await verifyMedia(second,password),2);
  }finally{await rm(root,{recursive:true,force:true});}
});
