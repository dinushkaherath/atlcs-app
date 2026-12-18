import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../public/viewport.js',import.meta.url),'utf8');
function setup(initialGap,initialHeight=800){
  const attrs=new Set(), listeners={}, viewportListeners={};
  let scroll=700-initialGap, keyboardInset=0;
  const properties=new Map();
  const viewport={height:initialHeight,offsetTop:0,addEventListener:(type,fn)=>viewportListeners[type]=fn};
  const log={isConnected:true,scrollHeight:1200,
    get clientHeight(){return attrs.has('data-keyboard-open')&&!attrs.has('data-keyboard-modal')?Math.max(0,500-keyboardInset):500;},
    get scrollTop(){return Math.min(scroll,this.scrollHeight-this.clientHeight);},
    set scrollTop(value){scroll=Math.max(0,Math.min(value,this.scrollHeight-this.clientHeight));}};
  const thread={isConnected:true,querySelector:()=>log,closest:()=>thread};
  const field={matches:()=>true,closest:selector=>selector==='.messages-search-float'?null:thread};
  const root={toggleAttribute:(key,on)=>on?attrs.add(key):attrs.delete(key),style:{setProperty(key,value){properties.set(key,value);if(key==='--keyboard-inset')keyboardInset=parseFloat(value);},removeProperty(key){properties.delete(key);if(key==='--keyboard-inset')keyboardInset=0;}},removeAttribute:key=>attrs.delete(key)};
  const document={documentElement:root,activeElement:field,addEventListener:(type,fn)=>listeners[type]=fn};
  const window={visualViewport:viewport,innerHeight:800,innerWidth:390,addEventListener(){}};
  const mobile={matches:true};
  runInNewContext(source,{window,document,matchMedia:()=>mobile,setTimeout:()=>1,clearTimeout(){},queueMicrotask:fn=>fn()});
  const resize=height=>{viewport.height=height;viewportListeners.resize();};
  return {log,document,window,resize,listeners,field,viewport,viewportListeners,properties,attrs,mobile};
}
for(const gap of [0,180])test(`keyboard resizing preserves bottom-relative chat position (gap ${gap})`,()=>{
  const {log,document,resize,listeners,field}=setup(gap);
  listeners.focusin({target:field});
  for(const height of [650,500,480]){
    resize(height);
    assert.equal(log.scrollHeight-log.clientHeight-log.scrollTop,gap);
  }
  document.activeElement=null;
  listeners.focusout();
  resize(650);resize(800);
  assert.equal(log.scrollHeight-log.clientHeight-log.scrollTop,gap);
});

test('focus and transient pre-keyboard offsets do not move the thread chrome',()=>{
  const {log,resize,listeners,field,viewport,viewportListeners,properties,attrs}=setup(0);
  listeners.focusin({target:field});
  assert.equal(log.clientHeight,500);
  viewport.offsetTop=220;
  viewportListeners.scroll();
  assert.equal(properties.has('--thread-viewport-top'),false);
  resize(760);
  assert.equal(log.clientHeight,500);
  assert.equal(attrs.has('data-keyboard-open'),false);
  viewport.offsetTop=0;
  resize(480);
  assert.equal(properties.has('--thread-viewport-top'),false);
  assert.equal(log.scrollHeight-log.clientHeight-log.scrollTop,0);
});

