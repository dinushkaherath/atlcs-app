import {test} from 'node:test';
import assert from 'node:assert/strict';
import {storagePrefix,get,put,legacyPreferences,importLegacyPreferences,clearDeviceData} from '../public/ui.js';
test('device storage separates accounts and preserves legacy data until explicit import',()=>{
 const map=new Map();globalThis.localStorage={get length(){return map.size},key:i=>[...map.keys()][i],getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 const a=storagePrefix({email:'a@example.test',storageId:'a'}),b=storagePrefix({email:'b@example.test',storageId:'b'});
 assert.notEqual(a,b);assert.notEqual(a,storagePrefix(null));
 localStorage.setItem(a+'verse-tools',JSON.stringify({private:'a'}));
 localStorage.setItem('atlcs:verse-tools',JSON.stringify({legacy:true}));
 assert.equal(get('verse-tools',null),null);assert.deepEqual(legacyPreferences()['verse-tools'],{legacy:true});
 assert.equal(importLegacyPreferences(),1);assert.deepEqual(get('verse-tools',null),{legacy:true});
 put('verse-tools',{new:true});assert.equal(importLegacyPreferences(),0);assert.deepEqual(get('verse-tools',null),{new:true});
 clearDeviceData();assert.equal(get('verse-tools',null),null);assert.ok(localStorage.getItem(a+'verse-tools'));assert.ok(localStorage.getItem('atlcs:verse-tools'));
 delete globalThis.localStorage;
});

test('chat previews are limited to the current unexpired account and chat snapshots',async t=>{
 const {configureDeviceStorage,readCachedConversation,clearAccountCache}=await import('../public/api.js');
 const names=['location','caches'];
 const descriptors=names.map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]);
 t.after(()=>{configureDeviceStorage(null,'none');for(const [name,descriptor] of descriptors)descriptor?Object.defineProperty(globalThis,name,descriptor):delete globalThis[name];});
 const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
 const opened=[];
 Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:'https://fixture.example'}});
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async name=>{
   opened.push(name);return {match:async url=>Response.json({name,url})};
 },delete:async()=>true}});
 configureDeviceStorage(a,'none');
 assert.equal((await readCachedConversation('direct-messages')).name,'atlcs-account-data-v1-'+a);
 assert.equal((await readCachedConversation('groups?chat=1')).url,'https://fixture.example/api/groups?chat=1');
 assert.equal(await readCachedConversation('profile'),null);
 assert.equal(await readCachedConversation('direct-messages?after=3'),null);
 configureDeviceStorage(b,'none',Date.now()-1);
 assert.equal(await readCachedConversation('direct-messages'),null);
 configureDeviceStorage(b,'none');
 assert.equal((await readCachedConversation('direct-messages')).name,'atlcs-account-data-v1-'+b);
 const pending=readCachedConversation('direct-messages');
 configureDeviceStorage(a,'none');
 assert.equal(await pending,null);
 await clearAccountCache(a);
 assert.equal(await readCachedConversation('direct-messages'),null);
});
