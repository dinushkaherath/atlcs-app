import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {mediaDocuments} from '../worker/media-documents.js';

test('PDF documents follow recording visibility, management permissions and deletion',async t=>{
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('PRAGMA foreign_keys=ON');
  for(const file of readdirSync('drizzle').filter(name=>name.endsWith('.sql')).sort())sql.exec(readFileSync('drizzle/'+file,'utf8'));
  const id=crypto.randomUUID(),other=crypto.randomUUID();
  const insert=sql.prepare("INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,release_at) VALUES (?,'Recording','','','','https://example.test/audio.mp3','',0,0,0,0,?)");
  insert.run(id,Date.now()+60000);insert.run(other,null);
  const prepare=(statement,args=[])=>({bind:(...values)=>prepare(statement,values),
    first:async()=>sql.prepare(statement).get(...args),
    all:async()=>({results:sql.prepare(statement).all(...args)}),
    run:async()=>({meta:sql.prepare(statement).run(...args)})});
  const files=new Map();
  const env={DB:{prepare},MEDIA_BUCKET:{
    put:async(key,bytes)=>files.set(key,bytes),
    delete:async key=>files.delete(key),
    head:async key=>files.has(key)?{size:files.get(key).byteLength,httpEtag:'"test"'}:null,
    get:async(key,options)=>({body:options?.range?files.get(key).slice(options.range.offset,options.range.offset+options.range.length):files.get(key)})
  }};
  const manager={email:'manager@example.test',roles:['media_manager']},guest={},regular={email:'reader@example.test',roles:[]};
  const tasks=[];
  const ctx={waitUntil:task=>tasks.push(task)};
  const call=(identity,method='GET',action,body,recording=id,headers)=>mediaDocuments(
    new Request('https://example.test/api/media-documents/'+recording+(action?'/'+action:''),{method,body,headers}),env,ctx,identity,'media-documents',recording,action);
  const upload=(content,name='Outline.pdf')=>{const form=new FormData();form.append('file',new Blob([content],{type:'application/pdf'}),name);return form;};
  await assert.rejects(call(guest),/not found/);
  await assert.rejects(call(regular,'POST',undefined,upload('%PDF-1.7')), /permission/);
  await assert.rejects(call(manager,'POST',undefined,upload('not pdf')), /valid PDF/);
  const bytes='%PDF-1.7\noutline';
  const doc=await (await call(manager,'POST',undefined,upload(bytes))).json();
  assert.equal(doc.name,'Outline.pdf');
  assert.equal((await (await call(manager)).json()).items.length,1);
  await assert.rejects(call(guest,'GET',doc.id),/not found/);
  sql.prepare('UPDATE media_items SET release_at=NULL WHERE id=?').run(id);
  assert.equal((await (await call(guest)).json()).items[0].id,doc.id);
  const response=await call(guest,'GET',doc.id);
  assert.equal(response.headers.get('Content-Type'),'application/pdf');
  assert.equal(await response.text(),bytes);
  const range=await call(guest,'GET',doc.id,undefined,id,{Range:'bytes=0-4'});
  assert.equal(range.status,206);
  assert.equal(await range.text(),'%PDF-');
  await assert.rejects(call(guest,'GET',doc.id,undefined,other),/not found/);
  await assert.rejects(call(regular,'DELETE',doc.id),/permission/);
  await call(manager,'DELETE',doc.id);
  assert.equal((await (await call(guest)).json()).items.length,0);
  await Promise.all(tasks);
  assert.equal(files.has('media-document-'+doc.id),false);
  const second=await (await call(manager,'POST',undefined,upload(bytes))).json();
  sql.prepare('DELETE FROM media_items WHERE id=?').run(id);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM media_documents').get().n,0);
  assert.ok(sql.prepare('SELECT 1 FROM pending_media_deletions WHERE id=?').get('media-document-'+second.id));
});
