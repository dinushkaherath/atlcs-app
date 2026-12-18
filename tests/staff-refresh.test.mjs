import assert from 'node:assert/strict';
import {test} from 'node:test';
import {api} from '../public/api.js';
import {protectInput} from '../public/features/forms.js';
import {watchStaff} from '../public/features/staff-ui.js';

test('Team refresh defers drafts and discards reads that overlap writes',async t=>{
  const content=new EventTarget(),document=new EventTarget(),window=new EventTarget();
  const navigator={onLine:true},life=new AbortController(),draft={dataset:{}};
  const globals={document,window,navigator};
  const originals=Object.fromEntries(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,configurable:true});
  t.after(()=>{
    life.abort();
    for(const [key,descriptor] of Object.entries(originals)){
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  });
  document.querySelectorAll=()=>[];
  content.querySelectorAll=()=>[draft];
  let dirty=true,reads=0,updates=0,finishRead,finishWrite;
  protectInput(draft,{changed:()=>dirty});
  t.mock.method(globalThis,'fetch',()=>new Promise(resolve=>{finishWrite=resolve;}));
  const check=watchStaff(content,{active:()=>true,signal:life.signal},async canApply=>{
    reads++;
    await new Promise(resolve=>{finishRead=resolve;});
    if(canApply())updates++;
  });

  await check();
  assert.equal(reads,0);
  dirty=false;
  const firstRead=check();
  await check();
  assert.equal(reads,1);
  const write=api('staff/todos',{method:'POST'});
  finishWrite(Response.json({ok:true}));
  await write;
  finishRead();
  await firstRead;
  assert.equal(updates,0);

  navigator.onLine=false;
  await check();
  assert.equal(reads,1);
  navigator.onLine=true;
  window.dispatchEvent(new Event('online'));
  assert.equal(reads,2);
  finishRead();
  await Promise.resolve();
  assert.equal(updates,1);

  life.abort();
  window.dispatchEvent(new Event('focus'));
  assert.equal(reads,2);
});

test('Each Team tab keeps its own Undo history',async()=>{
  const {historyTab}=await import('../public/features/team-history.js');
  const tabs={
    '#staff':'today','#staff/today':'today','#staff/today/team':'today/team',
    '#staff/coor':'coor/planning','#staff/coor/project/abc/notes':'coor/planning','#staff/coor/links':'coor/planning',
    '#staff/coor/calendar':'coor/calendar','#staff/coor/library':'coor/library','#staff/coor/library/abc':'coor/library','#staff/coor/library/trash':'coor/library',
    '#staff/todo':'todo','#staff/todo/abc':'todo','#staff/students/abc':'students','#staff/events':'events',
    '#staff/calendar/week/3':'calendar','#staff/calendar/team':'calendar/team','coor/library/recent':'coor/library','today':'today'
  };
  for(const [hash,tab] of Object.entries(tabs))assert.equal(historyTab(hash),tab,hash);
  // The #team addresses shown in the app keep the same histories as their #staff forms.
  const {canonicalTeamRoute}=await import('../public/team-routes.js');
  for(const [hash,tab] of Object.entries(tabs))if(hash.startsWith('#staff'))assert.equal(historyTab(canonicalTeamRoute(hash)),tab,canonicalTeamRoute(hash));
});

test('history only rebases an uninterrupted sequence including mixed bulk changes',async()=>{
  const {advanceHistory}=await import('../public/features/team-history.js');
  const first={before:{a:0,b:0},after:{a:1,b:1}};
  const last={before:{a:1,b:3},after:{a:2,b:4}};
  const undo=[first,last],redo=[];
  advanceHistory(undo,redo,false,{a:3,b:5});
  assert.deepEqual(first.after,{a:3,b:1});
  assert.deepEqual(last.before,{a:3,b:5});
  advanceHistory(redo,undo,true,{a:4,b:6});
  assert.deepEqual(last.after,{a:4,b:6});
  assert.deepEqual(undo,[first,last]);
});
