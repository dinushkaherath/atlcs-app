import {test} from 'node:test';
import assert from 'node:assert/strict';
import {requestJSON,api} from '../public/api.js';

test('API timeout includes body parsing and never replays a write',async()=>{
 const original=globalThis.fetch;let calls=0;
 try{
  globalThis.fetch=async(url,{signal})=>{
   calls++;
   return {ok:true,json:()=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))};
  };
  await assert.rejects(requestJSON('/api/profile',{method:'POST'},10),/timed out.*may have been saved/);
  assert.equal(calls,1);
  await assert.rejects(requestJSON('/api/media',{},10),{message:'The request timed out.'});
  assert.equal(calls,2);
 }finally{globalThis.fetch=original;}
});
test('API preserves caller cancellation, server errors and no-store requests',async()=>{
 const original=globalThis.fetch;
 try{
  globalThis.fetch=async(url,init)=>{assert.equal(url,'/api/media');assert.equal(init.cache,'no-store');return Response.json({items:[]});};
  assert.deepEqual(await api('media'),{items:[]});
  globalThis.fetch=async()=>Response.json({error:'Access denied'},{status:403});
  await assert.rejects(api('media'),{message:'Access denied'});
  const abort=new AbortController();
  globalThis.fetch=async(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  const pending=requestJSON('/api/media',{signal:abort.signal},1000);abort.abort();
  await assert.rejects(pending,{message:'The request was cancelled.'});
 }finally{globalThis.fetch=original;}
});
