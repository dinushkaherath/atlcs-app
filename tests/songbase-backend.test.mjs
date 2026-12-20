import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syncSongbaseBackend,songLibrary,SONGBASE_KEY} from '../worker/songbase.js';
const hour=3600000, start=Date.parse('2026-12-01T12:00:00Z');
const song=(id,title='Song '+id)=>({id,title,lang:'english',lyrics:'[C]Test'});
const payload=(songs,count,now,deleted=[])=>({songs,songCount:count,books:[],destroyed:{songs:deleted,books:[]},data_updated_between:[null,new Date(now).toISOString()]});
const url=(revision='')=>new URL('https://hub.test/api/songbase-library?backend=1'+(revision?'&revision='+revision:''));
function fakeBucket(){
 let current=null,writes=0;
 return {get writes(){return writes;},async head(key){assert.equal(key,SONGBASE_KEY);return current?{etag:current.etag,customMetadata:{...current.customMetadata}}:null;},async get(key){const head=await this.head(key);return head?{...head,body:new Response(current.body).body}:null;},async put(key,body,opts){assert.equal(key,SONGBASE_KEY);const condition=opts.onlyIf;if(condition instanceof Headers){assert.equal(condition.get('If-None-Match'),'*');if(current)return null;}else if(current?.etag!==condition.etagMatches)return null;current={body,etag:String(++writes),customMetadata:opts.customMetadata};return {etag:current.etag};}};
}
test('backend initializes, checks hourly, merges changes and avoids upstream calls for refresh',async t=>{
 const bucket=fakeBucket(),env={SONGBASE_BUCKET:bucket};
 const f=t.mock.method(globalThis,'fetch',async(input,init)=>{assert.equal(input,'https://songbase.life/api/v2/app_data');assert.equal(init.cache,'no-store');assert.equal(init.redirect,'manual');return Response.json(payload([song(1),song(2)],2,start));});
 await syncSongbaseBackend(env,start);
 assert.equal(bucket.writes,1);
 const first=await (await songLibrary(url(),env)).json();
 assert.equal(first.fullSnapshot,true);assert.equal(first.songCount,2);assert.equal(first.backendSyncedAt,start);
 await syncSongbaseBackend(env,start+hour-1);assert.equal(f.mock.callCount(),1);
 const unchanged=await (await songLibrary(url(first.backendRevision),env)).json();assert.equal(unchanged.unchanged,true);assert.equal(f.mock.callCount(),1);
 f.mock.mockImplementation(async input=>{assert.equal(input,'https://songbase.life/api/v2/app_data?updated_at='+(start-1000));return Response.json(payload([song(2,'Edited'),song(3)],2,start+hour,[1]));});
 await syncSongbaseBackend(env,start+hour);
 const second=await (await songLibrary(url(first.backendRevision),env)).json();assert.notEqual(second.backendRevision,first.backendRevision);assert.deepEqual(second.songs.map(x=>x.id),[2,3]);assert.equal(second.songs[0].title,'Edited');
 f.mock.mockImplementation(async()=>Response.json(payload([],2,start+2*hour)));
 await syncSongbaseBackend(env,start+2*hour);
 const third=await (await songLibrary(url(second.backendRevision),env)).json();assert.equal(third.unchanged,true);assert.equal(third.backendSyncedAt,start+2*hour);assert.equal(third.backendRevision,second.backendRevision);
 f.mock.mockImplementation(async()=>new Response('Unavailable',{status:503}));
 await assert.rejects(syncSongbaseBackend(env,start+3*hour),/HTTP 503/);
 assert.equal(bucket.writes,3);assert.deepEqual((await (await songLibrary(url(),env)).json()).songs,second.songs);
});
test('malformed delta falls back to full snapshot and invalid full snapshot retains old catalog',async t=>{
 const bucket=fakeBucket(),env={SONGBASE_BUCKET:bucket};
 const f=t.mock.method(globalThis,'fetch',async()=>Response.json(payload([song(1)],1,start)));
 await syncSongbaseBackend(env,start);
 f.mock.mockImplementation(async input=>Response.json(input.includes('?')?payload([],9,start+hour):payload([song(2)],1,start+hour)));
 await syncSongbaseBackend(env,start+hour);
 assert.equal((await (await songLibrary(url(),env)).json()).songs[0].id,2);
 f.mock.mockImplementation(async()=>Response.json(payload([],9,start+2*hour)));
 await assert.rejects(syncSongbaseBackend(env,start+2*hour),/Incomplete/);
 assert.equal(bucket.writes,2);
});
test('unreadable delta falls back to a full snapshot',async t=>{
 const bucket=fakeBucket(),env={SONGBASE_BUCKET:bucket};
 const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json(payload([song(1)],1,start)));
 await syncSongbaseBackend(env,start);
 fetch.mock.mockImplementation(async input=>input.includes('?')
  ?new Response('{"songs":',{headers:{'Content-Type':'application/json'}})
  :Response.json(payload([song(2)],1,start+hour)));
 await syncSongbaseBackend(env,start+hour);
 assert.equal(fetch.mock.callCount(),3);
 assert.equal((await (await songLibrary(url(),env)).json()).songs[0].id,2);
});
test('overlapping catalog refresh cannot overwrite the winning R2 version',async t=>{
 const bucket=fakeBucket(),env={SONGBASE_BUCKET:bucket};let release;
 const f=t.mock.method(globalThis,'fetch',async()=>new Promise(resolve=>{release=resolve;}));
 const slow=syncSongbaseBackend(env,start);
 while(!release)await new Promise(resolve=>setImmediate(resolve));
 f.mock.mockImplementation(async()=>Response.json(payload([song(2)],1,start+1000)));
 await syncSongbaseBackend(env,start+1000);
 release(Response.json(payload([song(1)],1,start)));await slow;
 assert.equal(bucket.writes,1);assert.equal((await (await songLibrary(url(),env)).json()).songs[0].id,2);
});
test('missing R2 snapshot falls back to upstream until first successful scheduled update',async t=>{
 const env={SONGBASE_BUCKET:fakeBucket()};
 const f=t.mock.method(globalThis,'fetch',async()=>Response.json(payload([song(1)],1,start)));
 assert.equal((await (await songLibrary(url(),env)).json()).songCount,1);assert.equal(f.mock.callCount(),1);
});
test('unexpected upstream redirects are rejected without following them',async t=>{
 const fetch=t.mock.method(globalThis,'fetch',async(_input,init)=>{
   assert.equal(init.redirect,'manual');
   return Response.redirect('https://example.test/catalog',302);
 });
 await assert.rejects(songLibrary(url()),/redirected the library request/);
 assert.equal(fetch.mock.callCount(),1);
});
test('an R2 catalog saved without language links is replaced by a full snapshot',async t=>{
 const bucket=fakeBucket(),env={SONGBASE_BUCKET:bucket};
 const old={fullSnapshot:true,songs:[song(1)],books:[],destroyed:{songs:[],books:[]},songCount:1,data_updated_between:[null,new Date(start).toISOString()]};
 await bucket.put(SONGBASE_KEY,JSON.stringify(old),{onlyIf:new Headers({'If-None-Match':'*'}),customMetadata:{revision:'00000000-0000-0000-0000-000000000000',checkedAt:String(start),cursor:String(start),count:'1'}});
 const calls=[];
 t.mock.method(globalThis,'fetch',async input=>{calls.push(input);return Response.json(payload([{...song(1),language_links:[9]}],1,start+hour));});
 await syncSongbaseBackend(env,start+hour);
 assert.deepEqual(calls,['https://songbase.life/api/v2/app_data']);
 const next=await (await songLibrary(url('00000000-0000-0000-0000-000000000000'),env)).json();
 assert.equal(next.fullSnapshot,true);assert.equal(next.linked,true);assert.deepEqual(next.songs[0].links,[9]);
});
