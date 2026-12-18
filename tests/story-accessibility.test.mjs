import {test} from 'node:test';
import assert from 'node:assert/strict';
import {wireStoryPlayback,stopStoryPlayback} from '../public/story-playback.js';

// Simulate the photo timer and keyboard-operable button without a browser.
function harness(reduce,previous=null,next=null,video=false,photoReady=true,ready=true,community=false){
  const saved=new Map(),set=(k,v)=>{saved.set(k,Object.getOwnPropertyDescriptor(globalThis,k));Object.defineProperty(globalThis,k,{configurable:true,writable:true,value:v});};
  let now=0,tick,pause,mute,fill,sequence=0,playFailure,plays=0,frozenVideo=false,commentsOpened=0;
  const timers=new Map();
  class Element extends EventTarget {setAttribute(name,value){this[name]=value;}}
  const media=Object.assign(new Element(),{
    paused:true,ended:false,readyState:4,duration:20,currentTime:0,complete:photoReady,naturalWidth:photoReady?160:0,
    play(){
      plays++;
      if(playFailure){const error=playFailure;playFailure=undefined;return Promise.reject(error);}
      frozenVideo=false;this.paused=false;this.dispatchEvent(new Event('play'));return Promise.resolve();
    },
    pause(){this.paused=true;this.dispatchEvent(new Event('pause'));},
    getBoundingClientRect(){return {left:20,width:200};},
    removeAttribute(){},load(){}
  });
  const head={prepend(button){if(button['aria-label']==='Unmute video')mute=button;
    else pause=button;}},progress={style:{setProperty(name,value){fill=value;}}};
  const classes=new Set();
  const panel=Object.assign(new EventTarget(),{classList:{add:value=>classes.add(value),remove:value=>classes.delete(value)},querySelector(s){return ({'.glimmer-video':media,'.reel-photo':media,'.story-progress .active':progress,'.story-head':head,'[data-glimmer-comments]':community?{click(){commentsOpened++;}}:null})[s];}});
  const document=Object.assign(new EventTarget(),{hidden:false,activeElement:null,createElement:()=>new Element(),querySelector:()=>null});
  const main=Object.assign(new EventTarget(),{querySelector:()=>null});
  const window=new EventTarget();
  set('localStorage',{getItem:()=> 'true'});
  set('document',document);set('window',window);
  set('location',{hash:'#glimmers/test'});set('performance',{now:()=>now});set('matchMedia',()=>({matches:reduce}));
  set('requestAnimationFrame',fn=>{tick=fn;return 1;});
  set('cancelAnimationFrame',()=>{tick=null;});
  set('setTimeout',(fn,delay)=>{const id=++sequence;timers.set(id,{fn,at:now+delay});return id;});
  set('clearTimeout',id=>timers.delete(id));
  wireStoryPlayback(panel,video?{video:'/video.mp4'}:{photo:'/photo.jpg'},previous,next,main,undefined,direction=>{location.hash=direction>0?"glimmers/next-author":"glimmers/previous-author";},{ready:()=>ready});
  const advanceFrame=end=>{
    if(video&&!media.paused&&!document.hidden&&!frozenVideo)media.currentTime+=(end-now)/1000;
    now=end;const frame=tick;tick=null;frame?.(now);
  };
  const touch=(type,x=50,y=100)=>{
    const e=new Event(type);Object.assign(e,{pointerId:1,pointerType:'touch',clientX:x,clientY:y});media.dispatchEvent(e);
  };
  return {
    get mute(){return mute;},get pause(){return pause;},get fill(){return fill;},get hash(){return location.hash;},get paused(){return media.paused;},
    get commentsOpened(){return commentsOpened;},get plays(){return plays;},get currentTime(){return media.currentTime;},get controlsFaded(){return classes.has('glimmer-held');},
    reveal(){ready=true;panel.dispatchEvent(new Event('glimmerready'));},
    pageEvent(type){window.dispatchEvent(new Event(type));},
    docEvent(type){document.dispatchEvent(new Event(type));},
    osPause(){media.pause();},
    silentPause(){media.paused=true;},
    freezeVideo(){frozenVideo=true;},
    failNextPlay(name){playFailure=Object.assign(new Error(name),{name});},
    dropFrame(ms){now+=ms;tick=null;},
    skipFrames(ms){advanceFrame(now+ms);},
    advance(ms){
      const end=now+ms;
      while(now<end){
        const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
        const step=Math.min(end,now+100,next?.[1].at??Infinity);
        advanceFrame(step);
        if(next&&next[1].at<=now){
          timers.delete(next[0]);next[1].fn();
        }
      }
    },
    swipe(dy,dx=0){touch('pointerdown');touch('pointermove',50+dx,100+dy);touch('pointerup',50+dx,100+dy);},
    key(key){document.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key}));},
    touch,tap(x=180){touch('pointerdown',x);touch('pointerup',x);},
    loadPhoto(){media.complete=true;media.naturalWidth=160;media.dispatchEvent(new Event('load'));},
    hide(hidden){document.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'));},
    cleanup(){stopStoryPlayback();for(const [k,d] of saved)d?Object.defineProperty(globalThis,k,d):delete globalThis[k];}
  };
}
test('unmuting a Glimmer rewinds only during the first two seconds of playback',()=>{
  const h=harness(false,null,null,true);
  try{
    h.skipFrames(1999);
    h.mute.dispatchEvent(new Event('click'));
    assert.equal(h.currentTime,0);
    assert.equal(h.mute['aria-label'],'Mute video');
    h.skipFrames(1000);
    h.mute.dispatchEvent(new Event('click'));
    assert.equal(h.currentTime,1);
    h.skipFrames(1000);
    h.mute.dispatchEvent(new Event('click'));
    assert.equal(h.currentTime,2);
    assert.equal(h.mute['aria-label'],'Mute video');
  }finally{h.cleanup();}
});
test('photo advancement can be paused and resumed explicitly',()=>{
  const h=harness(false);try{assert.equal(h.pause['aria-label'],'Pause photo advancement');h.advance(1000);const fill=h.fill;h.pause.dispatchEvent(new Event('click'));assert.equal(h.pause['aria-label'],'Resume photo advancement');h.advance(8000);assert.equal(h.fill,fill);assert.equal(h.hash,'#glimmers/test');h.pause.dispatchEvent(new Event('click'));h.advance(5001);assert.equal(h.hash,'glimmers/browse');}finally{h.cleanup();}
});
test('reduced-motion preference disables automatic photo advancement initially',()=>{
  const h=harness(true);try{assert.equal(h.pause['aria-label'],'Resume photo advancement');h.advance(10000);assert.equal(h.hash,'#glimmers/test');h.pause.dispatchEvent(new Event('click'));h.advance(6001);assert.equal(h.hash,'glimmers/browse');}finally{h.cleanup();}
});
test('photo advancement waits until the photo is visible',()=>{
  const h=harness(false,null,null,false,false);
  try{
    h.advance(7000);assert.equal(h.hash,'#glimmers/test');assert.equal(Number(h.fill),0);
    h.loadPhoto();h.advance(1000);assert.ok(Number(h.fill)>0);
  }finally{h.cleanup();}
});
test('photo progress advances per frame and excludes time in a hidden tab',()=>{
  const h=harness(false);
  try {
    h.advance(16);
    const first=Number(h.fill);
    assert.ok(first>0);
    h.advance(16);
    assert.ok(Number(h.fill)>first);
    const before=Number(h.fill);
    h.hide(true);
    h.advance(5000);
    assert.equal(Number(h.fill),before);
    h.hide(false);
    h.advance(16);
    assert.ok(Number(h.fill)>before&&Number(h.fill)<before+.01);
  } finally {h.cleanup();}
});

