import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';
import {pruneLibraryUploads} from '../worker/library-uploads.js';

const MiB=1048576;
const part=(size,fill)=>new Blob([new Uint8Array(size).fill(fill)]);

test('large files upload in parts that can resume, then appear as one file', async()=>{
  const {library,objects,db,env,settle}=libraryFixture();
  const folder=await expect(library('staff','','POST',{name:'Videos'}));
  const size=40*MiB;
  const started=await expect(library('staff','?upload=new','POST',{name:'Retreat.mp4',size,parent:folder.id}),201);
  assert.equal(started.partSize,16*MiB);
  const put=(n,blob,who='staff')=>library(who,'?upload='+started.id+'&part='+n,'PUT',blob,{headers:{'content-length':String(blob.size)}});
  // Parts may arrive in any order; the browser asks which arrived after an interruption.
  await expect(put(3,part(8*MiB,3)));
  await expect(put(1,part(16*MiB,1)));
  assert.equal((await put(2,part(5,2))).status,400);
  assert.equal((await put(4,part(1,2))).status,404);
  assert.equal((await put(2,part(16*MiB,2),'otherStaff')).status,404);
  assert.deepEqual((await expect(library('staff','?upload='+started.id))).done,[1,3]);
  assert.equal((await library('staff','?upload='+started.id+'&complete=1','POST',{})).status,409);
  await expect(put(2,part(16*MiB,2)));
  const done=await expect(library('staff','?upload='+started.id+'&complete=1','POST',{}));
  assert.equal(done.id,started.id);
  const row=db.prepare('SELECT parent,name,bytes,object_key FROM staff_library WHERE id=?').get(done.id);
  assert.deepEqual({...row},{parent:folder.id,name:'Retreat.mp4',bytes:size,object_key:'staff-library-'+done.id});
  const stored=new Uint8Array(objects.get(row.object_key));
  assert.equal(stored.length,size);assert.equal(stored[0],1);assert.equal(stored[16*MiB],2);assert.equal(stored[size-1],3);
  assert.equal((await library('staff','?upload='+started.id)).status,404);
  const download=await library('otherStaff',done.id);
  assert.equal(Number((await download.arrayBuffer()).byteLength),size);
  await settle();
  // The same name cannot be started twice, and the folder must allow adding.
  assert.equal((await library('staff','?upload=new','POST',{name:'Retreat.mp4',size,parent:folder.id})).status,409);
  assert.equal((await library('outsider','?upload=new','POST',{name:'x.bin',size})).status,403);
  assert.equal((await library('staff','?upload=new','POST',{name:'huge.bin',size:6*1024*MiB})).status,400);
  // Cancelled and expired uploads disappear.
  const other=await expect(library('staff','?upload=new','POST',{name:'b.bin',size:20*MiB}),201);
  await expect(library('staff','?upload='+other.id,'DELETE'));
  assert.equal((await library('staff','?upload='+other.id)).status,404);
  const stale=await expect(library('staff','?upload=new','POST',{name:'c.bin',size:20*MiB}),201);
  db.prepare('UPDATE library_uploads SET expires=1 WHERE id=?').run(stale.id);
  await pruneLibraryUploads(env,Date.now());
  assert.equal(db.prepare('SELECT count(*) AS n FROM library_uploads').get().n,0);
});