test('footer visibility depends on software keyboard detection, not editor focus',()=>{
  const css=readFileSync(new URL('../public/styles/refinements.css',import.meta.url),'utf8');
  assert.match(css,/html\[data-keyboard-open\]:not\(\[data-keyboard-modal\]\) \.shell > :is\(\.mobile-nav,\.staff-list-tabs,\.mini\)\{display:none!important\}/);
  assert.doesNotMatch(css,/[^{}]*data-message-editor[^{}]*\.mobile-nav[^{}]*\{[^{}]*visibility:\s*hidden/);
  const {resize,listeners,field,attrs}=setup(0);
  listeners.focusin({target:field});
  assert.equal(attrs.has('data-keyboard-open'),false);
  resize(480);
  assert.equal(attrs.has('data-keyboard-open'),true);
  resize(800);
  assert.equal(attrs.has('data-keyboard-open'),false);
});

test('full-screen dialog viewport measurement handles browser controls and overscroll',()=>{
  const {document,resize,viewport,viewportListeners,properties,mobile}=setup(0);
  document.activeElement=null;
  assert.equal(properties.get('--acs-visible-bottom'),'800px');
  resize(726.4);
  assert.equal(properties.get('--acs-visible-bottom'),'726px');
  viewport.offsetTop=38;
  viewportListeners.scroll();
  assert.equal(properties.get('--acs-visible-bottom'),'764px');
  viewport.offsetTop=-24;
  viewportListeners.scroll();
  assert.equal(properties.get('--acs-visible-bottom'),'726px');
  resize(0);
  assert.equal(properties.get('--acs-visible-bottom'),'726px');
  viewport.offsetTop=0;
  resize(824);
  assert.equal(properties.get('--acs-visible-bottom'),'824px');
  mobile.matches=false;
  resize(800);
  assert.equal(properties.has('--acs-visible-bottom'),false);
});

test('conversation chrome uses the shell row, with only history scrolling',()=>{
  const css=readFileSync(new URL('../public/styles/layout.css',import.meta.url),'utf8');
  assert.match(css,/\.messages-page\.direct-thread:has\(\.conversation\)\{\s*display:grid;grid-template-rows:minmax\(0,1fr\);height:100%;min-height:0;/);
  assert.match(css,/\.direct-thread \.conversation\{min-height:0;overflow:clip;isolation:isolate\}/);
  assert.doesNotMatch(css,/--thread-chrome-top|--thread-content-top|--chat-bottom-reserve|2147483647/);
  const {log,resize,listeners,field,viewport,viewportListeners,properties}=setup(0);
  listeners.focusin({target:field});
  resize(480);
  viewport.offsetTop=120;viewportListeners.scroll();
  assert.equal(properties.get('--keyboard-inset'),'200px');
  assert.equal(properties.has('--thread-viewport-top'),false);
  assert.equal(log.scrollHeight-log.clientHeight-log.scrollTop,0);
});

test('footer is a non-scrolling shell row and never consumes measured viewport offsets',()=>{
  const layout=readFileSync(new URL('../public/styles/layout.css',import.meta.url),'utf8');
  const refinements=readFileSync(new URL('../public/styles/refinements.css',import.meta.url),'utf8');
  assert.match(layout,/\.mobile-nav\{position:relative;z-index:var\(--acs-layer-chrome\);flex:none;/);
  assert.match(refinements,/\.shell\{position:absolute;inset:var\(--keyboard-top,0px\) 0 auto;display:flex;flex-direction:column;height:var\(--acs-presentation-height\);overflow:clip;isolation:isolate\}/);
  assert.match(refinements,/#page-scroll\{flex:1 1 0;min-height:0;min-width:0;overflow:auto;/);
  assert.doesNotMatch(layout+refinements,/--mobile-dock-inset/);
  assert.doesNotMatch(layout+refinements,/\.mobile-nav[^{}]*\{[^{}]*(?:bottom|inset):[^;}]*var\(/);
});

test('keyboard constrains the active dialog through focus changes and invalid measurements',()=>{
  const {document,resize,listeners,field,viewport,viewportListeners,attrs,properties}=setup(0);
  const dialogAttrs=new Set();
  const dialog={open:true,isConnected:true,matches:selector=>selector==='dialog[open]',
    setAttribute:key=>dialogAttrs.add(key),removeAttribute:key=>dialogAttrs.delete(key)};
  field.closest=selector=>selector==='dialog[open]'?dialog:null;
  listeners.focusin({target:field});
  assert.equal(dialogAttrs.has('data-keyboard-dialog'),false);
  resize(470);
  assert.equal(dialogAttrs.has('data-keyboard-dialog'),true);
  assert.equal(attrs.has('data-keyboard-modal'),true);
  viewport.offsetTop=80;viewportListeners.scroll();
  assert.equal(properties.get('--keyboard-top'),'80px');
  assert.equal(properties.get('--keyboard-inset'),'250px');
  resize(0);
  assert.equal(properties.get('--keyboard-viewport'),'470px');
  assert.equal(dialogAttrs.has('data-keyboard-dialog'),true);
  document.activeElement=null;
  listeners.focusout();
  assert.equal(dialogAttrs.has('data-keyboard-dialog'),true);
  viewport.offsetTop=0;resize(800);
  assert.equal(attrs.has('data-keyboard-open'),false);
  assert.equal(dialogAttrs.has('data-keyboard-dialog'),false);
  document.activeElement=field;listeners.focusin({target:field});resize(420);
  assert.equal(dialogAttrs.has('data-keyboard-dialog'),true);
  dialog.open=false;document.activeElement=null;listeners.focusout();
  assert.equal(dialogAttrs.has('data-keyboard-dialog'),false);
  assert.equal(attrs.has('data-keyboard-modal'),true);
  resize(800);
  assert.equal(attrs.has('data-keyboard-modal'),false);
});

test('keyboard mode does not flicker around the opening threshold',()=>{
  const {resize,listeners,field,attrs}=setup(0);
  listeners.focusin({target:field});
  resize(700);
  assert.equal(attrs.has('data-keyboard-open'),true);
  resize(720);
  assert.equal(attrs.has('data-keyboard-open'),true);
  resize(760);
  assert.equal(attrs.has('data-keyboard-open'),false);
  resize(720);
  assert.equal(attrs.has('data-keyboard-open'),false);
});

test('keyboard dismissal clears residual native document pan without changing the chat anchor',()=>{
  const {document,window,resize,listeners,field,log}=setup(180);
  listeners.focusin({target:field});
  resize(480);
  document.querySelector=selector=>selector==='.shell'?{getBoundingClientRect:()=>({height:800})}:null;
  window.scrollY=75;
  window.scrollTo=(x,y)=>{window.scrollX=x;window.scrollY=y;};
  resize(800);
  assert.equal(window.scrollY,0);
  assert.equal(log.scrollHeight-log.clientHeight-log.scrollTop,180);
});

test('an oversized startup viewport measurement cannot leave keyboard mode stuck',()=>{
  const {resize,listeners,field,attrs}=setup(0,1600);
  listeners.focusin({target:field});
  resize(400);
  assert.equal(attrs.has('data-keyboard-open'),true);
  resize(800);
  assert.equal(attrs.has('data-keyboard-open'),false);
});

test('rotation clears document pan and ignores a late portrait viewport measurement',()=>{
  const {document,window,resize,log,attrs}=setup(180);
  document.querySelector=selector=>selector==='.shell'?{getBoundingClientRect:()=>({height:window.innerHeight})}:null;
  window.scrollTo=(x,y)=>{window.scrollX=x;window.scrollY=y;};
  window.innerWidth=800;window.innerHeight=390;
  window.scrollY=160;
  resize(800);
  assert.equal(window.scrollY,0);
  resize(390);
  assert.equal(attrs.has('data-keyboard-open'),false);
  assert.equal(log.scrollHeight-log.clientHeight-log.scrollTop,180);
});

test('keyboard uses the visual rectangle even if Safari also reports a smaller layout viewport',()=>{
  const {window,viewport,resize,listeners,field,properties,attrs}=setup(0);
  listeners.focusin({target:field});
  // Safari can report these dimensions independently during the animation.
  window.innerHeight=340;
  viewport.offsetTop=75;
  resize(420);
  assert.equal(attrs.has('data-keyboard-open'),true);
  assert.equal(properties.get('--keyboard-viewport'),'420px');
  assert.equal(properties.get('--keyboard-top'),'75px');
  window.innerHeight=800;
  viewport.offsetTop=0;
  resize(800);
  assert.equal(attrs.has('data-keyboard-open'),false);
});
