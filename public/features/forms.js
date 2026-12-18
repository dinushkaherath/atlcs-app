import {keyboardShortcutsEnabled,bindSearchEnter,confirmAction} from '../ui.js';

const inputGuards=new WeakMap();
const guardSelector='[data-protected-input]';
const discardMessage='Discard your unsaved changes?';

function fieldValues(form) {
  return [...form.querySelectorAll('input,select,textarea')].filter(field=>
    !['button','submit','reset','hidden','password','search'].includes(field.type)&&!field.readOnly&&!field.hasAttribute('data-draft-ignore')
  ).map(field=>{
    if (field.type==='file') return [...field.files].map(file=>[file.name,file.size,file.lastModified]);
    if (field.type==='radio'||field.type==='checkbox') return field.checked;
    if (field.multiple) return [...field.selectedOptions].map(option=>option.value);
    return field.value;
  });
}

export function protectInput(element,{changed,extra,snapshot=()=>[fieldValues(element),extra?.()],preserveOnNavigation=false}={}) {
  let saved=changed?null:JSON.stringify(snapshot());
  const dirty=changed??(()=>JSON.stringify(snapshot())!==saved);
  inputGuards.set(element,{dirty,preserveOnNavigation});
  element.dataset.protectedInput='';
  return {
    dirty,
    saved(){saved=JSON.stringify(snapshot());},
    async discard(message=discardMessage){
      return !dirty()||await confirmAction(message,{label:'Discard changes',danger:true});
    }
  };
}

export function hasUnsavedInput(root=document,{leaving=false}={}) {
  const elements=root.matches?.(guardSelector)?[root,...root.querySelectorAll(guardSelector)]:root.querySelectorAll(guardSelector);
  return [...elements].some(element=>{
    const guard=inputGuards.get(element);
    return guard&&(!leaving||!guard.preserveOnNavigation)&&guard.dirty();
  });
}

export function clearInputProtection() {
  for (const element of document.querySelectorAll(guardSelector)) {
    inputGuards.delete(element);
    delete element.dataset.protectedInput;
  }
}

export function protectDialog(dialog,guard,{closeButton,onDiscard,isSubmitting=()=>Boolean(dialog.querySelector('button[type=submit]:disabled'))}={}) {
  let confirming=false;
  async function close() {
    if (confirming||isSubmitting()) return;
    confirming=true;
    try {
      if (!await guard.discard()||!dialog.open) return;
      onDiscard?.();
      dialog.close();
    } finally {confirming=false;}
  }
  if (closeButton) closeButton.onclick=close;
  dialog.addEventListener('cancel',event=>{event.preventDefault();void close();});
  dialog.addEventListener('submit',event=>{
    if (event.target.getAttribute('method')!=='dialog') return;
    event.preventDefault();
    void close();
  });
}

export function jsonRequest(method,data={}) {
  return {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)};
}
// Name suggestions use the bounded live-search mode; exact email/phone
// lookup retains its existing server-side protections.
export function memberLookupAddress(value){
  const query=value.trim();
  return query.includes('@')?{email:query.toLowerCase()}: /^\+?[0-9 ()-]+$/.test(query)?{phone:query}:{name:query};
}
export function memberLookupQuery(value){
  const address=memberLookupAddress(value);
  return address.name!==undefined?{...address,live:true}:address;
}
export function readyForMemberLookup(value){
  const address=memberLookupAddress(value);
  if(address.email!==undefined)return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address.email);
  if(address.phone!==undefined)return address.phone.replace(/\D/g,'').length>=8;
  return address.name.length>=1&&address.name.length<=60;
}

// A single debounced lookup per query. Enter and Find can flush the timer
// without duplicating an in-flight request; late responses cannot change a
// newer query or selection.
export function bindLiveMemberLookup(input,find,{lookup,clear,start,results,error,firstResult,delay=200}){
  input.setAttribute('data-live-member-search','');
  // A response may arrive after the keyboard resize or make a previously
  // short scrollport scrollable. Reveal again only while this field is active.
  const reveal=()=>globalThis.ACSViewport?.revealMemberSearch?.(input);
  let generation=0,timer,pending,completed,controller;
  const visible=()=>input.isConnected&&!input.closest('[hidden],[inert]')&&!input.disabled;
  function reset(){
    generation++;
    clearTimeout(timer);timer=undefined;
    controller?.abort();controller=undefined;
    pending=undefined;completed=undefined;
    clear();
  }
  function run({manual=false}={}){
    clearTimeout(timer);timer=undefined;
    const value=input.value;
    if(!visible()||!value.trim()||(!manual&&!readyForMemberLookup(value)))return;
    if(pending?.value===value)return pending.promise;
    if(completed===value)return;
    reset();
    const version=generation;
    const signal=(controller=new AbortController()).signal;
    const current=()=>version===generation&&input.value===value&&visible();
    start();
    const promise=(async()=>{
      try{
        const data=await Promise.resolve().then(()=>lookup(value,signal));
        if(current()){results(data,value);completed=value;reveal();}
      }catch(e){if(current()&&!signal.aborted){error(e);reveal();}}
      finally{if(version===generation)pending=undefined;}
    })();
    pending={value,promise};
    return promise;
  }
  function schedule(){
    reset();
    if(!visible()||!input.value.trim())return;
    if(readyForMemberLookup(input.value)){
      start();
      timer=setTimeout(()=>run(),delay);
    }else{
      const address=memberLookupAddress(input.value);
      error(new Error(address.name!==undefined?'Enter a display name up to 60 characters.':
        'Enter the complete email address or phone number.'));
    }
    reveal();
  }
  input.addEventListener('input',event=>{if(event.isComposing)reset();else schedule();});
  input.addEventListener('compositionend',schedule);
  input.form?.addEventListener('reset',()=>queueMicrotask(reset));
  find.onclick=()=>run({manual:true});
  bindSearchEnter(input,firstResult,()=>pending?.value===input.value?pending.promise:
    completed===input.value?undefined:run({manual:true}));
  return {reset,schedule};
}

export function keepComposerFocus(form) {
  const input=form.elements.body;
  const send=form.querySelector('[type=submit]');
  const preserve=event=>{
    if(event.button===0&&document.activeElement===input)event.preventDefault();
  };
  send.addEventListener('pointerdown',preserve);
  send.addEventListener('mousedown',preserve);
  input.addEventListener('keydown',event=>{
    if(!keyboardShortcutsEnabled()||event.defaultPrevented||event.isComposing||event.keyCode===229||event.key!=='Enter'||
      !(event.metaKey||event.ctrlKey)||event.altKey||event.shiftKey)return;
    event.preventDefault();
    if(!event.repeat&&!send.disabled)form.requestSubmit(send);
  });
}

export function bindForm(form, handler, {lockFields=false}={}) {
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const button=form.querySelector('[type=submit]');
    const status=form.querySelector('[role=status]');
    if (button.disabled) return;
    const data=new FormData(form);
    const fields=lockFields?[...form.querySelectorAll('input:enabled,select:enabled,textarea:enabled')]:[];
    for (const field of fields) field.disabled=true;
    button.disabled=true;
    status.textContent='';
    form.dispatchEvent(new CustomEvent('acs-form-state',{detail:'saving'}));
    try { await handler(data); form.dispatchEvent(new CustomEvent('acs-form-state',{detail:'saved'})); }
    catch(error) { if (status.isConnected) status.textContent=error.message;form.dispatchEvent(new CustomEvent('acs-form-state',{detail:'error'})); }
    finally {
      for (const field of fields) field.disabled=false;
      button.disabled=false;
    }
  });
}
