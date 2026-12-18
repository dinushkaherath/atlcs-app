import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import worker from '../worker/index.js';

test('recording parts are owned, validated, and published only when complete',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  try {
    for (const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()) {
      db.exec(await readFile('drizzle/'+file,'utf8'));
    }
    const compile=(sql,args=[])=>({
      bind:(...params)=>compile(sql,params),
      first:async()=>db.prepare(sql).get(...args)??null,
      all:async()=>({results:db.prepare(sql).all(...args)}),
      run:async()=>({meta:db.prepare(sql).run(...args)})
    });
    const tokens=['owner','other'].map(name=>{
      const id=randomUUID(),token=randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,name+'@example.test','salt','hash');
      db.prepare('INSERT INTO media_admins VALUES (?)').run(id);
      db.prepare('INSERT INTO account_sessions VALUES (?,?,?)')
        .run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+100000);
      return token;
    });
    const staged=new Map(),published=new Map();
    const bucket={
      async createMultipartUpload(key){
        staged.set(key,new Map());
        return {uploadId:'test',abort:async()=>staged.delete(key)};
      },
      resumeMultipartUpload(key){
        return {
          async uploadPart(partNumber,body){
            const bytes=body instanceof Uint8Array?body:await new Response(body).bytes();
            const etag='etag-'+partNumber;
            staged.get(key).set(partNumber,{etag,size:bytes.length});
            return {partNumber,etag};
          },
          async complete(parts){
            const entries=staged.get(key);
            let size=0;
            for (const {partNumber,etag} of parts) {
              const entry=entries.get(partNumber);
              assert.equal(entry.etag,etag);
              size+=entry.size;
            }
            staged.delete(key);
            published.set(key,{size});
            return {size};
          },
          async abort(){staged.delete(key);}
        };
      },
      async head(key){return published.get(key);}
    };
    const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile},MEDIA_BUCKET:bucket};
    const request=(path,method='GET',body,owner=0)=>{
      const headers={cookie:'acs_account='+tokens[owner]};
      if (body&&!(body instanceof Uint8Array)) {
        headers['Content-Type']='application/json';
        body=JSON.stringify(body);
      }
      return worker.fetch(new Request('https://example.test/api/'+path,{method,headers,body}),env,{waitUntil(){}});
    };
    const size=8*1024*1024+16;
    const start=await request('admin/media-uploads','POST',{kind:'video',name:'recording.mp4',size});
    assert.equal(start.status,201);
    const {key,partSize}=await start.json();
    const route='admin/media-uploads/'+key;
    const first=new Uint8Array(partSize);
    assert.equal((await request(route+'?part=1','PUT',first,1)).status,404);
    assert.equal((await request(route+'?part=1','PUT',first)).status,400);
    assert.equal(staged.get(key).size,0);
    first.set([0,0,0,16,102,116,121,112,105,115,111,109]);
    assert.equal((await request(route+'?part=1','PUT',first)).status,200);
    assert.equal((await request('media/content/'+key,'HEAD')).status,404);
    const body={title:'Long recording',uploads:{video:{key,parts:['etag-1']}}};
    assert.equal((await request('admin/media','POST',body)).status,400);
    assert.equal((await request(route+'?part=2','PUT',new Uint8Array(16))).status,200);
    body.uploads.video.parts.push('etag-2');
    assert.equal((await request('admin/media','POST',body)).status,201);
    const recording=await request('media/content/'+key,'HEAD');
    assert.equal(recording.status,200);
    assert.equal(Number(recording.headers.get('content-length')),size);
    assert.equal(staged.size,0);
  } finally {db.close();}
});
