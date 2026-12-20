import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const published=JSON.parse(await readFile(new URL('../public/assets/english-hymnal-index.json',import.meta.url)));
import {mergeSongbase} from '../public/features/offline-library.js';
import {songLibrary} from '../worker/songbase.js';
const song=(id,title='Song')=>({id,title,lang:'english',lyrics:'[C]Test'});
const payload=(songs,deleted,count,end='2026-12-01T00:00:00Z')=>({songs,destroyed:{songs:deleted},songCount:count,data_updated_between:[null,end]});
test('full library and incremental updates include additions, edits, deletions and chords',()=>{
 const first=mergeSongbase(null,payload([song(1),song(2)],[],2));
 const next=mergeSongbase(first,payload([song(2,'Edited'),song(3)],[1],2,'2026-12-02T00:00:00Z'));
 assert.deepEqual(next.songs.map(s=>s.id),[2,3]);assert.equal(next.songs[0].title,'Edited');assert.equal(next.songs[0].lyrics,'[C]Test');assert.equal(first.songs.length,2);
});
test('incomplete or malformed responses do not replace a complete library',()=>{
 const first=mergeSongbase(null,payload([song(1)],[],1));
 assert.throws(()=>mergeSongbase(first,payload([],[],2)),/Incomplete/);
 assert.throws(()=>mergeSongbase(first,payload([{id:2}],[],2)),/Invalid/);
});
test('bulk API uses documented upstream without forwarding user credentials',async t=>{
 t.mock.method(globalThis,'fetch',async(url,init)=>{assert.equal(url,'https://songbase.life/api/v2/app_data?updated_at=123');assert.equal(init.headers,undefined);return Response.json(payload([song(1)],[],1));});
 const res=await songLibrary(new URL('https://acs.test/api/songbase-library?updated_at=123'));
 assert.equal(res.status,200);assert.equal((await res.json()).songCount,1);
 await assert.rejects(songLibrary(new URL('https://acs.test/api/songbase-library?updated_at=bad')),/Invalid/);
});
test('download persists complete lyrics and keeps them when a later update fails',async t=>{
 const entries=new Map();const original=Object.getOwnPropertyDescriptor(globalThis,'caches');
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>({match:async key=>entries.get(key)?.clone(),put:async(key,value)=>entries.set(key,value.clone())})}});
 t.after(()=>original?Object.defineProperty(globalThis,'caches',original):delete globalThis.caches);
 const {syncSongbase,offlineSong,songCatalog,searchSongs}=await import('../public/features/offline-library.js');
 const book={id:2,slug:'english_hymnal',songs:published.songs};
 const f=t.mock.method(globalThis,'fetch',async()=>Response.json({
   ...payload([{...song(493),lyrics:'### First tune\n[C]I’m pressing on the upward way\nNew heights, I’m gaining every day\n### Other tune\n# Editorial credit\n[G]Still praying as I onward bound'}],[],1),books:[book]
 }));
 assert.deepEqual(await Promise.all([syncSongbase({force:true}),syncSongbase({force:true})]),[true,true]);
 assert.equal(f.mock.callCount(),1);
 f.mock.mockImplementation(async()=>{throw Error('offline');});
 assert.equal(await syncSongbase({force:true}),false);
 assert.match((await offlineSong('493')).lyrics,/^\[C\]/m);
 assert.equal((await offlineSong('493')).hymnNumber,'396');
 const [entry]=await songCatalog();
 assert.equal(entry.firstLine,"i'm pressing on the upward way");
 assert.deepEqual(searchSongs([entry],'heights Im gaining'),[entry]);
 assert.deepEqual(searchSongs([entry],'as I onward'),[entry]);
 assert.deepEqual(searchSongs([entry],'Editorial credit'),[]);
 assert.deepEqual(searchSongs([entry],'Other tune'),[]);
 assert.equal(entry.hymnNumber,'396');
 assert.equal(entries.size,2);
});

test('English Hymnal mapping is retained, updated and deleted independently of songs',()=>{
 const book={id:7,slug:'english_hymnal',songs:{'10':'396','11':'1'}};
 const first=mergeSongbase(null,{...payload([song(10),song(11)],[],2),books:[book]});
 assert.equal(first.books[0].songs[10],'396');
 const next=mergeSongbase(first,{...payload([],[],2,'2026-12-02T00:00:00Z'),books:[{...book,songs:{'10':'397'}}]});
 assert.deepEqual(next.books[0].songs,{'10':'397'});
 const last=mergeSongbase(next,{...payload([],[],2,'2026-12-03T00:00:00Z'),books:[],destroyed:{songs:[],books:[7]}});
 assert.deepEqual(last.books,[]);
});


