import test from 'node:test';
import assert from 'node:assert/strict';
import {keepSongScreenAwake} from '../public/features/songs.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const doc=new EventTarget(),win=new EventTarget();
  doc.visibilityState='visible';
  const timers=new Map(),locks=[];
  let id=0;
  win.setTimeout=fn=>{timers.set(++id,fn);return id;};
  win.clearTimeout=id=>timers.delete(id);
  const wakeLock={async request(type){
    assert.equal(type,'screen');
    const lock=new EventTarget();
    lock.released=false;
    lock.release=async()=>{if(!lock.released){lock.released=true;lock.dispatchEvent(new Event('release'));}};
    locks.push(lock);
    return lock;
  }};
  return {doc,win,timers,locks,wakeLock};
}
test('song presentation holds the wake lock until exit and reacquires when foregrounded',async()=>{
  const {doc,win,timers,locks,wakeLock}=fixture();
  const stop=keepSongScreenAwake(doc,win,wakeLock);
  await tick();
  assert.equal(locks.length,1);
  assert.equal(locks[0].released,false);
  win.dispatchEvent(new Event('focus'));
  await tick();
  assert.equal(locks.length,1);
  doc.visibilityState='hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(locks[0].released,true);
  assert.equal(timers.size,0);
  doc.visibilityState='visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  await tick();
  assert.equal(locks.length,2);
  assert.equal(locks[1].released,false);
  // A system release while visible retries, without an app-imposed deadline.
  await locks[1].release();
  assert.equal(timers.size,1);
  const [key,callback]=timers.entries().next().value;
  timers.delete(key);callback();
  await tick();
  assert.equal(locks.length,3);
  stop();
  assert.equal(locks[2].released,true);
  assert.equal(timers.size,0);
  win.dispatchEvent(new Event('focus'));
  await tick();
  assert.equal(locks.length,3);
});
test('late lock acquisition after exiting or pagehide releases immediately',async()=>{
  const f=fixture();
  let resolve;
  const wakeLock={request:()=>new Promise(r=>{resolve=r;})};
  for(const action of ['close','pagehide']){
    const stop=keepSongScreenAwake(f.doc,f.win,wakeLock);
    if(action==='close')stop();else f.win.dispatchEvent(new Event('pagehide'));
    const lock=await f.wakeLock.request('screen');
    resolve(lock);
    await tick();
    assert.equal(lock.released,true);
    stop();
  }
});
test('unsupported or denied wake lock does not interfere with presentation',async()=>{
  const {doc,win}=fixture();
  keepSongScreenAwake(doc,win,null)();
  const stop=keepSongScreenAwake(doc,win,{request:async()=>{throw Error('denied');}});
  await tick();stop();
});