test('horizontal swipes navigate authors, upward swipes without comments do nothing and downward swipes dismiss',()=>{
 const h=harness(false,{id:'previous'},{id:'next'});try{h.swipe(-90);assert.equal(h.hash,'#glimmers/test');h.swipe(0,-90);assert.equal(h.hash,'glimmers/next-author');h.swipe(0,90);assert.equal(h.hash,'glimmers/previous-author');h.swipe(90);assert.equal(h.hash,'glimmers/browse');}finally{h.cleanup();}
});

test('horizontal arrow keys switch authors while vertical arrows still navigate individual glimmers',()=>{
 const h=harness(false,{id:'previous'},{id:'next'});try{
  h.key('ArrowRight');assert.equal(h.hash,'glimmers/next-author');
  h.key('ArrowLeft');assert.equal(h.hash,'glimmers/previous-author');
  h.key('ArrowDown');assert.equal(h.hash,'glimmers/next');
  h.key('ArrowUp');assert.equal(h.hash,'glimmers/previous');
 }finally{h.cleanup();}
});

for(const video of [false,true])test((video?'Video':'Photo')+' Glimmer tap skips and hold temporarily pauses playback',()=>{
 const h=harness(false,{id:'previous'},{id:'next'},video);
 try{
  const fill=()=>Number(h.fill);
  h.advance(100);
  const initial=fill();
  h.tap();assert.equal(h.hash,"glimmers/next");h.advance(400);assert.ok(fill()>initial);
  h.touch('pointerdown');h.advance(400);
  const held=fill();
  if(video)assert.equal(h.paused,true);
  h.advance(900);assert.equal(fill(),held);
  h.touch('pointerup');h.advance(100);assert.ok(fill()>held);
  if(video)assert.equal(h.paused,false);
  h.pause.dispatchEvent(new Event("click"));h.advance(400);
  const paused=fill();
  if(video)assert.equal(h.paused,true);
  h.touch('pointerdown');h.advance(400);h.touch('pointerup');h.advance(300);
  assert.equal(fill(),paused);
  h.swipe(-90,10);h.advance(400);assert.equal(fill(),paused);
  assert.equal(h.hash,'glimmers/next');
  h.pause.dispatchEvent(new Event('click'));h.advance(400);assert.ok(fill()>paused);
 }finally{h.cleanup();}
});