test('the shipped hymnal metadata preserves all printed numbers and duplicate tune mappings',()=>{
 assert.equal(published.source,'https://songbase.life/english_hymnal/i');
 assert.equal(Object.keys(published.songs).length,1349);
 assert.equal(new Set(Object.values(published.songs)).size,1348);
 assert.deepEqual([196,493,1693,2148].map(id=>published.songs[id]),['1','396','813','1348']);
});

test('bundled hymnals classify songs by their edition and use its printed numbering',async t=>{
 const bundled=JSON.parse(await readFile(new URL('../public/assets/translated-hymnal-index.json',import.meta.url)));
 const german=bundled.books.find(book=>book.slug==='german_hymnal').songs;
 const germanId=Number(Object.keys(german)[0]);
 const items=[song(493),{id:germanId,title:'German hymn',lang:'deutsch'},{id:999999,title:'Other song',lang:'deutsch'}];
 t.mock.method(globalThis,'fetch',async url=>{
   const value=url.endsWith('english-hymnal-index.json')?published:url.endsWith('translated-hymnal-index.json')?bundled:items;
   return Response.json(value);
 });
 const {songCatalog,searchSongs}=await import('../public/features/offline-library.js?translated-hymnals');
 const [english,translated,unlisted]=await songCatalog();
 assert.equal(english.hymnNumber,'396');
 assert.equal(translated.hymnNumber,String(german[germanId]));
 assert.equal(unlisted.hymnNumber,undefined);
 assert.deepEqual(searchSongs([translated,unlisted],german[germanId]),[translated]);
});

test('a stale cached catalog repairs its missing number index using a full snapshot',async t=>{
 const old={cursor:Date.parse('2026-12-01T00:00:00Z'),songs:[song(493,'Saved song')],books:[]};
 const entries=new Map([['/assets/songbase-offline-library-v1.json',Response.json(old)]]);
 const original=Object.getOwnPropertyDescriptor(globalThis,'caches');
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>({match:async key=>entries.get(key)?.clone(),put:async(key,value)=>entries.set(key,value.clone())})}});
 t.after(()=>original?Object.defineProperty(globalThis,'caches',original):delete globalThis.caches);
 const {syncSongbase,offlineSong}=await import('../public/features/offline-library.js?repair');
 let apiCalls=[];
 t.mock.method(globalThis,'fetch',async url=>{
   if(url.endsWith('english-hymnal-index.json'))return Response.json(published);
   apiCalls.push(url);
   return Response.json({...payload([song(493,'Repaired song')],[],1),books:[{id:2,slug:'english_hymnal',songs:published.songs}]});
 });
 assert.equal((await offlineSong('493')).hymnNumber,'396');
 assert.equal(await syncSongbase({force:true}),true);
 assert.deepEqual(apiCalls,['/api/songbase-library?backend=1']);
 assert.deepEqual(await offlineSong('493'),{title:'Repaired song',language:'english',lyrics:'[C]Test',hymnNumber:'396'});
});

test('online launch and foreground return check even a fresh snapshot; offline opening retains songs',async t=>{
 const now=Date.now(),book={id:2,slug:'english_hymnal',songs:published.songs};
 const key='/assets/songbase-offline-library-v1.json';
 const entries=new Map([[key,Response.json({cursor:now-5000,songs:[song(493)],books:[book]})]]);
 const doc=new EventTarget(),win=new EventTarget(),nav={onLine:true};doc.hidden=false;
 for(const [name,value] of Object.entries({window:win,document:doc,navigator:nav,caches:{open:async()=>({match:async key=>entries.get(key)?.clone(),put:async(key,value)=>entries.set(key,value.clone())})}})){
   const previous=Object.getOwnPropertyDescriptor(globalThis,name);Object.defineProperty(globalThis,name,{configurable:true,value});
   t.after(()=>previous?Object.defineProperty(globalThis,name,previous):delete globalThis[name]);
 }
 let calls=0;
 t.mock.method(globalThis,'fetch',async url=>{
   assert.match(url,/^\/api\/songbase-library\?backend=1&updated_at=/);calls++;
   return Response.json({...payload(calls===1?[song(494,'New song')]:[],[],2,new Date(now+calls*1000).toISOString()),books:[book]});
 });
 const {startOfflineLibrary,offlineSong,offlineLibraryStatus}=await import('../public/features/offline-library.js?startup');
 const settled=async()=>{for(let i=0;i<100;i++){await new Promise(resolve=>setImmediate(resolve));if((await offlineLibraryStatus()).state!=='checking')return;}assert.fail('Songbase check did not settle');};
 startOfflineLibrary();win.dispatchEvent(new Event('pageshow'));await settled();
 assert.equal(calls,1);assert.equal((await offlineSong('494')).title,'New song');
 doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));win.dispatchEvent(new Event('pageshow'));await settled();assert.equal(calls,2);
 doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));nav.onLine=false;doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));await settled();assert.equal(calls,2);assert.equal((await offlineSong('494')).title,'New song');
 nav.onLine=true;win.dispatchEvent(new Event('online'));await settled();assert.equal(calls,3);
});

