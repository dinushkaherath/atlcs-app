import test from 'node:test';
import assert from 'node:assert/strict';

test('a rejected personal edit stays recoverable while subsequent edits sync',async()=>{
  const storage=new Map(),writes=[];
  globalThis.window=new EventTarget();
  globalThis.document=new EventTarget();
  document.querySelector=()=>({});
  globalThis.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)};
  globalThis.fetch=async(path,init)=>{
    if(path==='/api/profile')return Response.json({storageId:crypto.randomUUID(),email:'fixture@example.test'});
    if(init.method!=='PUT')return Response.json({items:[]});
    const {item}=JSON.parse(init.body);
    writes.push(item);
    return item==='first'?Response.json({error:'File unavailable'},{status:400}):Response.json({revision:1});
  };
  const {seedContent,contentRows,syncContent}=await import('../public/account-content.js');
  seedContent('song',[['first',{title:'First'}],['second',{title:'Second'}]]);
  await syncContent('song');
  await syncContent('song',{fresh:true});
  assert.deepEqual(writes,['first','second']);
  assert.equal(contentRows('song').first.syncError,'File unavailable');
  assert.equal(contentRows('song').first.value.title,'First');
  assert.equal(contentRows('song').second.revision,1);
});