for(const video of [false,true])test((video?'Video':'Photo')+' dismisses only on a deliberate downward swipe',()=>{
 const h=harness(false,{id:'previous'},{id:'next'},video);
 try{
  h.swipe(30,10);assert.equal(h.hash,'#glimmers/test');
  h.swipe(70,70);assert.equal(h.hash,'#glimmers/test');
  h.swipe(85,10);assert.equal(h.hash,'glimmers/browse');
 }finally{h.cleanup();}
});

for(const video of [false,true])test((video?'Video':'Photo')+' taps navigate according to the two halves of the media',()=>{
 const h=harness(false,{id:'previous'},{id:'next'},video);
 try{
  h.tap(45);assert.equal(h.hash,'glimmers/previous');
  h.tap(119);assert.equal(h.hash,'glimmers/previous');
  h.tap(120);assert.equal(h.hash,'glimmers/next');
  h.tap(200);assert.equal(h.hash,'glimmers/next');
 }finally{h.cleanup();}
});
test('left tap at the start stays on the glimmer, right tap at the end closes',()=>{
 const h=harness(false);
 try{
  h.tap(45);assert.equal(h.hash,'#glimmers/test');
  h.tap(200);assert.equal(h.hash,'glimmers/browse');
 }finally{h.cleanup();}
});