test('valid lyrics download does not depend on complete upstream hymnal metadata',async t=>{
 const entries=new Map();const original=Object.getOwnPropertyDescriptor(globalThis,'caches');
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>({match:async key=>entries.get(key)?.clone(),put:async(key,value)=>entries.set(key,value.clone())})}});
 t.after(()=>original?Object.defineProperty(globalThis,'caches',original):delete globalThis.caches);
 const {syncSongbase,offlineSong,offlineLibraryStatus}=await import('../public/features/offline-library.js?optional-hymnal');
 const f=t.mock.method(globalThis,'fetch',async url=>url.endsWith('english-hymnal-index.json')?Response.json(published):Response.json({...payload([song(493)],[],1),books:[]}));
 assert.equal(await syncSongbase({force:true}),true);
 assert.equal((await offlineSong('493')).hymnNumber,'396');
 assert.equal((await offlineLibraryStatus()).complete,true);
 f.mock.mockImplementation(async()=>Response.json({error:'Upstream temporarily unavailable'},{status:503}));
 assert.equal(await syncSongbase({force:true}),false);
 assert.equal((await offlineLibraryStatus()).error,'Upstream temporarily unavailable');
 assert.equal((await offlineSong('493')).lyrics,'[C]Test');
});

test('backend revision checks skip unchanged downloads and retain a saved library if server sync is stale',async t=>{
 const now=Date.now(),key='/assets/songbase-offline-library-v1.json',revision='01234567-89ab-4cde-8123-456789abcdef';
 const entries=new Map();const original=Object.getOwnPropertyDescriptor(globalThis,'caches');let writes=0;
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>({match:async key=>entries.get(key)?.clone(),put:async(key,value)=>{writes++;entries.set(key,value.clone());}})}});
 t.after(()=>original?Object.defineProperty(globalThis,'caches',original):delete globalThis.caches);
 const {syncSongbase,offlineLibraryStatus}=await import('../public/features/offline-library.js?backend-revision');
 const book={id:2,slug:'english_hymnal',songs:published.songs};
 const f=t.mock.method(globalThis,'fetch',async input=>{assert.equal(input,'/api/songbase-library?backend=1');return Response.json({...payload([song(493)],[],1,new Date(now).toISOString()),books:[book],fullSnapshot:true,backendRevision:revision,backendSyncedAt:now});});
 assert.equal(await syncSongbase({force:true}),true);assert.equal((await entries.get(key).clone().json()).backendRevision,revision);assert.equal(writes,2);
 f.mock.mockImplementation(async input=>{const query=new URL(input,'https://hub.test').searchParams;assert.equal(query.get('revision'),revision);return Response.json({unchanged:true,backendRevision:revision,songCount:1,backendSyncedAt:now,cursor:now});});
 assert.equal(await syncSongbase({force:true}),true);assert.equal(writes,2);
 f.mock.mockImplementation(async()=>Response.json({unchanged:true,backendRevision:revision,songCount:1,backendSyncedAt:now-3*3600000,cursor:now}));
 assert.equal(await syncSongbase({force:true}),false);assert.match((await offlineLibraryStatus()).error,/server catalog has not synchronized/);assert.equal((await offlineLibraryStatus()).count,1);assert.equal(writes,2);
});

