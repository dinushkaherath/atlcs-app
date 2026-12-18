import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import worker from '../worker/index.js';
test('transcript publication, search, authorization and deletion',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try{
 for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
 const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})});
 const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile}};
 const users=Array.from({length:2},(_,i)=>{const id=randomUUID(),token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,`media${i}@example.test`,'salt','hash');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+100000);return {id,token};});
 db.prepare('INSERT INTO media_admins VALUES (?)').run(users[0].id);
 const id=randomUUID();db.prepare('INSERT INTO media_items (id,title,description,collection,video,audio,artwork,duration,reel,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id,'John','Description','Bible','','https://example.test/audio.mp3','',60,0,Date.now(),Date.now());
 const req=(who,path,body)=>worker.fetch(new Request('https://example.test/api/'+path,{method:body===undefined?'GET':'PUT',headers:{cookie:'acs_account='+users[who].token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify({body})})}),env,{waitUntil:()=>{}});
 assert.equal((await req(1,'transcripts/'+id,'Not allowed')).status,403);
 assert.equal((await req(0,'transcripts/'+id,'A'.repeat(5001))).status,400);
 assert.equal((await req(0,'transcripts/'+id,'In Him was life, and the life was the light of men.')).status,200);
 assert.equal((await (await req(1,'transcripts/'+id)).json()).body,'In Him was life, and the life was the light of men.');
 const matches=(await (await req(1,'transcripts?q=LIGHT')).json()).items;assert.equal(matches.length,1);assert.equal(matches[0].id,id);
 assert.equal((await req(0,'transcripts/'+id,'')).status,200);assert.equal((await (await req(1,'transcripts?q=light')).json()).items.length,0);
 assert.equal((await req(0,'transcripts/'+id,'Life')).status,200);db.prepare('DELETE FROM media_items WHERE id=?').run(id);assert.equal(db.prepare('SELECT count(*) n FROM media_transcripts').get().n,0);
 }finally{db.close();}
});

import {recordingObject} from '../worker/media.js';
test('published full recording reads use one R2 GET and ranges retain validation',async()=>{
  const key='456d92f2-7e33-4fdd-badd-1957987faf00.mp3';
  const audio='/api/media/content/'+key;
  const entries=[];
  const body=new Uint8Array([1,2,3,4]);
  const etag='"etag"';
  let published=true;
  const env={
    DB:{prepare:()=>({bind:()=>({first:async()=>published?{video:''}:null})})},
    MEDIA_BUCKET:{
      head:async()=>{entries.push('head');return {size:body.length,httpEtag:etag};},
      get:async(_key,options)=>{
        entries.push('get');
        const {offset=0,length=body.length}=options?.range||{};
        return {size:body.length,httpEtag:etag,body:body.slice(offset,offset+length)};
      }
    }
  };
  const call=headers=>recordingObject(new Request('https://media.test'+audio,{headers}),env,key);
  const full=await call();
  assert.deepEqual(await full.bytes(),body);
  assert.equal(full.headers.get('etag'),etag);
  assert.deepEqual(entries.splice(0),['get']);
  const range=await call({range:'bytes=1-2','if-range':etag});
  assert.equal(range.status,206);
  assert.equal(range.headers.get('content-range'),'bytes 1-2/4');
  assert.deepEqual(await range.bytes(),body.slice(1,3));
  assert.deepEqual(entries.splice(0),['head','get']);
  const changed=await call({range:'bytes=1-2','if-range':'"old"'});
  assert.equal(changed.status,200);
  assert.deepEqual(await changed.bytes(),body);
  assert.deepEqual(entries.splice(0),['head','get']);
  published=false;
  await assert.rejects(call(),{status:404});
  assert.deepEqual(entries,[]);
});