for(const video of [false,true])test((video?'Video':'Photo')+' Glimmer resumes after pagehide/pageshow with a cancelled touch and no background time',()=>{
 const h=harness(false,null,{id:'next'},video);
 try{
  h.advance(500);const before=Number(h.fill);
  h.touch('pointerdown');
  h.pageEvent('pagehide');
  h.advance(60000);
  assert.equal(Number(h.fill),before);
  assert.equal(h.hash,'#glimmers/test');
  if(video)assert.equal(h.paused,true);
  h.pageEvent('pageshow');h.advance(300);
  assert.ok(Number(h.fill)>before);
  assert.equal(h.hash,'#glimmers/test');
  if(video)assert.equal(h.paused,false);
 }finally{h.cleanup();}
});
for(const video of [false,true])test((video?'Video':'Photo')+' honors manual pause across blur/focus and visibility changes',()=>{
 const h=harness(false,null,{id:'next'},video);
 try{
  h.advance(500);h.pause.dispatchEvent(new Event('click'));const before=Number(h.fill);
  h.pageEvent('blur');h.hide(true);h.advance(10000);h.hide(false);h.pageEvent('focus');h.advance(2000);
  assert.equal(Number(h.fill),before);
  assert.equal(h.pause['aria-label'],video?'Play video':'Resume photo advancement');
  h.pause.dispatchEvent(new Event('click'));h.advance(300);assert.ok(Number(h.fill)>before);
 }finally{h.cleanup();}
});
test('photo clock restarts after a discarded animation frame on foreground focus',()=>{
 const h=harness(false,null,{id:'next'});
 try{
  h.advance(500);const before=Number(h.fill);
  h.dropFrame(60000);h.pageEvent('focus');h.advance(100);
  assert.ok(Number(h.fill)>before&&Number(h.fill)<before+.1);
  assert.equal(h.hash,'#glimmers/test');
 }finally{h.cleanup();}
});
test('photo clock ignores a background-sized frame gap even when no lifecycle event arrived',()=>{
 const h=harness(false,null,{id:'next'});
 try{
  h.advance(500);const before=Number(h.fill);
  h.skipFrames(60000);assert.equal(Number(h.fill),before);
  h.advance(100);assert.ok(Number(h.fill)>before);assert.equal(h.hash,'#glimmers/test');
 }finally{h.cleanup();}
});
test('video retries an OS pause arriving after foreground restoration',async()=>{
 const h=harness(false,null,{id:'next'},true);
 try{
  await Promise.resolve();h.advance(500);h.hide(true);h.advance(10000);h.hide(false);
  await Promise.resolve();h.advance(100);h.osPause();const before=h.currentTime;
  h.advance(500);await Promise.resolve();
  assert.equal(h.paused,false);assert.ok(h.currentTime>before);
 }finally{h.cleanup();}
});
test('transient video play interruption after return is retried, not treated as manual pause',async()=>{
 const h=harness(false,null,{id:'next'},true);
 try{
  await Promise.resolve();h.advance(500);h.hide(true);h.failNextPlay('AbortError');h.hide(false);
  await Promise.resolve();await Promise.resolve();
  assert.equal(h.pause['aria-label'],'Pause video');
  const before=h.currentTime;
  h.advance(600);await Promise.resolve();assert.equal(h.paused,false);assert.ok(h.currentTime>before);
 }finally{h.cleanup();}
});
test('video that reports playing but has a frozen clock is re-primed once on foreground focus',async()=>{
 const h=harness(false,null,{id:'next'},true);
 try{
  await Promise.resolve();h.advance(500);const before=h.currentTime,plays=h.plays;
  h.freezeVideo();h.pageEvent('focus');h.advance(1200);await Promise.resolve();
  assert.equal(h.plays,plays+1);assert.ok(h.currentTime>before);
 }finally{h.cleanup();}
});
test('autoplay denial offers an explicit Play button and can retry on the next foreground',async()=>{
 const h=harness(false,null,{id:'next'},true);
 try{
  await Promise.resolve();h.hide(true);h.failNextPlay('NotAllowedError');h.hide(false);
  await Promise.resolve();await Promise.resolve();assert.equal(h.pause['aria-label'],'Play video');
  h.pageEvent('focus');await Promise.resolve();assert.equal(h.paused,false);
  assert.equal(h.pause['aria-label'],'Pause video');
 }finally{h.cleanup();}
});

test('video foreground watchdog recovers even when a native pause event is lost',async()=>{
 const h=harness(false,null,{id:'next'},true);
 try{
  await Promise.resolve();h.advance(500);h.pageEvent('focus');h.silentPause();
  const before=h.currentTime;h.advance(1300);await Promise.resolve();
  assert.equal(h.paused,false);assert.ok(h.currentTime>before);
 }finally{h.cleanup();}
});

