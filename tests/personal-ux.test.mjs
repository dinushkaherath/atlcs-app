import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groupResources,resourceKey,resourcePage,resourceSection} from '../public/features/resource-pages.js';
import {rankLocalItems} from '../public/features/search.js';

test('More sections have first-resource order, inferred defaults, and explicit names',()=>{
 const links=[{title:'Gallery',href:'#gallery'},{title:'Events',href:'#events'},{title:'Downloads',href:'#downloads'},{title:'Study Guide',href:'https://example.test',section:'Study'}];
 assert.deepEqual(groupResources(links).map(([name,items])=>[name,items.map(i=>i.title)]),[['Media',['Gallery','Downloads']],['Events',['Events']],['Study',['Study Guide']]]);
 assert.equal(resourceSection({href:'#groups',section:'Campus'}),'Campus');
 assert.equal(resourcePage('#reels')[1],'#glimmers/browse');
 assert.equal(resourceKey('#glimmers'),'#glimmers/browse');
 assert.equal(resourcePage('#admin'),undefined);
});
test('app search ranks exact, prefix, substring and typo title matches',()=>{
 const items=['Gallery','Gallery help','Campus gallery','Galleries','Go to campus'].map(title=>({title}));
 assert.equal(rankLocalItems(items,'gallery')[0].title,'Gallery');
 for(const q of ['galery','gallrey','galley'])assert.equal(rankLocalItems(items,q)[0].title,'Gallery');
 assert.equal(rankLocalItems(items,'galaxy').length,0);
 assert.deepEqual(rankLocalItems([{title:'Café'}],'cafe').map(i=>i.title),['Café']);
 assert.equal(rankLocalItems(items,'gal',2).length,2);
});

test('Going-filtered events never use a public offline snapshot',async t=>{
 const {api,configureDeviceStorage}=await import('../public/api.js');
 const globals=['location','caches'];
 const descriptors=globals.map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]);
 t.after(()=>{configureDeviceStorage(null,'none');for(const [name,descriptor] of descriptors)descriptor?Object.defineProperty(globalThis,name,descriptor):delete globalThis[name];});
 Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:'https://fixture.example'}});
 const opened=[],saved=[];
 Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async name=>{
   opened.push(name);return {put:async(url,res)=>saved.push([url,await res.json()]),keys:async()=>[]};
 }}});
 const first='11111111-1111-4111-8111-111111111111',second='22222222-2222-4222-8222-222222222222';
 const fetch=t.mock.method(globalThis,'fetch',async (url,init)=>Response.json({events:[{id:new Headers(init.headers).get('X-ACS-Device-Account'),response:'going'}]}));
 configureDeviceStorage(null,'none');
 assert.deepEqual(await api('events?view=upcoming&mine=1'),{events:[],hasMore:false});
 assert.equal(fetch.mock.callCount(),0);assert.deepEqual(opened,[]);
 for(const id of [first,second]){
   configureDeviceStorage(id,'none');
   assert.equal((await api('events?view=upcoming&mine=1')).events[0].id,id);
 }
 assert.deepEqual(opened.map(name=>name.split('atlcs-account-data-v1-')[1]),[first,second]);
 assert.deepEqual(saved.map(([,data])=>data.events[0].id),[first,second]);
});
