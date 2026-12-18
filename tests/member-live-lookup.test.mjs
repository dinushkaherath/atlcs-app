import test from 'node:test';
import assert from 'node:assert/strict';
import {bindLiveMemberLookup,memberLookupAddress,memberLookupQuery,readyForMemberLookup} from '../public/features/forms.js';

const turn=()=>new Promise(resolve=>setTimeout(resolve,25));
function fixture(){
  const input=Object.assign(new EventTarget(),{value:'',isConnected:true,setAttribute(){},closest:()=>null,form:new EventTarget()});
  input.ownerDocument={activeElement:input};
  const find={},requests=[];
  let shown=null,status='',focused=0;
  const row={focus(){focused++;},closest:()=>null};
  const binding=bindLiveMemberLookup(input,find,{
    delay:5,
    clear(){shown=null;status='';},
    start(){status='loading';},
    lookup(value,signal){return new Promise((resolve,reject)=>requests.push({value,signal,resolve,reject}));},
    results(data){shown=data;status='success';},
    error(error){status=error.message;},
    firstResult:()=>shown?row:null
  });
  const type=(value,isComposing=false)=>{input.value=value;input.dispatchEvent(Object.assign(new Event('input'),{isComposing}));};
  const enter=()=>input.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter'}));
  return {input,find,requests,binding,type,enter,get shown(){return shown;},get status(){return status;},get focused(){return focused;}};
}

test('live lookup waits for usable names and exact-address inputs',()=>{
  assert.deepEqual(memberLookupAddress('  ALICE@Example.test '),{email:'alice@example.test'});
  assert.deepEqual(memberLookupAddress('+1 (404) 555-0123'),{phone:'+1 (404) 555-0123'});
  assert.deepEqual(memberLookupAddress('  Alice B '),{name:'Alice B'});
  assert.deepEqual(memberLookupQuery('A'),{name:'A',live:true});
  assert.deepEqual(memberLookupQuery('alice@example.test'),{email:'alice@example.test'});
  assert.deepEqual(memberLookupQuery('404-555-0123'),{phone:'404-555-0123'});
  for(const value of ['','alice@','alice@example','404-555'])assert.equal(readyForMemberLookup(value),false,value);
  for(const value of ['a','Al','alice@example.test','404-555-0123'])assert.equal(readyForMemberLookup(value),true,value);
});

test('one-character names immediately indicate a search and incomplete addresses show guidance',async()=>{
  const f=fixture();
  f.type('A');assert.equal(f.status,'loading');await turn();
  assert.equal(f.requests[0].value,'A');
  f.type('alice@');assert.match(f.status,/complete email address/);
  await turn();assert.equal(f.requests.length,1);
  f.requests[0].resolve(['Alice']);await turn();
  assert.equal(f.shown,null);
});

test('typing is debounced and stale successes or failures never replace current results',async()=>{
  const f=fixture();
  f.type('Al');f.type('Ali');f.type('Alice');
  await turn();
  assert.deepEqual(f.requests.map(r=>r.value),['Alice']);
  f.type('Bob');assert.equal(f.requests[0].signal.aborted,true);
  await turn();
  assert.equal(f.requests.length,2);
  f.requests[1].resolve(['Bob']);await turn();
  f.requests[0].resolve(['Alice']);await turn();
  assert.deepEqual(f.shown,['Bob']);
  f.type('Ca');await turn();f.type('');assert.equal(f.shown,null);
  f.requests[2].reject(new Error('Stale error'));await turn();
  assert.equal(f.status,'');
  assert.equal(f.requests.length,3);
});

test('Find and Enter flush or join pending searches without duplicate requests or activation',async()=>{
  const f=fixture();
  f.type('Al');f.enter();await Promise.resolve();
  assert.equal(f.requests.length,1);
  const pending=f.find.onclick();await turn();
  assert.equal(f.requests.length,1);
  f.requests[0].resolve(['Alice']);await pending;await turn();
  assert.equal(f.focused,1);
  assert.deepEqual(f.shown,['Alice']);
  await f.find.onclick();assert.equal(f.requests.length,1);
  f.enter();await turn();assert.equal(f.focused,2);
});

test('composing, clearing, closing and reopening invalidate scheduled lookups',async()=>{
  const f=fixture();
  f.type('Ali',true);await turn();assert.equal(f.requests.length,0);
  f.input.dispatchEvent(new Event('compositionend'));await turn();
  assert.equal(f.requests.length,1);
  f.binding.reset();f.requests[0].resolve(['Alice']);await turn();
  assert.equal(f.shown,null);
  f.input.isConnected=false;f.binding.schedule();await turn();assert.equal(f.requests.length,1);
  f.input.isConnected=true;f.binding.schedule();await turn();assert.equal(f.requests.length,2);
  f.input.form.dispatchEvent(new Event('reset'));await Promise.resolve();
  assert.equal(f.requests[1].signal.aborted,true);
});

test('live member lookups request a local viewport reveal on typing and current result arrival',async t=>{
  const revealed=[];
  const previous=globalThis.ACSViewport;
  globalThis.ACSViewport={revealMemberSearch:field=>revealed.push(field)};
  t.after(()=>{if(previous===undefined)delete globalThis.ACSViewport;else globalThis.ACSViewport=previous;});
  const f=fixture();
  f.type('A');
  assert.deepEqual(revealed,[f.input]);
  await turn();
  f.type('B');
  await turn();
  assert.equal(revealed.length,2);
  f.requests[0].resolve(['Alice']);
  await turn();
  assert.equal(revealed.length,2,'a stale result must not reposition the picker');
  f.requests[1].resolve(['Bob']);
  await turn();
  assert.deepEqual(revealed,[f.input,f.input,f.input]);
});