for(const video of [false,true])test((video?'Video':'Photo')+' does not advance underneath a loading or transitioning slide',()=>{
 const h=harness(false,null,{id:'next'},video,true,false);
 try{
  h.advance(9000);assert.equal(Number(h.fill),0);assert.equal(h.hash,'#glimmers/test');
  if(video)assert.equal(h.paused,true);
  h.reveal();h.advance(300);assert.ok(Number(h.fill)>0);
  if(video)assert.equal(h.paused,false);
 }finally{h.cleanup();}
});

for(const video of [false,true])test((video?'Video':'Photo')+' fades controls only on a deliberate hold and restores them on release or interruption',()=>{
 const h=harness(false,{id:'previous'},{id:'next'},video);
 try{
  h.advance(100);
  h.touch('pointerdown');h.advance(200);assert.equal(h.controlsFaded,false);
  h.touch('pointerup');assert.equal(h.controlsFaded,false);
  h.touch('pointerdown');h.advance(350);assert.equal(h.controlsFaded,true);
  const before=Number(h.fill);h.advance(800);assert.equal(Number(h.fill),before);
  h.touch('pointerup');assert.equal(h.controlsFaded,false);h.advance(100);assert.ok(Number(h.fill)>before);
  h.touch('pointerdown');h.advance(350);assert.equal(h.controlsFaded,true);
  h.touch('pointermove',65,100);assert.equal(h.controlsFaded,true);
  h.touch('pointercancel');assert.equal(h.controlsFaded,false);
  h.touch('pointerdown');h.advance(350);assert.equal(h.controlsFaded,true);
  h.pageEvent('pagehide');assert.equal(h.controlsFaded,false);
  h.pageEvent('pageshow');assert.equal(h.controlsFaded,false);
  h.pause.dispatchEvent(new Event('click'));assert.equal(h.controlsFaded,false);
  h.touch('pointerdown');h.advance(350);assert.equal(h.controlsFaded,true);
  h.touch('lostpointercapture');assert.equal(h.controlsFaded,false);
  const paused=Number(h.fill);h.advance(500);assert.equal(Number(h.fill),paused);
 }finally{h.cleanup();}
});

for(const video of [false,true])test((video?'Video':'Photo')+' hold locks Glimmer navigation despite finger drift until release',()=>{
 const h=harness(false,{id:'previous'},{id:'next'},video);
 try{
  h.advance(100);
  for(const [x,y] of [[180,100],[-100,100],[50,250]]){
   const route=h.hash;
   h.touch('pointerdown',50,100);h.advance(350);
   const before=Number(h.fill);
   h.touch('pointermove',x,y);h.advance(600);
   assert.equal(h.controlsFaded,true);
   assert.equal(Number(h.fill),before);
   assert.equal(h.hash,route);
   h.touch('pointerup',x,y);
   assert.equal(h.controlsFaded,false);
   assert.equal(h.hash,route);
   h.advance(100);assert.ok(Number(h.fill)>before);
  }
  // A new, unheld swipe is allowed immediately after the locked hold.
  h.swipe(0,-85);assert.equal(h.hash,'glimmers/next-author');
 }finally{h.cleanup();}
});

for(const video of [false,true])test((video?'Video':'Photo')+' upward swipe opens community comments without navigating',()=>{
  const h=harness(false,{id:'previous'},{id:'next'},video,true,true,true);
  try{
    h.swipe(-30);h.swipe(-90,90);assert.equal(h.commentsOpened,0);
    h.swipe(-90,10);assert.equal(h.commentsOpened,1);assert.equal(h.hash,'#glimmers/test');
    h.touch('pointerdown');h.advance(400);h.touch('pointermove',50,10);h.touch('pointerup',50,10);
    assert.equal(h.commentsOpened,1);
  }finally{h.cleanup();}
});
