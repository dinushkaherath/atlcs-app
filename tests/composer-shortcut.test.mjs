import test from 'node:test';
import assert from 'node:assert/strict';
import {keepComposerFocus} from '../public/features/forms.js';

function setup(enabled=true){
  globalThis.localStorage={getItem:()=>JSON.stringify(enabled)};
  const input=new EventTarget(),send=new EventTarget(),submissions=[];
  const form={elements:{body:input},querySelector:()=>send,requestSubmit:button=>submissions.push(button)};
  keepComposerFocus(form);
  const press=(props={})=>{
    const event=Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter',...props});
    input.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return {press,send,submissions};
}
test('composer submits through the existing send button with Command or Control Enter',()=>{
  const {press,send,submissions}=setup();
  assert.equal(press({metaKey:true}),true);
  assert.equal(press({ctrlKey:true}),true);
  assert.deepEqual(submissions,[send,send]);
});
test('disabled keyboard shortcuts leave modified Enter alone',()=>{
  const {press,submissions}=setup(false);
  assert.equal(press({ctrlKey:true}),false);
  assert.equal(submissions.length,0);
});
test('composer preserves newlines and IME composition, and avoids repeated or busy sends',()=>{
  const {press,send,submissions}=setup();
  for(const props of [{},{shiftKey:true},{ctrlKey:true,shiftKey:true},{ctrlKey:true,altKey:true},{metaKey:true,isComposing:true},{ctrlKey:true,keyCode:229},{ctrlKey:true,key:'a'}])assert.equal(press(props),false);
  assert.equal(press({ctrlKey:true,repeat:true}),true);
  send.disabled=true;
  assert.equal(press({metaKey:true}),true);
  assert.equal(submissions.length,0);
});
