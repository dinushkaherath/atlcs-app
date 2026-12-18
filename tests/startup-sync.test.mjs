import {test} from 'node:test';
import assert from 'node:assert/strict';

// Import a fresh browser-like module graph in this test process. No real account
// or network is used. The initial account lookup must precede scoped storage.
test('startup sync downloads uncontested settings without blocking on local uploads',async()=>{
 const store=new Map(); const calls=[];
 globalThis.window=new EventTarget();globalThis.document=new EventTarget();
 globalThis.localStorage={getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)};
 const account='test-account',prefix='atlcs:account:'+account+':';
 const put=(key,value)=>store.set(prefix+key,JSON.stringify(value));
 put('auto-sync-enabled',true);put('theme','light');put('song-favorites',['42']);
 globalThis.fetch=async(path,init)=>{
  calls.push({path,method:init?.method??'GET'});
  if(path==='/api/profile')return Response.json({email:'test@example.test',storageId:account});
  if(path==='/api/personal-preferences')return Response.json({preferences:{'bible-size':20},revisions:{'bible-size':1}});
  if(path.startsWith('/api/personal-preferences/'))return Response.json({revision:1});
  throw Error('Unexpected request');
 };
 const {syncPreferences,syncStatus}=await import('../public/preference-sync.js');
 await syncPreferences({startup:true});
 assert.deepEqual(calls.map(c=>c.method),['GET','GET']);
 assert.equal(JSON.parse(store.get(prefix+'bible-size')),20);
 assert.equal(JSON.parse(store.get(prefix+'theme')),'light');
 assert.equal(JSON.parse(store.get(prefix+'sync-base:bible-size')).revision,1);
 assert.match(syncStatus(),/2 local categories queued/);
 await syncPreferences();
 assert.deepEqual(calls.filter(c=>c.method==='POST').map(c=>c.path),['/api/personal-preferences/theme','/api/personal-preferences/song-favorites']);
 assert.equal(JSON.parse(store.get(prefix+'sync-base:theme')).revision,1);

 const startupRequest=Promise.withResolvers();
 globalThis.fetch=(_path,{signal})=>{
  startupRequest.resolve(signal);
  return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
 };
 const startup=syncPreferences({startup:true});
 const signal=await startupRequest.promise;
 await startup;
 assert.equal(signal.aborted,true);
 assert.equal(JSON.parse(store.get(prefix+'bible-size')),20);
});
