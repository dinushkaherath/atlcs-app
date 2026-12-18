import test from 'node:test';
import assert from 'node:assert/strict';
import {bindSearchEnter} from '../public/ui.js';

function fixture(prepare){
  const input=new EventTarget();
  input.value='query';
  input.isConnected=true;
  input.ownerDocument={activeElement:input};
  let focuses=0,clicks=0;
  const result={click(){clicks++;},focus(){focuses++;input.ownerDocument.activeElement=result;},closest(){return null;}};
  let first=result;
  bindSearchEnter(input,()=>first,prepare);
  function press(properties={}){
    const event=Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter',...properties});
    input.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return {input,press,result,focuses:()=>focuses,clicks:()=>clicks,clearResult:()=>{first=null;}};
}
test('search Enter focuses the first result without activation and ignores composing searches',()=>{
  const f=fixture();
  assert.equal(f.press({isComposing:true}),false);
  assert.equal(f.press({ctrlKey:true}),false);
  assert.equal(f.press({repeat:true}),true);
  assert.equal(f.focuses(),0);
  assert.equal(f.press(),true);
  assert.equal(f.focuses(),1);
  assert.equal(f.input.ownerDocument.activeElement,f.result);
  assert.equal(f.clicks(),0);
  f.input.ownerDocument.activeElement=f.input;
  f.result.disabled=true;
  assert.equal(f.press(),true);
  assert.equal(f.focuses(),1);
  f.result.disabled=false;
  f.input.value='';
  assert.equal(f.press(),true);
  assert.equal(f.focuses(),1);
  f.input.value='query';
  f.clearResult();
  assert.equal(f.press(),true);
  f.input.value='';
  assert.equal(f.press(),true);
  assert.equal(f.focuses(),1);
});
test('delayed search Enter never focuses results after query or focus changes',async()=>{
  let finish;
  const f=fixture(()=>new Promise(resolve=>{finish=resolve;}));
  f.press();
  f.input.value='new query';
  f.input.dispatchEvent(new Event('input'));
  finish();
  await Promise.resolve();
  assert.equal(f.focuses(),0);
  f.press();
  f.input.dispatchEvent(new Event('blur'));
  finish();
  await Promise.resolve();
  assert.equal(f.focuses(),0);
  f.press();
  finish();
  await Promise.resolve();
  assert.equal(f.focuses(),1);
});