test('a device ahead of the backend falls back to the live Songbase delta',async t=>{
 const now=Date.now(),key='/assets/songbase-offline-library-v1.json';
 const book={id:2,slug:'english_hymnal',songs:published.songs};
 const entries=new Map([[key,Response.json({cursor:now-10000,songs:[song(493,'Saved')],books:[book]})]]);
 const original=Object.getOwnPropertyDescriptor(globalThis,'caches');
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>({match:async key=>entries.get(key)?.clone(),put:async(key,value)=>entries.set(key,value.clone())})}});
 t.after(()=>original?Object.defineProperty(globalThis,'caches',original):delete globalThis.caches);
 const fetch=t.mock.method(globalThis,'fetch',async input=>{
   const query=new URL(input,'https://hub.test').searchParams;
   assert.equal(query.get('updated_at'),String(now-11000));
   if(query.has('backend'))return Response.json({...payload([song(493,'Older')],[],1,new Date(now-20000).toISOString()),books:[book],fullSnapshot:true});
   return Response.json({...payload([song(493,'Latest')],[],1,new Date(now).toISOString()),books:[]});
 });
 const {syncSongbase,offlineSong}=await import('../public/features/offline-library.js?ahead-of-backend');
 assert.equal(await syncSongbase({force:true}),true);
 assert.equal(fetch.mock.callCount(),2);
 assert.equal((await offlineSong('493')).title,'Latest');
});

test('language links are kept, and catalogs saved without them are marked unlinked',()=>{
 const linked=mergeSongbase(null,payload([{...song(1),language_links:[2,1,2,-3,'x']},{...song(2),lang:'español',language_links:[]}],[],2));
 assert.deepEqual(linked.songs[0].links,[2]);assert.equal('links' in linked.songs[1],false);assert.equal(linked.linked,true);
 const stored=mergeSongbase(null,{...payload(linked.songs,[],2),fullSnapshot:true,linked:true});
 assert.deepEqual(stored.songs[0].links,[2]);assert.equal(stored.linked,true);
 const old=mergeSongbase(null,{...payload([song(1)],[],1),fullSnapshot:true});
 assert.equal(old.linked,undefined);
 assert.equal(mergeSongbase(old,payload([song(1)],[],1,'2026-12-02T00:00:00Z')).linked,undefined);
});

test('songTranslations follows links both ways and names songs from the saved library',async t=>{
 const library={cursor:1,linked:true,songs:[{...song(1,'Hallelujah'),links:[2]},{...song(2,'Aleluya'),lang:'español',links:[3]},{...song(3,'할렐루야'),lang:'한국어'},{...song(4,'Halleluja'),lang:'deutsch',links:[1]},song(5,'Other')]};
 const entries=new Map([['/assets/songbase-offline-library-v1.json',Response.json(library)]]);
 const original=Object.getOwnPropertyDescriptor(globalThis,'caches');
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>({match:async key=>entries.get(key)?.clone(),put:async()=>{}})}});
 t.after(()=>original?Object.defineProperty(globalThis,'caches',original):delete globalThis.caches);
 const {songTranslations,offlineSong}=await import('../public/features/offline-library.js?translations');
 const detail=await offlineSong('1');
 assert.deepEqual(detail.links,[2]);
 assert.deepEqual((await songTranslations('1',detail.links)).map(s=>s.id),[4,2,3]);
 assert.deepEqual(await songTranslations('5',[]),[]);
});

test('songTranslations asks the server for links when the saved library predates them',async t=>{
 const library={cursor:1,songs:[song(1,'Hallelujah'),{...song(2,'Aleluya'),lang:'español'}]};
 const entries=new Map([['/assets/songbase-offline-library-v1.json',Response.json(library)]]);
 const original=Object.getOwnPropertyDescriptor(globalThis,'caches');
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>({match:async key=>entries.get(key)?.clone(),put:async()=>{}})}});
 t.after(()=>original?Object.defineProperty(globalThis,'caches',original):delete globalThis.caches);
 const calls=[];
 t.mock.method(globalThis,'fetch',async url=>{calls.push(String(url));return Response.json({title:'Hallelujah',language:'english',lyrics:'',links:[2]});});
 const {songTranslations,offlineSong}=await import('../public/features/offline-library.js?unlinked');
 const detail=await offlineSong('1');
 assert.equal(detail.links,undefined);
 assert.deepEqual((await songTranslations('1',detail.links)).map(s=>s.id),[2]);
 assert.ok(calls.some(url=>url.endsWith('/api/songs/1')),calls);
});
