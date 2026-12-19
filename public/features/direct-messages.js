import {shareChatAsset} from './asset-library.js';
import {api,requestJSON,canStoreChatAttachment,storedChatAttachment,saveOfflineConversation,readCachedConversation,readNotificationsAt} from '../api.js';
import {showDialog,addFieldClear,clearSentChatDraft,confirmAction,esc,icon,notice,readChatDraft,saveChatDraft,showChatAvatar,iconButton} from '../ui.js';
import {post,errorIn} from './community-common.js';
import {bindForm,bindLiveMemberLookup,jsonRequest,keepComposerFocus,memberLookupAddress,memberLookupQuery,protectInput} from './forms.js';
import {isCustomEmoji,mentionQuery,hashtagRanges} from '../chat-mentions.js';
import {messageChatLinks,namedChatLink,chatLinkPreview} from '../item-links.js';
import {bindChatSearch,chatSearchField,chatSearchResults} from './chat-search.js';
import {bindChatPdfViewer} from './pdf-reader.js';
import {createPhotoViewer,originalProfilePhoto} from './photo-viewer.js';
import {openGroupComposer,pollClosed,pollSelectionAction,previewPollVote,updatePollChoices,openPollEditor,refreshPollDeadlines,prayerActions,openFellowshipHistory} from './fellowship.js';
import {bindGroupMemberTools,openGroupAddMember,openGroupEditor,removeGroupMemberButton} from '../groups.js';

const dates=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const date=value=>esc(dates.format(value));
const dayFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'medium'});
const timeFormat=new Intl.DateTimeFormat(undefined,{timeStyle:'short'});
const micIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg>';
const stopIcon='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
const mentionOptions='<div class="chat-mention-options" role="listbox" aria-label="Mention suggestions" hidden></div>';
const messageComposer=(group=false)=>`<div class="dm-attachment-status"><img data-attachment-preview alt="Photo preview" hidden><span data-attachment-name aria-live="polite"></span>${iconButton('trash','Remove attachment',{attributes:'data-clear-attachment hidden',danger:true})}${iconButton('x','Cancel upload',{attributes:'data-cancel-upload hidden'})}</div><div class="dm-composer"><textarea name="body" aria-label="Message" placeholder="Message" title="Use @ to mention members or # for hashtags. Ctrl or Command+Enter sends." rows="1" enterkeyhint="enter" maxlength="1000"></textarea><button type="button" class="chat-icon" data-insert-link aria-label="Insert link" title="Insert link" aria-haspopup="dialog">${icon('link')}</button><button type="button" class="chat-icon" data-pick ${group?'title="Add to chat" aria-label="Add to chat" aria-haspopup="dialog"':'title="Attach file at original quality (up to 10 MB)" aria-label="Attach file"'}>${icon('plus')}</button><input data-file type="file" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,audio/mp4,audio/webm,audio/ogg,audio/mpeg,audio/wav,application/pdf,text/plain,.pdf,.txt" hidden><button class="chat-icon" type="button" data-record aria-label="Record voice memo" title="Record voice memo">${micIcon}</button><button class="button primary" type="submit" aria-label="Send message">↑</button></div>`;
function bindChatLink(form){
  const input=form.elements.body;
  const button=form.querySelector('[data-insert-link]');
  button.addEventListener('pointerdown',event=>event.preventDefault());
  button.onclick=()=>{
    const start=input.selectionStart,end=input.selectionEnd;
    const dialog=document.createElement('dialog');
    dialog.className='action-dialog';
    dialog.setAttribute('aria-label','Insert link');
    dialog.innerHTML=`<form method="dialog" class="stack">
      <div class="section-head"><h2>Insert link</h2>${iconButton('x','Cancel',{attributes:'data-cancel'})}</div>
      <label class="field">Display text<input name="label" required maxlength="1000"></label>
      <label class="field">Link<input name="url" required inputmode="url" autocapitalize="off" spellcheck="false" placeholder="https://…"></label>
      <p role="status"></p><button type="submit" class="button primary">Insert link</button>
    </form>`;
    const fields=dialog.querySelector('form');
    fields.elements.label.value=input.value.slice(start,end);
    let inserted=false;
    fields.querySelector('[data-cancel]').onclick=()=>dialog.close();
    fields.onsubmit=event=>{
      event.preventDefault();
      const link=namedChatLink(fields.elements.label.value,fields.elements.url.value,location.origin);
      const status=fields.querySelector('[role=status]');
      if(!link){status.textContent='Enter display text and a valid HTTP or HTTPS link.';return;}
      if(input.value.length-end+start+link.length>input.maxLength){status.textContent='This link would make the message too long.';return;}
      input.setRangeText(link,start,end,'end');
      input.dispatchEvent(new Event('input',{bubbles:true}));
      inserted=true;
      dialog.close();
    };
    dialog.addEventListener('close',()=>{
      dialog.remove();
      if(input.isConnected){input.focus({preventScroll:true});if(!inserted)input.setSelectionRange(start,end);}
    },{once:true});
    document.body.append(dialog);
    showDialog(dialog);
    (fields.elements.label.value?fields.elements.url:fields.elements.label).focus({preventScroll:true});
  };
}
function bindAttachment(form){
 let file=null,fileDuration=null,recorder=null,stream=null,recordingTimer=null,finalizing=false,previewUrl=null;
 let upload=null,attempt=null;
 const picker=form.querySelector('[data-file]'),record=form.querySelector('[data-record]'),clear=form.querySelector('[data-clear-attachment]'),label=form.querySelector('[data-attachment-name]');
 const preview=form.querySelector('[data-attachment-preview]'),cancel=form.querySelector('[data-cancel-upload]');
 const pick=form.querySelector('[data-pick]');
 const stopTracks=()=>{stream?.getTracks().forEach(t=>t.stop());stream=null;clearTimeout(recordingTimer);};
 const setFile=(value,duration=null)=>{
  if(previewUrl)URL.revokeObjectURL(previewUrl);
  previewUrl=value?.type.startsWith('image/')?URL.createObjectURL(value):null;
  if(previewUrl)preview.src=previewUrl;else preview.removeAttribute('src');
  preview.hidden=!previewUrl;
  file=value;fileDuration=duration;label.textContent=value?value.name:'';clear.hidden=!value;if(!value)picker.value='';
 };
 pick.onclick=()=>{if(!picker.disabled)picker.click();};
 picker.onchange=()=>{const picked=picker.files[0];if(!picked)return;if(!picked.size||picked.size>10*1024*1024){picker.value='';label.textContent='Choose a nonempty file under 10 MB.'+(file?' Keeping '+file.name+'.':'');return;}setFile(picked);};
 clear.onclick=async()=>{if(fileDuration===null||await confirmAction('Remove this unsent voice memo?',{label:'Remove voice memo',danger:true}))setFile(null);};
 cancel.onclick=()=>upload?.abort();
 record.hidden=!(navigator.mediaDevices?.getUserMedia&&window.MediaRecorder);
 const observer=new MutationObserver(()=>{if(!form.isConnected){if(recorder?.state==='recording')recorder.stop();stopTracks();upload?.abort();setFile(null);observer.disconnect();}});
 observer.observe(document.body,{childList:true,subtree:true});
 record.onclick=async()=>{
  if(recorder?.state==='recording'){finalizing=true;recorder.stop();return;}
  if(finalizing)return;
  record.disabled=true;finalizing=true;
  try{
   stream=await navigator.mediaDevices.getUserMedia({audio:true});if(!form.isConnected){stopTracks();return;}
   const mime=['audio/mp4','audio/webm;codecs=opus','audio/webm','audio/ogg;codecs=opus'].find(type=>MediaRecorder.isTypeSupported(type));
   recorder=new MediaRecorder(stream,mime?{mimeType:mime}:undefined);const chunks=[],started=performance.now();
   recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
   recorder.onstop=()=>{finalizing=false;stopTracks();record.innerHTML=micIcon;record.title='Record voice memo';record.setAttribute('aria-label','Record voice memo');picker.disabled=false;const type=(recorder.mimeType||chunks[0]?.type||'audio/webm').split(';')[0];const blob=new File(chunks,'Voice memo.'+(type==='audio/mp4'?'m4a':type==='audio/ogg'?'ogg':'webm'),{type});if(form.isConnected&&blob.size&&blob.size<=10*1024*1024)setFile(blob,Math.max(1,Math.min(120000,Math.round(performance.now()-started))));else label.textContent='Recording could not be saved or exceeds 10 MB.';};
   recorder.onerror=()=>{finalizing=false;stopTracks();record.innerHTML=micIcon;record.title='Record voice memo';record.setAttribute('aria-label','Record voice memo');picker.disabled=false;label.textContent='Recording failed.';};
   recorder.start();picker.disabled=true;record.innerHTML=stopIcon;record.title='Stop recording';record.setAttribute('aria-label','Stop recording');label.textContent='Recording…';recordingTimer=setTimeout(()=>{if(recorder.state==='recording'){finalizing=true;recorder.stop();}},120000);
  }catch{stopTracks();label.textContent='Microphone access unavailable.';}finally{record.disabled=false;finalizing=false;}
 };
 async function send(path,fields){
  const status=form.querySelector('[role=status]');
  const signature=JSON.stringify(fields);
  if(attempt?.signature!==signature||attempt.file!==file)attempt={signature,file,token:crypto.randomUUID()};
  if(file){
   upload=new AbortController();cancel.hidden=false;status.textContent='Uploading attachment…';
   pick.disabled=record.disabled=clear.disabled=true;
  }
  try {
   const request=messageRequest({...fields,clientToken:attempt.token,attachmentDuration:fileDuration??undefined},file);
   if(upload){request.signal=upload.signal;request.cache='no-store';}
   const result=upload?await requestJSON('/api/'+path,request,90000):await api(path,request);
   attempt=null;
   return result;
  } catch(error){
   if(upload&&!error.status)throw new Error(error.message+' Use Send to retry this attachment.');
   throw error;
  } finally {
   if(upload)pick.disabled=record.disabled=clear.disabled=false;
   upload=null;cancel.hidden=true;status.textContent='';
  }
 }
 return {get file(){return file;},get recording(){return finalizing||recorder?.state==='recording';},clear:()=>setFile(null),send};
}
function messageRequest(fields,attachment){
 if(!attachment)return post(fields);
 const data=new FormData();
 for(const [key,value] of Object.entries(fields))if(value!=null)data.set(key,value);
 // Upload the picked file directly. The preview only displays an object URL.
 data.set('attachment',attachment);
 return {method:'POST',body:data};
}
const chatAttachmentURL=(path,message)=>'/api/'+path+'/attachment?message='+encodeURIComponent(message.id);
export function renderAttachment(path,message,{preview=false,defer=false}={}){
 const mime=message.attachment_mime;if(!mime)return '';
 const url=chatAttachmentURL(path,message);
 const source=defer?'data-cached-src':'src';
 if(mime.startsWith('image/'))return `<button type="button" class="dm-photo-open" data-photo="${url}" aria-label="View photo fullscreen"><img class="dm-image" ${source}="${url}" alt="Photo attachment" loading="lazy"></button><span class="dm-media-error" role="status" hidden>Photo unavailable.</span>`;
 if(mime.startsWith('video/'))return `<video class="dm-video" ${source}="${url}#t=0.001" controls playsinline preload="${preview?'none':'metadata'}" aria-label="Video attachment"></video><span class="dm-media-error" role="status" hidden>Video unavailable.</span>`;
 if(mime.startsWith('audio/'))return `<div class="dm-voice" data-duration="${Number(message.attachment_duration)||0}"><button type="button" data-voice-play aria-label="Play voice memo">▶</button><div class="dm-voice-track"><input type="range" data-voice-seek min="0" max="1" step="0.1" value="0" aria-label="Seek voice memo" disabled><span data-voice-time>Voice memo</span></div><audio ${source}="${url}" preload="${preview||message.attachment_duration?'none':'metadata'}"></audio></div>`;
 if(mime==='application/pdf')return `<a class="button outline chat-document" href="${url}" data-chat-pdf="${url}" target="_blank" rel="noopener">${icon('transcript')}Open PDF</a>`;
 if(mime==='text/plain')return `<a class="button outline chat-document" href="${url}" target="_blank" rel="noopener">${icon('transcript')}Open text file</a>`;
 return '';
}

function bindStoredAttachments(log,signal){
  const urls=new Map();
  const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries)if(isIntersecting)void load(target);
  },{root:log,rootMargin:'120px'}):null;
  async function load(target){
    observer?.unobserve(target);
    const {storageSource,storageMime,storageCreated}=target.dataset;
    const blob=await storedChatAttachment(storageSource,storageMime,storageCreated,{validated:true});
    if(signal.aborted||!target.isConnected||target.dataset.storageSource!==storageSource||
      target.dataset.storageMime!==storageMime)return;
    const media=target.querySelector('img,video,audio');
    if(!blob||!canStoreChatAttachment(storageMime)){
      if(media?.dataset.cachedSrc)media.src=media.dataset.cachedSrc;
      return;
    }
    const src=URL.createObjectURL(blob);
    urls.set(target,src);
    if(media)media.src=src;
    const photo=target.querySelector('[data-photo]');
    if(photo){
      photo.dataset.photo=src;
      photo.hidden=false;
      target.querySelector('.dm-media-error').hidden=true;
    }
    const documentLink=target.querySelector('.chat-document');
    if(documentLink)documentLink.href=src;
  }
  function clear(target){
    observer?.unobserve(target);
    const previous=urls.get(target);
    if(previous)URL.revokeObjectURL(previous);
    urls.delete(target);
    delete target.dataset.storageChecked;
  }
  function reset(){
    observer?.disconnect();
    for(const target of urls.keys())clear(target);
  }
  signal.addEventListener('abort',reset,{once:true});
  return {clear,reset,update(){
    for(const target of log.querySelectorAll('[data-storage-mime]:not([data-storage-checked])')){
      if(!canStoreChatAttachment(target.dataset.storageMime))continue;
      target.dataset.storageChecked='';
      if(observer&&navigator.onLine!==false)observer.observe(target);
      else void load(target);
    }
  }};
}

function bindVideoPreviews(log,signal){
 const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
  for(const {target,isIntersecting} of entries)if(isIntersecting)prepare(target);
 },{root:log,rootMargin:'80px'}):null;

 function prepare(video){
  observer?.unobserve(video);
  if(!video.isConnected)return;
  function capture(){
   if(video.poster||!video.paused||video.currentTime>.05||video.readyState<2||!video.videoWidth||!video.videoHeight)return;
   const canvas=document.createElement('canvas');
   const scale=Math.min(1,480/Math.max(video.videoWidth,video.videoHeight));
   canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
   canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
   try{
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
    video.poster=canvas.toDataURL('image/jpeg',.8);
   }catch{/* The browser can still display the decoded video frame. */}
  }
  for(const event of ['loadeddata','seeked'])video.addEventListener(event,capture,{once:true,signal});
  capture();
  if(!video.poster&&video.paused&&video.readyState<2)video.preload='auto';
 }
 signal.addEventListener('abort',()=>observer?.disconnect(),{once:true});
 return {
  update(){
   for(const video of log.querySelectorAll('.dm-video:not([data-preview-wired])')){
    video.dataset.previewWired='';
    if(observer)observer.observe(video);
    else prepare(video);
   }
  },
  remove(node){
   const video=node.querySelector('.dm-video');
   if(video)observer?.unobserve(video);
  },
  reset(){observer?.disconnect();}
 };
}

export function wireMedia(log){
 const format=seconds=>Number.isFinite(seconds)?Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0'):'0:00';
 log.querySelectorAll('.dm-voice:not([data-wired])').forEach(player=>{
  player.dataset.wired='';const audio=player.querySelector('audio'),play=player.querySelector('button'),seek=player.querySelector('input'),time=player.querySelector('[data-voice-time]');
  const update=()=>{const duration=Number.isFinite(audio.duration)&&audio.duration>0?audio.duration:Number(player.dataset.duration)/1000;seek.disabled=!duration||audio.readyState<1;seek.max=duration||1;seek.value=audio.currentTime||0;time.textContent=format(audio.currentTime)+' / '+(duration?format(duration):'–:––');play.textContent=audio.paused?'▶':'Ⅱ';play.setAttribute('aria-label',audio.paused?'Play voice memo':'Pause voice memo');};
  play.onclick=()=>{if(audio.paused){if(audio.error)audio.load();audio.play().catch(()=>{time.textContent='Audio unavailable. Try again.';});}else audio.pause();};
  seek.oninput=()=>{if(!seek.disabled)audio.currentTime=Number(seek.value);};
  for(const event of ['loadedmetadata','durationchange','timeupdate','play','pause','ended'])audio.addEventListener(event,update);
  audio.addEventListener('error',()=>{time.textContent='Audio unavailable.';});update();
 });
}
export function bindPhotoViewer(log,label='Conversation photos'){
 let photos=[],index=0;
 const viewer=createPhotoViewer(log.parentElement,{label,filename:'chat-photo',move});
 function updatePosition(){viewer.setPosition(index,photos.length);}
 function move(delta){
  const next=index+delta;
  if(next<0||next>=photos.length)return;
  index=next;
  viewer.show(photos[index].dataset.photo,'Shared photo');
  updatePosition();
 }
 log.addEventListener('click',event=>{
  const button=event.target.closest('[data-photo]');
  if(!button)return;
  photos=[...log.querySelectorAll('[data-photo]:not([hidden])')];
  index=photos.indexOf(button);
  viewer.open(button.dataset.photo,button,'Shared photo');
  updatePosition();
 });
 return {
  close:viewer.close,
  remove(button){
   if(!viewer.openState||!photos.includes(button))return;
   const current=photos[index];
   if(current===button){viewer.close();return;}
   photos=photos.filter(photo=>photo!==button);
   index=photos.indexOf(current);
   updatePosition();
  }
 };
}

export function pollMessages(target,refresh,{fast=5000,idle=30000,reads=false}={}) {
  const controller=new AbortController();
  const options={signal:controller.signal};
  let timer=null,pending=false,queued=false,interval=fast;
  const stop=()=>{clearTimeout(timer);controller.abort();};
  function schedule(delay=interval){clearTimeout(timer);timer=setTimeout(()=>void run(),delay);}
  async function run(force=false){
    if(!target.isConnected||target.closest('.chat-inbox-underlay')){stop();return;}
    if(document.hidden||navigator.onLine===false&&!force)return;
    if(target.closest('[hidden]'))return;
    if(pending){queued||=force;return;}
    pending=true;
    clearTimeout(timer);
    try {
      const outcome=await refresh();
      if(outcome==='error')interval=Math.min(120000,interval*2);
      else if(outcome==='changed'||outcome==='backlog')interval=fast;
      else interval=Math.min(idle,interval+fast);
      if(navigator.onLine!==false){
        if(queued||outcome==='backlog')schedule(200);
        else if(!document.hidden)schedule();
      }
    } catch {
      interval=Math.min(120000,interval*2);
      if(!document.hidden&&navigator.onLine!==false)schedule();
    } finally {pending=queued=false;}
  }
  const wake=()=>void run(true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(timer);else wake();},options);
  window.addEventListener('hashchange',()=>queueMicrotask(()=>{if(!target.isConnected||target.closest('.chat-inbox-underlay'))stop();}),options);
  window.addEventListener('online',wake,options);
  if(reads)window.addEventListener('acs-messages-read',wake,options);
  navigator.serviceWorker?.addEventListener('message',event=>{if(event.data?.type==='acs-messages-changed')wake();},options);
  wake();
  return wake;
}

export function renderDirectInbox(target,{composeSlot}={}) {
  target.innerHTML=`<section class="direct-inbox">
    <div data-direct-history>
    <div class="messages-list direct-list" data-conversations></div>
    <button class="button outline direct-more" type="button" data-more hidden>More conversations</button>
    <p role="status" data-inbox-status></p>
    </div>
    ${composeSlot?'':chatSearchResults}
    <form class="panel v2-form" aria-label="New message" hidden>
      <label class="field">Recipient display name, email or phone<input name="recipient" type="text" placeholder="Full or partial name" required maxlength="254" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <p data-recipient-name class="member-lookup-status" aria-live="polite"></p><div data-recipient-matches class="messages-list member-lookup-matches" hidden></div><div class="form-actions"><button type="button" class="button outline" data-find-recipient>Find recipient</button><button type="button" class="button outline" data-contacts hidden>Choose from contacts</button></div>${mentionOptions}${messageComposer()}
      <p role="status"></p>
    </form>
    <div class="dm-inbox-toolbar">
      ${composeSlot?'':chatSearchField}
      <button type="button" class="chat-icon" data-compose aria-label="New message" aria-expanded="false" title="New message">${icon('plus')}</button>
    </div>
  </section>`;
  const form=target.querySelector('form');
  const {body:composer,recipient}=form.elements;
  const draftKey='new-direct-message';
  const previous=readChatDraft(draftKey);
  composer.value=previous.body;
  recipient.value=previous.recipient??'';
  addFieldClear(recipient,{label:'Clear recipient'});
  const currentDraft=()=>({body:composer.value,recipient:recipient.value});
  let savedDraft=JSON.stringify(currentDraft());
  function saveDraft() {
    const draft=currentDraft();
    if (saveChatDraft(draftKey,draft)) savedDraft=JSON.stringify(draft);
  }
  composer.addEventListener('input',saveDraft);
  recipient.addEventListener('input',saveDraft);
  const mentions=bindMentions(composer,form.querySelector('.chat-mention-options'));
  const list=target.querySelector('[data-conversations]');
  const more=target.querySelector('[data-more]');
  const status=target.querySelector('[data-inbox-status]');
  let cursor=null,loading=null,firstPage=[],olderItems=[],groupRows=[],showGroups=false,loaded=false;
  bindChatLink(form);
  const attachments=bindAttachment(form);
  protectInput(form,{changed:()=>Boolean(attachments.file||attachments.recording||JSON.stringify(currentDraft())!==savedDraft)});
  const contacts=form.querySelector('[data-contacts]');
  contacts.hidden=!(navigator.contacts?.select);
  contacts.onclick=async()=>{try{const supported=await navigator.contacts.getProperties?.()??['email','tel'];const fields=['email','tel'].filter(x=>supported.includes(x));if(!fields.length)return;const [contact]=await navigator.contacts.select(fields,{multiple:false});if(!contact)return;const options=[...(contact.email??[]),...(contact.tel??[])];if(options.length===1){form.elements.recipient.value=options[0];form.elements.recipient.dispatchEvent(new Event('input'));}else if(options.length){let select=form.querySelector('[data-contact-options]');if(!select){select=document.createElement('select');select.dataset.contactOptions='';select.setAttribute('aria-label','Contact address');contacts.after(select);select.onchange=()=>{form.elements.recipient.value=select.value;form.elements.recipient.dispatchEvent(new Event('input'));};}select.replaceChildren(...options.map(value=>new Option(value,value)));form.elements.recipient.value=options[0];form.elements.recipient.dispatchEvent(new Event('input'));}}catch(error){if(error.name!=='AbortError')status.textContent='Contact access unavailable. Enter display name, email or phone manually.';}};
  const composeButton=target.querySelector('[data-compose]');
  if(composeSlot){
    const toolbar=composeButton.parentElement;
    composeSlot.append(composeButton);
    toolbar.remove();
  }else{
    const history=target.querySelector('[data-direct-history]');
    bindChatSearch(target.querySelector('[data-chat-query]'),target.querySelector('[data-chat-results]'),active=>{history.hidden=active;});
  }
  form.id='new-direct-message-'+crypto.randomUUID();
  composeButton.setAttribute('aria-controls',form.id);
  if (composeSlot&&(previous.body||previous.recipient)) {
    form.hidden=false;
    composeButton.setAttribute('aria-expanded','true');
  }
  composeButton.onclick=()=>{
    const open=form.hidden;
    form.hidden=!open;
    composeButton.setAttribute('aria-expanded',String(open));
    if(open){form.elements.recipient.focus({preventScroll:true});recipientLookup.schedule();}
    else recipientLookup.reset();
  };
  const result=form.querySelector('[data-recipient-name]'),find=form.querySelector('[data-find-recipient]');
  const matches=form.querySelector('[data-recipient-matches]');
  let selected=null;
  const resetRecipient=()=>{selected=null;result.textContent='';matches.replaceChildren();matches.hidden=true;mentions.setChoices([]);};
  function chooseRecipient(match,value){
    selected={value,memberCode:match.memberCode};
    result.textContent='Recipient: '+match.name+(match.email?' ('+match.email+')':'');
    matches.hidden=true;matches.replaceChildren();mentions.setChoices(match.mentionChoices??[]);
  }
  function showMatches(items,value,more=false){
    result.textContent=!items.length?'No matching members.':more?'Showing the first matches. Type more to narrow the search.':'Choose the intended recipient:';
    matches.hidden=!items.length;
    for(const match of items){
      const button=document.createElement('button');button.type='button';button.className='messages-item recipient-match';
      button.innerHTML='<span class="messages-item-icon direct-avatar" aria-hidden="true"></span><span class="messages-item-label"><strong>'+esc(match.name)+'</strong>'+(match.email?'<span>'+esc(match.email)+'</span>':'')+(match.phone?'<span>'+esc(match.phone)+'</span>':'')+'</span>';
      showChatAvatar(button.firstElementChild,match);button.onclick=()=>chooseRecipient(match,value);matches.append(button);
    }
  }
  const recipientLookup=bindLiveMemberLookup(recipient,find,{
    clear:resetRecipient,
    start:()=>{result.textContent='Finding recipient…';},
    lookup:(value,signal)=>api('direct-messages/lookup',{...post({...memberLookupQuery(value),mentions:true}),signal}),
    firstResult:()=>matches.querySelector('button'),
    error:error=>{result.textContent=error.message;},
    results:(match,value)=>{
      if(match.matches){showMatches(match.matches,value,match.more);return;}
      result.textContent='Recipient: '+match.name;
      mentions.setChoices(match.mentionChoices??[]);
    }
  });
  if(!form.hidden)recipientLookup.schedule();
  keepComposerFocus(form);
  bindForm(form,async data=>{
    const value=data.get('recipient');
    let address=memberLookupAddress(value);
    if(address.name!==undefined){
      if(!selected||selected.value!==value){if(matches.hidden)find.click();throw new Error('Find and select a recipient before sending.');}
      address={memberCode:selected.memberCode};
    }
    if(attachments.recording)throw new Error('Stop recording before sending.');
    const submitted=currentDraft();
    if(!submitted.body.trim()&&!attachments.file)throw new Error('Enter a message or attach media.');
    const {id}=await attachments.send('direct-messages',{...address,body:submitted.body});
    clearSentChatDraft(draftKey,submitted);
    if (form.isConnected) {
      if (JSON.stringify(currentDraft())===JSON.stringify(submitted)) {
        form.reset();
        savedDraft=JSON.stringify(currentDraft());
      }
      attachments.clear();
      location.hash='direct-message/'+id;
    }
  });
  function renderRows(){
    const directs=[...new Map([...olderItems,...firstPage].map(item=>[item.id,item])).values()].sort((a,b)=>b.latest-a.latest);
    const rows=directs.map(item=>({item,activity:item.created}));
    if(showGroups){rows.push(...groupRows);rows.sort((a,b)=>b.activity-a.activity);}
    const markup=rows.map(({item,markup})=>markup??`<a class="messages-item direct-item" href="#direct-message/${encodeURIComponent(item.id)}">
        <span class="messages-item-icon direct-avatar" aria-hidden="true"></span>
        <span class="messages-item-label"><strong>${esc(item.name)}</strong><span class="message-preview">${item.mine?'You: ':''}${esc(chatLinkPreview(item.preview||'Direct message',location.origin))}</span></span>
        ${item.notificationsMuted?'<span class="messages-next" role="img" aria-label="Notifications muted" title="Notifications muted">'+icon('bellOff')+'</span>':''}
        <span class="message-meta"><time datetime="${new Date(item.created).toISOString()}">${date(item.created)}</time>${item.unread?`<span class="messages-unread" aria-label="${esc(item.unread)} unread">${esc(item.unread)}</span>`:''}</span></a>`).join('')||(loaded?'<p class="chat-empty muted">'+(showGroups?'No conversations yet. Start a new message or create a group.':'No direct messages yet. Select New message to start a conversation.')+'</p>':'');
    let changed=list.dataset.markup!==markup;
    if(changed){
      const focused=list.contains(document.activeElement)?document.activeElement.getAttribute('href'):null;
      list.innerHTML=markup;list.dataset.markup=markup;
      if(focused)[...list.querySelectorAll('.messages-item')].find(item=>item.getAttribute('href')===focused)?.focus({preventScroll:true});
    }
    [...list.querySelectorAll('.messages-item')].forEach((row,index)=>{
      const entry=rows[index];
      if(entry.hydrate)entry.hydrate(row);
      else if(showChatAvatar(row.querySelector('.direct-avatar'),entry.item))changed=true;
    });
    return changed;
  }
  function load(before=null) {
    loading??=loadPage(before).finally(()=>{loading=null;});
    return loading;
  }
  async function loadPage(before) {
    more.disabled=true;
    if(!list.childElementCount)status.textContent='Loading conversations…';
    try {
      const live=api('direct-messages'+(before===null?'':'?before='+before)).then(value=>({value}),error=>({error}));
      if(before===null&&!loaded){
        const cached=await readCachedConversation('direct-messages');
        if(cached&&list.isConnected&&!list.closest('.chat-inbox-underlay')){
          firstPage=cached.conversations;loaded=true;renderRows();status.textContent='';
        }
      }
      const result=await live;
      if(result.error)throw result.error;
      const {conversations,nextBefore}=result.value;
      if (!list.isConnected||list.closest('.chat-inbox-underlay')) return;
      if(before===null){ firstPage=conversations;if(!olderItems.length)cursor=nextBefore; }
      else {olderItems.push(...conversations);cursor=nextBefore;}
      loaded=true;
      const changed=renderRows();
      more.hidden=cursor===null;
      status.textContent='';
      return changed?'changed':'idle';
    } catch(error) {
      if([401,403].includes(error.status)){list.replaceChildren();delete list.dataset.markup;firstPage=[];olderItems=[];cursor=null;more.hidden=true;loaded=false;}
      errorIn(status,error);
      return 'error';
    }
    finally {more.disabled=false;}
  }
  more.onclick=()=>load(cursor);
  const wake=pollMessages(target,()=>load(),{fast:10000,idle:45000,reads:true});
  wake.setGroups=(rows,visible)=>{groupRows=rows;showGroups=visible;return renderRows();};
  return wake;
}

const reactions={
  heart:['❤️','Heart'],up:['👍','Thumbs up'],down:['👎','Thumbs down'],
  laugh:['😂','Laugh'],emphasis:['‼️','Emphasis'],question:['❓','Question']
};
const customEmoji=['😀','😊','🥰','😍','😎','🤔','😮','😢','😭','😅','🤣','🙌','👏','🙏','🤝','👀','💯','🔥','🎉','✨','✅','💪','💛','💙','💜','🫶','🕊️','🌟','💡','🎵'];
const reactionInfo=key=>Object.hasOwn(reactions,key)?reactions[key]:[key,'Reaction '+key];

function bindMentions(input,list){
  let choices=[],matches=[],active=0,query;
  list.id='chat-mention-options-'+crypto.randomUUID();
  input.setAttribute('aria-autocomplete','list');
  input.setAttribute('aria-controls',list.id);
  function hide(){
    list.hidden=true;
    query=null;
    input.removeAttribute('aria-activedescendant');
  }
  function highlight(){
    [...list.children].forEach((option,i)=>option.setAttribute('aria-selected',String(i===active)));
    input.setAttribute('aria-activedescendant',list.children[active].id);
    const option=list.children[active];
    const top=option.getBoundingClientRect().top-list.getBoundingClientRect().top+list.scrollTop;
    if(top<list.scrollTop)list.scrollTop=top;
    else if(top+option.offsetHeight>list.scrollTop+list.clientHeight)list.scrollTop=top+option.offsetHeight-list.clientHeight;
  }
  function suggest(){
    if(document.activeElement!==input||input.selectionStart!==input.selectionEnd){hide();return;}
    query=mentionQuery(input.value,input.selectionStart);
    if(!query){hide();return;}
    matches=choices.filter(choice=>choice.token.slice(1).toLowerCase().startsWith(query.query)||choice.label.toLowerCase().startsWith(query.query));
    if(!matches.length){hide();return;}
    active=0;
    list.innerHTML=matches.map(({token,label},i)=>`<button type="button" tabindex="-1" role="option" id="${list.id}-${i}" data-mention-option="${i}">${esc(token)}${token==='@all'?'<small>'+esc(label)+'</small>':''}</button>`).join('');
    list.hidden=false;
    highlight();
  }
  function select(index){
    if(!query||!matches[index])return;
    const {start,end}=query;
    const token=matches[index].token+' ';
    if(input.value.length-end+start+token.length>input.maxLength){hide();return;}
    input.setRangeText(token,start,end,'end');
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.focus({preventScroll:true});
    hide();
  }
  list.addEventListener('mousedown',event=>event.preventDefault());
  list.onclick=event=>{
    const option=event.target.closest('[data-mention-option]');
    if(option)select(Number(option.dataset.mentionOption));
  };
  input.addEventListener('input',event=>{if(!event.isComposing)suggest();});
  input.addEventListener('compositionend',suggest);
  input.addEventListener('click',suggest);
  input.addEventListener('keyup',event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key))suggest();});
  input.addEventListener('blur',hide);
  input.addEventListener('keydown',event=>{
    if(list.hidden||event.isComposing)return;
    if(event.key==='Escape'){event.preventDefault();hide();}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();
      active=(active+(event.key==='ArrowDown'?1:-1)+matches.length)%matches.length;
      highlight();
    }
    if(event.key==='Enter'&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey){event.preventDefault();select(active);}
  });
  return {hide,setChoices(next){
    if(JSON.stringify(next)===JSON.stringify(choices))return;
    choices=next;
    if(!list.hidden)suggest();
  }};
}

function renderedQuote(reply) {
  if(!reply)return '';
  return `<button type="button" class="chat-quote" data-dm-original="${reply.id}"><strong>${reply.mine?'You':'Original message'}</strong><span>${esc(chatLinkPreview(reply.body,location.origin))}</span></button>`;
}

function reactionChips(message) {
  if(!message.reactions.length)return '';
  const counts={};
  for(const item of message.reactions)counts[item.reaction]=(counts[item.reaction]??0)+1;
  return Object.entries(counts).map(([key,count])=>{
    const [glyph,label]=reactionInfo(key);
    const mine=message.reactions.some(item=>item.reaction===key&&item.mine);
    return `<button type="button" class="dm-reaction${mine?' is-mine':''}" data-dm-options aria-label="${esc(label)}, ${count}"><span aria-hidden="true">${esc(glyph)} ${count}</span></button>`;
  }).join('');
}

function renderMessage(message,group) {
  const node=document.createElement('article');
  const timestamp=new Date(message.created);
  node.className='chat-message'+(group?' group-chat-message':'')+(message.mine?' own':'')+(message.readingCelebration?' chat-reading-celebration':'');
  node.dataset.dmId=message.id;
  node.tabIndex=-1;
  node.innerHTML=`<div class="chat-meta">
      ${group?'<strong class="group-chat-sender"></strong>':message.name?`<strong>${message.mine?'You':esc(message.name)}</strong>`:''}
      <time datetime="${timestamp.toISOString()}">${esc(timeFormat.format(timestamp))}</time><span data-edited hidden>Edited</span>
      <button type="button" class="chat-action dm-options" data-dm-options aria-label="Message actions" aria-haspopup="dialog">${icon('ellipsis')}</button>
    </div>
    ${group&&!message.mine&&!message.readingCelebration?'<span class="group-chat-sender-avatar direct-avatar" aria-hidden="true"></span>':''}
    <div class="chat-bubble"><div data-dm-quote></div><div data-dm-attachment></div><p data-dm-body></p></div>
    <div class="dm-reactions"></div>`;
  return node;
}

export function visibleMessageBody(message) {
  const mime=message.attachment_mime||'';
  if(message.poll)return message.poll.question??message.body.replace(/^Poll\n/,'');
  if(message.fellowship==='prayer')return message.prayer?message.body:message.body.replace(/^Prayer request\n/,'');
  return (mime.startsWith('image/')&&message.body==='Photo'||mime.startsWith('video/')&&message.body==='Video'||
    mime==='application/pdf'&&message.body==='PDF'||mime==='text/plain'&&message.body==='Text file')?'':message.body;
}
export function highlightedBody(message,origin=globalThis.location?.origin){
  const text=visibleMessageBody(message);
  const mentions=(message.mentions??[]).map(({start,end})=>({start,end}));
  const segments=[...messageChatLinks(text,origin),...mentions,...hashtagRanges(text)].sort((a,b)=>a.start-b.start);
  let start=0,markup='';
  for(const segment of segments){
    if(segment.start<start||segment.end>text.length||segment.end<=segment.start)continue;
    const content=esc(segment.label??text.slice(segment.start,segment.end));
    markup+=esc(text.slice(start,segment.start))+(segment.href?
      '<a class="chat-item-link" href="'+esc(segment.href)+'"'+(segment.href.startsWith('#')?'':' target="_blank" rel="noopener noreferrer"')+(segment.label!==undefined?' title="'+esc(segment.href)+'"':'')+'>'+content+'</a>':'<span class="'+(segment.hashtag?'chat-hashtag':'chat-mention')+'">'+content+'</span>');
    start=segment.end;
  }
  return markup+esc(text.slice(start));
}
function updateMessage(node,path,message,previous,{vote,refreshPoll}={}) {
  const sender=node.querySelector('.group-chat-sender');
  if(sender&&(!previous||message.name!==previous.name))sender.textContent=sender.title=message.name;
  const avatar=node.querySelector('.group-chat-sender-avatar');
  if(avatar)showChatAvatar(avatar,{name:message.name,...message.senderAvatar});
  if(!previous||message.attachment_mime!==previous.attachment_mime){
    const attachment=node.querySelector('[data-dm-attachment]');
    attachment.innerHTML=renderAttachment(path,message,{defer:canStoreChatAttachment(message.attachment_mime||'')});
    if(message.attachment_mime){
      attachment.dataset.storageSource=chatAttachmentURL(path,message);
      attachment.dataset.storageCreated=message.created;
      attachment.dataset.storageMime=message.attachment_mime;
    }else{
      delete attachment.dataset.storageSource;
      delete attachment.dataset.storageMime;
    }
  }
  if(!previous||message.body!==previous.body||message.fellowship!==previous.fellowship||message.attachment_mime!==previous.attachment_mime||JSON.stringify(message.mentions)!==JSON.stringify(previous.mentions)){
    const body=node.querySelector('[data-dm-body]');
    body.innerHTML=highlightedBody(message);
    body.hidden=!body.textContent;
    body.toggleAttribute('data-trailing-newline',body.textContent.endsWith('\n'));
    if(message.poll)body.classList.add('poll-question');else body.classList.remove('poll-question');
  }
  if(refreshPoll||JSON.stringify(message.poll)!==JSON.stringify(previous?.poll)){
    let choices=node.querySelector('[data-chat-poll]');
    if(message.poll){
      if(!choices){
        choices=document.createElement('div');
        choices.className='poll-choices';
        choices.dataset.chatPoll='';
        node.querySelector('.chat-bubble').append(choices);
      }
      const ballot=vote&&acceptsPollVote(message.poll,vote)?vote.choices:undefined;
      updatePollChoices(choices,message.poll,previous?.poll,ballot);
    }else choices?.remove();
  }
  if(JSON.stringify(message.prayer)!==JSON.stringify(previous?.prayer)){
    let response=node.querySelector('[data-chat-prayer]');
    if(message.prayer){
      if(!response){
        response=document.createElement('div');
        response.className='prayer-card-actions';
        response.dataset.chatPrayer='';
        node.querySelector('.chat-bubble').append(response);
      }
      response.innerHTML=prayerActions(message.prayer);
    }else response?.remove();
  }
  if(!previous||JSON.stringify(message.reply)!==JSON.stringify(previous.reply))node.querySelector('[data-dm-quote]').innerHTML=renderedQuote(message.reply);
  if(!previous||JSON.stringify(message.reactions)!==JSON.stringify(previous.reactions))node.querySelector('.dm-reactions').innerHTML=reactionChips(message);
  node.classList.toggle('dm-deleted',message.deleted_at!==null);
  node.querySelector('[data-edited]').hidden=message.edited_at===null;
  node.querySelector('.dm-options').hidden=message.deleted_at!==null||Boolean(message.readingCelebration);
}

function acceptsPollVote(poll,vote){
  return poll?.id===vote.id&&(poll.revision??1)===vote.revision&&!pollClosed(poll);
}

function actionDialog(thread,{onReply,onEdit,onAction,onPin,onShareAsset,canReact,canPin}) {
  const dialog=document.createElement('dialog');
  dialog.className='dm-action-dialog';
  dialog.setAttribute('aria-label','Message actions');
  thread.append(dialog);
  let current=null,opener=null,busy=false;
  function close(restore=true){if(!restore)opener=null;dialog.close();}
  dialog.addEventListener('close',()=>{
    if(opener?.isConnected&&!opener.hidden)opener.focus({preventScroll:true});
    else if(opener&&current)thread.querySelector(`[data-dm-id="${current.id}"]`)?.focus({preventScroll:true});
    current=null;opener=null;
  });
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  const action=(key,label,glyph,danger=false)=>iconButton(glyph,label,{danger,attributes:'data-dm-'+key});
  function layout(message){
    const mine=message.reactions.find(item=>item.mine)?.reaction;
    const names=message.reactions.length?`<ul class="dm-reaction-names">${message.reactions.map(item=>{
      const [glyph,label]=reactionInfo(item.reaction);
      return `<li><span aria-hidden="true">${esc(glyph)}</span> ${item.mine?'You':esc(item.name)}<span class="sr-only">, ${esc(label)}</span></li>`;
    }).join('')}</ul>`:'';
    dialog.innerHTML=`<div class="dm-action-header"><strong>Message actions</strong><button type="button" class="chat-icon" data-dm-close aria-label="Close message actions">${icon('x')}</button></div>
      ${canReact()?'<div class="dm-reaction-picker" role="group" aria-label="Reactions">'+Object.entries(reactions).map(([key,[glyph,label]])=>`<button type="button" data-reaction="${key}" aria-label="${label}" title="${label}" aria-pressed="${key===mine}">${glyph}</button>`).join('')+
        `<button type="button" data-custom-emoji aria-label="Choose another emoji" title="Choose another emoji" aria-pressed="${isCustomEmoji(mine)}">${icon('plus')}</button></div>`:''}
      ${names}<div class="dm-action-list">
        ${canReact()?action('reply','Reply','reply'):''}
        ${canPin()?action('pin','Pin message','pin'):''}
        ${message.mine&&!message.attachment_mime&&!message.fellowship&&canReact()?action('edit','Edit','edit'):''}
        ${message.mine&&/^(image|video)\//.test(message.attachment_mime||'')?action('share-asset','Add to Asset library','folder'):''}
        ${message.mine?action('delete','Delete for everyone','trash',true):''}
      </div><p role="status"></p>`;
  }
  function layoutEmoji(){
    const mine=current.reactions.find(item=>item.mine)?.reaction;
    const choices=[...new Set([...(isCustomEmoji(mine)?[mine]:[]),...customEmoji])];
    dialog.innerHTML=`<div class="dm-action-header"><strong>Choose an emoji</strong><button type="button" class="chat-icon" data-emoji-back aria-label="Back to message actions" title="Back to message actions">${icon('back')}</button></div>
      <div class="dm-reaction-picker" role="group" aria-label="More reactions">${choices.map(emoji=>`<button type="button" data-reaction="${esc(emoji)}" aria-label="React with ${esc(emoji)}" aria-pressed="${emoji===mine}">${esc(emoji)}</button>`).join('')}</div>
      <form class="dm-custom-emoji-form">
        <label class="field"><span>Or enter one emoji</span><input name="emoji" maxlength="40" autocomplete="off" required></label>
        <button type="submit" class="chat-action">React</button>
      </form><p role="status"></p>`;
    dialog.querySelector('[data-reaction]').focus();
  }
  async function commit(button,reaction,pin=false){
    if(busy||!current)return;
    busy=true;button.disabled=true;
    try{
      if(pin){await onPin(current.id);close();return;}
      const existing=current.reactions.find(item=>item.mine)?.reaction;
      const request=reaction?jsonRequest('PUT',{reaction:reaction===existing?null:reaction}):{method:'DELETE'};
      const message=await onAction(current.id,request);
      if(reaction&&message.deleted_at===null){
        current=message;
        layout(message);
        (isCustomEmoji(reaction)?dialog.querySelector('[data-custom-emoji]'):dialog.querySelector(`[data-reaction="${reaction}"]`))?.focus();
      }else close();
    }catch(error){errorIn(dialog.querySelector('[role=status]'),error);}
    finally{busy=false;button.disabled=false;}
  }
  dialog.addEventListener('submit',event=>{
    event.preventDefault();
    if(!event.target.matches('.dm-custom-emoji-form')||busy)return;
    const value=event.target.elements.emoji.value.trim();
    if(!isCustomEmoji(value)){
      errorIn(dialog.querySelector('[role=status]'),new Error('Enter a single emoji.'));
      return;
    }
    void commit(event.submitter??event.target.querySelector('button'),value);
  });
  dialog.addEventListener('click',async event=>{
    const button=event.target.closest('button');
    if(!button||busy||!current)return;
    if(button.hasAttribute('data-dm-close')){close();return;}
    if(button.hasAttribute('data-dm-back')){layout(current);dialog.querySelector('[data-dm-delete]').focus();return;}
    if(button.hasAttribute('data-custom-emoji')){layoutEmoji();return;}
    if(button.hasAttribute('data-emoji-back')){layout(current);dialog.querySelector('[data-custom-emoji]').focus();return;}
    if(button.hasAttribute('data-dm-reply')){const message=current;close(false);onReply(message);return;}
    if(button.hasAttribute('data-dm-edit')){const message=current;close(false);onEdit(message);return;}
    if(button.hasAttribute('data-dm-share-asset')){
      const message=current;close();try{await onShareAsset(message.id);}catch(error){notice(error.message);}return;
    }
    if(button.hasAttribute('data-dm-delete')){
      dialog.innerHTML='<strong>Delete this message?</strong><p>Everyone in this conversation will see a deleted message placeholder.</p><div class="form-actions">'+
        iconButton('x','Cancel',{attributes:'data-dm-back autofocus'})+
        '<button type="button" class="button primary danger" data-dm-confirm>'+icon('trash')+'Delete for everyone</button></div><p role="status"></p>';
      dialog.querySelector('[data-dm-back]').focus();return;
    }
    const reaction=button.dataset.reaction;
    const pin=button.hasAttribute('data-dm-pin');
    if(!pin&&!reaction&&!button.hasAttribute('data-dm-confirm'))return;
    await commit(button,reaction,pin);
  });
  return {
    open(message,trigger) {
      if(message.deleted_at!==null)return;
      current=message;opener=trigger;layout(message);showDialog(dialog);
    },
    discard(id){if(current?.id===id&&dialog.open&&!busy)close();}
  };
}

function bindPins(thread,path,reveal) {
  const panel=thread.querySelector('.chat-pinned');
  const details=panel.querySelector('details');
  const summary=details.querySelector('summary');
  const list=panel.querySelector('[data-pins]');
  const preview=panel.querySelector('[data-pin-preview]');
  const more=panel.querySelector('[data-more-pins]');
  const status=panel.querySelector('[data-pin-status]');
  let canPin=false,nextBefore=null,pages=1,pending=null;
  let generation=0;

  function showPreview(pin){
    if(!pin&&panel.contains(document.activeElement))thread.querySelector('.chat-log').focus({preventScroll:true});
    panel.hidden=!pin;
    if(!pin)details.open=false;
    preview.textContent=chatLinkPreview(pin?.body??'',location.origin);
  }

  function refresh(){
    pending??=(async()=>{
      const requestGeneration=generation;
      let cursor=null;
      const entries=[];
      more.disabled=true;
      try {
        for(let page=0;page<pages;page++){
          const {pins,nextBefore}=await api(path+'/pins'+(cursor?'?before='+encodeURIComponent(cursor):''));
          if(!thread.isConnected||requestGeneration!==generation)return;
          entries.push(...pins);
          cursor=nextBefore;
          if(!cursor)break;
        }
        showPreview(entries[0]);
        const markup=entries.map(pin=>`<li><button type="button" class="chat-action chat-pin-message" data-jump-pin="${pin.id}">${esc(chatLinkPreview(pin.body,location.origin))}</button>
          ${canPin?`<button type="button" class="chat-icon" data-unpin="${pin.id}" aria-label="Unpin message: ${esc(chatLinkPreview(pin.body,location.origin))}" title="Unpin message">${icon('unpin')}</button>`:''}</li>`).join('');
        if(list.dataset.markup!==markup){
          const focused=list.contains(document.activeElement)?document.activeElement.dataset:null;
          list.innerHTML=markup;
          list.dataset.markup=markup;
          if(focused){
            const selector=focused.unpin?`[data-unpin="${focused.unpin}"]`:`[data-jump-pin="${focused.jumpPin}"]`;
            (list.querySelector(selector)??summary).focus({preventScroll:true});
          }
        }
        nextBefore=cursor;
        more.hidden=!nextBefore;
        status.textContent='';
      }catch(error){if(requestGeneration===generation)errorIn(status,error);}
      finally{more.disabled=false;}
    })().finally(()=>{pending=null;});
    return pending;
  }

  async function change(id,pinned){
    await api(path+'/pins',jsonRequest('PUT',{id,pinned}));
    await pending;
    if(thread.isConnected)await refresh();
  }

  details.addEventListener('toggle',()=>{if(details.open)void refresh();});
  more.onclick=()=>{if(nextBefore){pages++;void refresh();}};
  list.onclick=async event=>{
    const jump=event.target.closest('[data-jump-pin]');
    if(jump){
      details.open=false;
      if(!await reveal(Number(jump.dataset.jumpPin))&&thread.isConnected){summary.focus();notice('This pinned message is unavailable.');}
      return;
    }
    const unpin=event.target.closest('[data-unpin]');
    if(!unpin||unpin.disabled||!canPin)return;
    unpin.disabled=true;
    try{await change(Number(unpin.dataset.unpin),false);}
    catch(error){errorIn(status,error);}
    finally{unpin.disabled=false;}
  };
  return {
    get canPin(){return canPin;},change,
    clear(){
      generation++;
      canPin=false;nextBefore=null;pages=1;
      showPreview(null);
      list.replaceChildren();
      delete list.dataset.markup;
    },
    update(pin,allowed){
      canPin=Boolean(allowed);
      showPreview(pin);
      if(details.open)void refresh();
    }
  };
}

// Scroll only the chat log; never call scrollIntoView on a chat message.
export function centerChatMessage(log,node,visibleArea=log){
  const inset=Math.max(4,(visibleArea.clientHeight-node.offsetHeight)/2);
  log.scrollTop+=node.getBoundingClientRect().top-visibleArea.getBoundingClientRect().top-inset;
}

export function renderConversation(view,id,{groupTitle,groupPicture,notificationsMuted=false,canAddMembers=false,canEditSettings=false,readingPlanId=null,anchorMessage,openChatDraft=false,initialReply=null}={}) {
  const group=groupTitle!==undefined;
  const path=(group?'groups/':'direct-messages/')+encodeURIComponent(id);
  const threadRoute=(group?'#messages/':'#direct-message/')+id;
  const messagePath=path+(group?'/messages':'');
  const kind=group?'Group':'Direct';
  const subject=group?'group':'conversation';
  view.innerHTML=`<div class="messages-page direct-thread${group?' group-chat-thread':''}">
    <section class="conversation" aria-label="${kind} conversation">
      <header class="messages-header chat-header${group?' group-chat-header':''}">
        <a class="chat-icon" href="#messages" aria-label="${group?'All messages':'Back to messages'}">${icon('back')}</a>
        <div class="dm-peer"><button type="button" class="messages-item-icon direct-avatar" data-peer-avatar aria-label="${group?'View group picture':'View profile picture'}" aria-haspopup="dialog"${group&&!groupPicture?' hidden':''}${!group?' disabled':''}></button><h1>${group?'<button type="button" class="chat-peer-name" aria-haspopup="dialog">'+esc(groupTitle??'Group chat')+'</button>':'Direct message'}</h1></div>
        <div class="chat-header-actions">
          <a class="chat-icon" href="#chat-attachments/${group?'group':'direct'}/${encodeURIComponent(id)}" aria-label="Chat attachments" title="Chat attachments">${icon('folder')}</a>
          ${group?`<button class="chat-icon" type="button" data-group-add aria-label="Add a group member" title="Add a group member" aria-haspopup="dialog"${canAddMembers?'':' hidden'}>${icon('personPlus')}</button>
          <button class="chat-icon" type="button" data-group-edit aria-label="Edit group settings" title="Edit group settings" aria-haspopup="dialog"${canEditSettings?'':' hidden'}>${icon('edit')}</button>`:
          `<button class="chat-icon" type="button" data-block aria-label="Block contact" title="Block contact" hidden>${icon('block')}</button>`}
          <button class="chat-icon" type="button" data-thread-mute aria-label="Mute ${subject} notifications"${group?'':' hidden'}></button>
        </div>
      </header>
      <div class="chat-tools">
        ${group?`<div class="chat-fellowship-shortcuts" role="group" aria-label="Group history">
          <button type="button" data-fellowship-history="prayer" aria-haspopup="dialog">${icon('heart')}<span>Prayer requests</span></button>
          <button type="button" data-fellowship-history="poll" aria-haspopup="dialog">${icon('transcript')}<span>Polls</span></button></div>`:''}
        <div class="chat-pinned" hidden><details><summary><strong>Pinned messages</strong><span data-pin-preview></span></summary>
          <div class="chat-pin-list"><ul data-pins></ul><button type="button" class="chat-action" data-more-pins hidden>More pins</button>
          <div role="status" data-pin-status></div></div>
        </details></div>
        ${group&&readingPlanId?`<div class="chat-pinned chat-reading-stats" data-reading-stats><details>
          <summary><strong>Reading plan</strong><span data-reading-preview></span></summary>
          <div class="chat-reading-details" data-reading-details><p class="muted">Loading progress…</p></div>
        </details></div>`:''}
        <div class="chat-history" hidden>
          <button type="button" class="chat-action" data-older>Older messages</button>
        </div>
        <p role="status" data-thread-status></p>
      </div>
      <div class="dm-log-wrap"><div class="chat-log" role="log" aria-label="${kind} messages" tabindex="0"></div><button type="button" class="chat-bottom-arrow" data-bottom hidden aria-label="Go to bottom" title="Go to bottom">↓</button></div>
      <form class="chat-form" hidden>
        <div class="chat-reply-preview" data-dm-draft hidden><div><strong></strong><p></p></div><button type="button" class="chat-icon danger" aria-label="Cancel reply or edit">${icon('x')}</button></div>
        ${mentionOptions}
        ${messageComposer(group)}
        <p class="chat-status" role="status"></p>
      </form>
    </section></div>`;
  const shell=view.querySelector('.direct-thread');
  const avatarBox=view.querySelector('[data-peer-avatar]');
  if(groupPicture)showChatAvatar(avatarBox,{photo:groupPicture});
  const thread=view.querySelector('.conversation');
  const header=shell.querySelector('.chat-header');
  const tools=thread.querySelector('.chat-tools');
  const log=view.querySelector('.chat-log');
  const visibleLog=log.parentElement;
  const older=view.querySelector('[data-older]');
  const history=older.parentElement;
  const block=view.querySelector('[data-block]');
  const mute=view.querySelector('[data-thread-mute]');
  const addGroupMember=view.querySelector('[data-group-add]');
  const editGroup=view.querySelector('[data-group-edit]');
  const status=view.querySelector('[data-thread-status]');
  const form=view.querySelector('form');
  const input=form.elements.body;
  const mentions=bindMentions(input,form.querySelector('.chat-mention-options'));
  const send=form.querySelector('[type=submit]');
  const draft=form.querySelector('[data-dm-draft]');
  // Enter keeps adding new lines; Ctrl/Command+Enter sends from a keyboard.
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)&&!event.isComposing&&!send.disabled){event.preventDefault();form.requestSubmit(send);}
  });
  bindChatLink(form);
  const attachments=bindAttachment(form);
  const photoViewer=bindPhotoViewer(log);
  const pdfViewer=bindChatPdfViewer(log,view);
  const profileViewer=createPhotoViewer(shell,{label:'Profile picture',filename:'profile-photo'});
  const groupViewer=group?createPhotoViewer(shell,{label:'Group picture',filename:'group-photo'}):null;
  view.addEventListener('panelhide',()=>{
    profileViewer.close();
    groupViewer?.close();
    photoViewer.close();
  },{once:true});
  const nameButton=view.querySelector('.chat-peer-name');
  let peerPhoto;
  async function openMembers(){
    const dialog=document.createElement('dialog');
    dialog.className='verse-dialog group-members-dialog';
    dialog.setAttribute('aria-label','Group members');
    dialog.innerHTML='<div class="section-head"><h2>Group members</h2><form method="dialog">'+iconButton('x','Close',{type:'submit'})+'</form></div><div data-members role="status">Loading members…</div>';
    shell.append(dialog);
    dialog.addEventListener('close',()=>{profileViewer.close();dialog.remove();},{once:true});
    showDialog(dialog);
    const roster=dialog.querySelector('[data-members]');
    try{
      const details=await api(path);
      const {members=[]}=details;
      if(!dialog.open)return;
      roster.replaceChildren(...members.map(member=>{
        const row=document.createElement('div');
        row.className='messages-item';
        const avatar=document.createElement(member.photo?'button':'span');
        avatar.className='messages-item-icon direct-avatar';
        if(member.photo){
          avatar.type='button';
          avatar.setAttribute('aria-label','View profile picture of '+member.name);
          avatar.onclick=()=>profileViewer.open(originalProfilePhoto(member.photo),avatar);
        }
        showChatAvatar(avatar,member);
        const name=document.createElement('strong');
        name.textContent=member.name+(member.mine?' (you)':'')+(member.leader?' · Leader':'');
        row.append(avatar,name);
        if(details.leader&&!member.mine)row.insertAdjacentHTML('beforeend',removeGroupMemberButton(member));
        return row;
      }));
      bindGroupMemberTools(dialog,details,openMembers);
    }catch(error){errorIn(roster,error);}
  }
  avatarBox.onclick=()=>{
    const src=avatarBox.querySelector('img')?.src;
    if(src&&groupViewer)groupViewer.open(src,avatarBox);
    else if(src)profileViewer.open(originalProfilePhoto(src),avatarBox);
  };
  if(nameButton)nameButton.onclick=()=>void openMembers();
  const bottom=view.querySelector('[data-bottom]');
  const items=new Map();
  const pollVotes=new Map();
  const previousDraft=readChatDraft(path);
  const editKey=path+'/edit';
  const previousEdit=openChatDraft?{body:''}:readChatDraft(editKey);
  let ref=previousEdit.edit?{type:'edit',...previousEdit.edit}:previousDraft.reply?{type:'reply',...previousDraft.reply}:null;
  let editDraft=previousEdit.edit?previousDraft:null;
  let historyMode=false,blocked=false,loaded=false,backlog=false;
  input.value=previousEdit.edit?previousEdit.body:previousDraft.body;
  function currentDraft() {
    return ref?.type==='reply'?{body:input.value,reply:{id:ref.id,label:ref.label,preview:ref.preview}}:{body:input.value};
  }
  const currentEdit=()=>({body:input.value,edit:{id:ref.id,originalBody:ref.originalBody}});
  let savedText=JSON.stringify(previousDraft),savedEdit=JSON.stringify(previousEdit);
  function saveDraftText(){
    if (ref?.type==='edit') {
      const value=currentEdit();
      if (saveChatDraft(editKey,value)) savedEdit=JSON.stringify(value);
      return;
    }
    const value=currentDraft();
    if (saveChatDraft(path,value)) savedText=JSON.stringify(value);
  }
  function showDraftReference() {
    draft.hidden=!ref;
    if (!ref) return;
    draft.querySelector('strong').textContent=ref.type==='edit'?'Editing message':ref.label;
    draft.querySelector('p').textContent=chatLinkPreview((ref.type==='edit'?ref.originalBody:ref.preview)??'',location.origin);
  }
  showDraftReference();
  if (ref?.type==='edit') {
    form.classList.add('dm-editing');
    send.setAttribute('aria-label','Save edit');
  }
  input.addEventListener('input',saveDraftText);
  const editChanged=()=>ref?.type==='edit'&&input.value!==ref.originalBody;
  protectInput(form,{changed:()=>Boolean(attachments.file||attachments.recording||(editChanged()&&JSON.stringify(currentEdit())!==savedEdit)||
    (ref?.type!=='edit'&&JSON.stringify(currentDraft())!==savedText))});
  let pending=null,before=null,newest=null,revision=null,lastMarked=null,marking=false;
  let readAnchor=null,newestUnread=null;
  let muted=notificationsMuted,muteVersion=0;
  const explicitAnchor=Number(anchorMessage);
  const hasExplicitAnchor=Number.isSafeInteger(explicitAnchor)&&explicitAnchor>0&&explicitAnchor<Number.MAX_SAFE_INTEGER;
  let openingAnchor=hasExplicitAnchor;
  let pictureVersion=0;
  let sidebar,wakeSidebar;
  const lifetime=new AbortController();
  const lifetimeOptions={signal:lifetime.signal};
  const videoPreviews=bindVideoPreviews(log,lifetime.signal);
  const storedAttachments=bindStoredAttachments(log,lifetime.signal);
  window.addEventListener('hashchange',()=>queueMicrotask(()=>{if(!shell.isConnected)lifetime.abort();}),lifetimeOptions);
  if(group){
    for(const button of view.querySelectorAll('[data-fellowship-history]'))button.onclick=()=>openFellowshipHistory(shell,id,button.dataset.fellowshipHistory,{
      onPost:async()=>{await pending;if(shell.isConnected)await load();},
      onReveal:async messageId=>{if(!await revealMessage(messageId)&&thread.isConnected)notice('The original message is unavailable.');}
    });
    form.querySelector('[data-pick]').onclick=()=>openGroupComposer(shell,id,form.querySelector('[data-file]'),async posted=>{
      await pending;
      if(!shell.isConnected)return;
      if(posted&&(historyMode||backlog))await load('latest');
      else await load();
      if(posted)scrollBottom();
    });
    addGroupMember.onclick=()=>openGroupAddMember(shell,id,async()=>{
      await pending;
      if(shell.isConnected)await load();
    });
    editGroup.onclick=()=>openGroupEditor(shell,id,async pictureChanged=>{
      if(pictureChanged)pictureVersion++;
      await pending;
      if(shell.isConnected)await load();
    });
  }

  function showMute(value){
    muted=value;
    mute.setAttribute('aria-pressed',String(value));
    mute.title=(value?'Unmute ':'Mute ')+subject+' notifications';
    mute.innerHTML=icon(value?'bellOff':'bell');
  }
  showMute(muted);
  mute.onclick=async()=>{
    mute.disabled=true;
    muteVersion++;
    try{
      const {muted:value}=await api(path+'/notifications',jsonRequest('PUT',{muted:!muted}));
      if(!thread.isConnected)return;
      showMute(value);
      notice('Notifications '+(value?'muted':'unmuted')+' for this '+subject+'.');
      if(sidebar&&!sidebar.hidden)wakeSidebar();
    }catch(error){if(thread.isConnected)errorIn(status,error);}
    finally{muteVersion++;mute.disabled=false;}
  };

  const wide=matchMedia('(min-width: 820px)');
  const split=()=>{
    if(!shell.isConnected){lifetime.abort();return;}
    shell.classList.toggle('dm-split',wide.matches);
    if(wide.matches&&!sidebar){
      sidebar=document.createElement('aside');sidebar.className='dm-sidebar';sidebar.setAttribute('aria-label','Conversations');
      shell.prepend(sidebar);wakeSidebar=renderDirectInbox(sidebar);
      const updateGroups=()=>api('groups?chat=1',{signal:lifetime.signal}).then(({groups})=>{
        if(!sidebar.isConnected||lifetime.signal.aborted)return;
        wakeSidebar.setGroups(groups.filter(group=>group.joined).map(group=>({activity:group.chatActivity??0,
          markup:'<a class="messages-item group-message-item" href="#messages/'+encodeURIComponent(group.id)+'"><span class="messages-item-icon">'+icon('users')+'</span><span class="messages-item-label"><strong>'+esc(group.title)+'</strong><span>Group chat</span></span>'+(group.unread?'<span class="messages-unread">'+esc(group.unread)+'</span>':'')+'</a>',
          hydrate:()=>{}})),true);
      }).catch(()=>{});
      void updateGroups();
      window.addEventListener('acs-messages-read',updateGroups,lifetimeOptions);
    }
    if(sidebar){const wasHidden=sidebar.hidden;sidebar.hidden=!wide.matches;if(wide.matches&&wasHidden)wakeSidebar();}
  };
  wide.addEventListener('change',split,lifetimeOptions);split();

  // The controls stay in flow. Extend the scrollport beneath them and reserve
  // the same space inside it so the first and last messages can clear them.
  let topInset=-1,bottomInset=-1;
  function syncChromeInsets(){
    const top=Math.max(0,Math.round(visibleLog.getBoundingClientRect().top-header.getBoundingClientRect().top));
    const bottom=form.offsetHeight;
    if(top===topInset&&bottom===bottomInset)return;
    topInset=top;
    bottomInset=bottom;
    log.style.setProperty('--chat-underlay-top',top+'px');
    log.style.setProperty('--chat-underlay-bottom',bottom+'px');
  }
  syncChromeInsets();

  const nearBottom=()=>log.scrollHeight-log.scrollTop-log.clientHeight<70;
  const syncBottom=()=>{bottom.hidden=!loaded||(!historyMode&&!backlog&&nearBottom());};
  function scrollBottom(smooth=false){
    if(smooth&&log.scrollTo&&!matchMedia('(prefers-reduced-motion: reduce)').matches)log.scrollTo({top:log.scrollHeight,behavior:'smooth'});
    else log.scrollTop=log.scrollHeight;
    followLatest=!historyMode;
    syncBottom();
  }
  function preserveAnchor(){
    if(followLatest&&!historyMode)return ()=>scrollBottom();
    const top=visibleLog.getBoundingClientRect().top;
    const node=[...log.querySelectorAll('[data-dm-id]')].find(item=>item.getBoundingClientRect().bottom>top);
    const position=node?node.getBoundingClientRect().top-top:0;
    return ()=>{if(node?.isConnected)log.scrollTop+=node.getBoundingClientRect().top-visibleLog.getBoundingClientRect().top-position;syncBottom();};
  }

  async function markRead(){
    if(openingAnchor||view.hasAttribute('data-chat-enter-pending')||!thread.isConnected||!loaded||marking||document.hidden||navigator.onLine===false)return;
    let through=!historyMode&&!backlog&&nearBottom()?newest:null;
    if(through===null){
      const bounds=visibleLog.getBoundingClientRect();
      for(const id of [newestUnread,readAnchor]){
        if(id===null||id<=(through??lastMarked??0))continue;
        const row=items.get(id)?.node.getBoundingClientRect();
        if(row&&row.bottom>bounds.top&&row.top<bounds.bottom)through=id;
      }
    }
    if(through===null||through<=(lastMarked??0))return;
    marking=true;
    try {
      await api(path+'/read',post({through}));
      lastMarked=through;
      if(readAnchor!==null&&readAnchor<=through)readAnchor=null;
      window.dispatchEvent(new Event('acs-messages-read'));
      void closeDeliveredNotifications(through);
    } catch {
      // Retry when the conversation refreshes.
      return;
    }
    finally {marking=false;}
    // A newer message can become visible while the previous receipt is saving.
    return markRead();
  }

  async function closeDeliveredNotifications(through){
    // Close only delivered notifications covered by this successfully saved cursor.
    try {
      const registration=await navigator.serviceWorker?.getRegistration();
      const prefix=(group?'#messages/':'#direct-message/')+id+'/';
      for(const notice of await registration?.getNotifications()??[]){
        const destination=notice.data?.path;
        if(typeof destination!=='string'||!destination.startsWith(prefix))continue;
        const cursor=destination.slice(prefix.length);
        if(/^[1-9]\d*$/.test(cursor)&&Number(cursor)<=through)notice.close();
      }
    }catch{/* Native notification access varies by browser. */}
  }

  let followLatest=true;
  // Measuring rows on every scroll event is costly: do it once per frame.
  let scrollFrame=0;
  log.addEventListener('scroll',()=>{
    if(scrollFrame)return;
    scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;followLatest=!historyMode&&nearBottom();syncBottom();void markRead();});
  },{passive:true});
  function syncHistoryLayout(){
    syncChromeInsets();
    if(loaded&&followLatest&&!historyMode)scrollBottom();
    else syncBottom();
    void markRead();
  }
  // Editing the final blank line can briefly clamp the scroll position even
  // when the composer returns to the same height before ResizeObserver runs.
  input.addEventListener('input',()=>requestAnimationFrame(()=>{
    if(thread.isConnected)syncHistoryLayout();
  }));
  const sizes=typeof ResizeObserver==='function'?new ResizeObserver(()=>{
    if(!thread.isConnected){sizes.disconnect();return;}
    syncHistoryLayout();
  }):null;
  for(const element of [header,tools,form,visibleLog])sizes?.observe(element,{box:'border-box'});
  lifetime.signal.addEventListener('abort',()=>sizes?.disconnect(),{once:true});
  log.addEventListener('load',()=>{if(followLatest&&!historyMode)scrollBottom();else syncBottom();},true);
  log.addEventListener('error',event=>{
    if(event.target.matches('.dm-image,.dm-video')){
      const wrap=event.target.closest('[data-dm-attachment]');
      wrap.querySelector('.dm-media-error').hidden=false;
      const photo=wrap.querySelector('.dm-photo-open');
      if(photo)photo.hidden=true;
    }
  },true);
  log.addEventListener('play',event=>{
    if(event.target.matches('audio,video'))log.querySelectorAll('audio,video').forEach(media=>{if(media!==event.target)media.pause();});
  },true);

  function dateDividers(){
    let day='';
    for(const {node,message} of itemsInView()){
      const next=dayFormat.format(message.created);
      let divider=node.previousElementSibling;
      if(divider?.classList.contains('chat-day')){
        if(day===next)divider.remove();
        else if(divider.textContent!==next)divider.textContent=next;
      }else if(day!==next){
        divider=document.createElement('div');divider.className='chat-day';divider.textContent=next;node.before(divider);
      }
      day=next;
    }
  }
  function itemsInView(){return [...log.querySelectorAll('[data-dm-id]')].map(node=>items.get(Number(node.dataset.dmId)));}

  function replaceTimeline(){
    videoPreviews.reset();
    storedAttachments.reset();
    // Keep observing the header and composer across timeline replacements.
    for(const node of log.children)sizes?.unobserve(node);
    log.replaceChildren();
    items.clear();
    photoViewer.close();
    pdfViewer.close();
  }

  function applyMessage(message,trackedOnly=false,refreshPoll=false){
    const entry=items.get(message.id);
    if(entry&&((entry.message.revision??0)>(message.revision??0)))return false;
    if(!entry&&trackedOnly)return false;
    const node=entry?.node??renderMessage(message,group);
    if(message.deleted_at!==null&&entry?.message.attachment_mime?.startsWith('image/')){
      photoViewer.remove(node.querySelector('[data-photo]'));
    }
    if(entry&&message.attachment_mime!==entry.message.attachment_mime){
      pdfViewer.remove(node.querySelector('[data-chat-pdf]'));
      videoPreviews.remove(node);
      storedAttachments.clear(node.querySelector('[data-dm-attachment]'));
    }
    updateMessage(node,path,message,entry?.message,{vote:pollVotes.get(message.id),refreshPoll});
    items.set(message.id,{node,message});
    if(message.deleted_at!==null){
      actions.discard(message.id);
    }
    return !entry ? node : false;
  }

  function insertMessages(messages,front=false,animate=false){
    if(messages.length)log.querySelector('.chat-empty')?.remove();
    const fragment=document.createDocumentFragment();
    for(const message of messages){
      const node=applyMessage(message);
      if(!node)continue;
      if(animate)node.classList.add('chat-arrival');
      fragment.append(node);
    }
    if(!fragment.childElementCount)return false;
    if(front)log.prepend(fragment);else log.append(fragment);
    dateDividers();wireMedia(log);videoPreviews.update();if(!log.inert)storedAttachments.update();
    sizes?.observe(log);
    for(const node of log.children)sizes?.observe(node);
    return true;
  }

  function applyChanges(updates){
    if(!updates.length)return;
    const changed=new Map(updates.map(message=>[message.id,message]));
    for(const message of updates)applyMessage(message,true);
    for(const item of items.values()){
      const original=changed.get(item.message.reply?.id);
      if(!original)continue;
      const reply={...item.message.reply,body:original.body,deleted:original.deleted_at!==null};
      if(reply.body!==item.message.reply.body||reply.deleted!==item.message.reply.deleted)applyMessage({...item.message,reply},true);
    }
  }

  function resetDraft(focus=false){
    const previous=ref?.type==='edit'?editDraft:null;
    if (previous) input.value=previous.body;
    ref=previous?.reply?{type:'reply',...previous.reply}:null;
    editDraft=null;
    mentions.hide();
    showDraftReference();
    form.classList.remove('dm-editing');
    send.setAttribute('aria-label','Send message');
    if(focus)input.focus({preventScroll:true});
  }
  async function compose(type,message){
    if(send.disabled)return;
    if (editChanged()&&!await confirmAction('Discard this message edit?',{label:'Discard edit',danger:true})) return;
    let resumedEdit;
    if(type==='edit'&&openChatDraft&&ref?.type!=='edit'){
      const saved=readChatDraft(editKey);
      if(saved.edit?.id===message.id)resumedEdit=saved;
      else if(saved.edit){
        if(!await confirmAction('Discard the saved edit to another message?',{label:'Discard edit',danger:true}))return;
        clearSentChatDraft(editKey,saved);
      }
    }
    if (ref?.type==='edit') {
      clearSentChatDraft(editKey,currentEdit());
      resetDraft();
    }
    const previous=currentDraft();
    const label=type==='edit'?'Editing message':message.mine?'Replying to yourself':'Replying to '+(message.name??view.querySelector('h1').textContent);
    ref={type,id:message.id,originalBody:resumedEdit?.edit.originalBody??message.body,label,preview:message.body};
    showDraftReference();
    mentions.hide();
    if(type==='edit'){
      editDraft=previous;input.value=resumedEdit?.body??message.body;
      if(resumedEdit)savedEdit=JSON.stringify(resumedEdit);
      form.classList.add('dm-editing');send.setAttribute('aria-label','Save edit');
    } else saveDraftText();
    input.focus({preventScroll:true});
  }

  async function mutate(messageId,request){
    const {message}=await api(path+'/message?message='+messageId,request);
    if(thread.isConnected){
      const restore=preserveAnchor();applyChanges([message]);restore();
      if(message.deleted_at!==null){await pending;await load();}
    }
    return message;
  }
  const pins=bindPins(thread,path,revealMessage);
  const readingStats=thread.querySelector('[data-reading-stats]');
  let readingStatsPending=false,readingStatsUpdated=0,readingStatsKey='',readingStatsMore=false;
  function showReadingStatsMore(more){
    readingStatsMore=more;
    const details=readingStats.querySelector('[data-reading-details]');
    const button=details.querySelector('[data-reading-more]');
    if(!button)return;
    const restore=preserveAnchor();
    button.textContent=more?'Overview':'More stats';
    button.setAttribute('aria-expanded',String(more));
    details.querySelector('[data-reading-overview]').hidden=more;
    details.querySelector('[data-reading-extra]').hidden=!more;
    details.scrollTop=0;
    restore();
  }
  function renderReadingStats(stats){
    const preview=readingStats.querySelector('[data-reading-preview]');
    const details=readingStats.querySelector('[data-reading-details]');
    if(!stats.available){
      preview.textContent='Schedule unavailable';
      details.innerHTML='<p class="muted">The reading schedule is unavailable.</p>';
      return;
    }
    const percent=({completed,total})=>total?Math.round(completed/total*100)+'%':'—';
    const scrollTop=details.scrollTop;
    const metric=(label,value,caption='')=>`<div><span>${esc(label)}</span><strong>${esc(value)}</strong>${caption?`<small>${esc(caption)}</small>`:''}</div>`;
    const countLabel=metric=>metric.total?metric.completed+'/'+metric.total+' readings':'No readings due';
    const streak=(days)=>days+' day'+(days===1?'':'s');
    const weekly=stats.weekly;
    const current=weekly?.throughToday,previous=weekly?.previousThroughToday;
    const trend=current?.total&&previous?.total?Math.round(100*current.completed/current.total)-Math.round(100*previous.completed/previous.total):null;
    const weekChart=weekly?.days.map(day=>{
      const label=new Intl.DateTimeFormat(undefined,{weekday:'short',timeZone:'UTC'}).format(new Date(day.date+'T00:00:00Z'));
      const title=day.scheduled?label+': '+day.completed+' of '+stats.memberCount+' completed':label+': No reading';
      return `<div class="chat-reading-week-day${day.date===stats.date?' is-today':''}${day.scheduled?'':' is-rest'}" title="${esc(title)}">
        <div class="chat-reading-week-track"><i style="--reading-percent:${day.scheduled?Math.round(day.completed/stats.memberCount*100):0}%"></i></div>
        <span>${esc(label)}</span><small>${day.scheduled?day.completed+'/'+stats.memberCount:'—'}</small></div>`;
    }).join('')??'';
    const n=stats.progress.completed;
    const next=n<25?25:n<50?50:n<100?100:(Math.floor(n/100)+1)*100;
    preview.textContent=stats.today
      ?'Today '+stats.today.completed+'/'+stats.memberCount+' · '+(stats.groupStreak??0)+'-day streak · '+percent(stats.progress)+' plan'
      :'No reading · '+(stats.groupStreak??0)+'-day streak · '+percent(stats.progress)+' plan';
    details.innerHTML=`<div class="chat-reading-heading"><h3>${esc(stats.name)}</h3>
        <button type="button" class="chat-action" data-reading-more aria-controls="group-reading-extra" aria-expanded="${readingStatsMore}">${readingStatsMore?'Overview':'More stats'}</button></div>
      <div class="chat-reading-subheading"><span class="muted">${esc(stats.date)} · ${esc(stats.zone==='America/New_York'?'Atlanta time':stats.zone.replaceAll('_',' '))}</span>
        ${readingPlanId.startsWith('custom:')?'':`<a class="inline-link" href="#bible/plan/${encodeURIComponent(readingPlanId)}">Open reading plan</a>`}</div>
      <div data-reading-overview${readingStatsMore?' hidden':''}>
      ${stats.today?`<p><strong>Today's reading:</strong> ${esc(stats.today.label)}</p>
        <ul class="chat-reading-members">${stats.today.members.map(member=>`<li><span>${esc(member.name)}${member.mine?' (you)':''}</span>
          <span class="${member.completed?'reading-done':'muted'}">${member.completed?'✓ Complete':'Not marked complete'}</span></li>`).join('')}</ul>`:
        '<p>No reading scheduled today.</p>'}
      ${weekly?`<div class="chat-reading-week"><div class="chat-reading-week-heading"><strong>This week</strong><span>${weekly.completed}/${weekly.total} readings</span></div>
        <progress max="${weekly.total||1}" value="${weekly.completed}" aria-label="Weekly reading progress"></progress>
        <div class="chat-reading-week-grid" aria-label="Week by day">${weekChart}</div>
        ${trend===null?'':`<small class="muted">${trend>0?'↑ '+trend+' points':trend<0?'↓ '+Math.abs(trend)+' points':'Steady'} vs. the same days last week (${percent(current)} vs. ${percent(previous)})</small>`}</div>`:''}
      </div>
      <section id="group-reading-extra" data-reading-extra aria-label="More reading statistics"${readingStatsMore?'':' hidden'}>
        <div class="chat-reading-metrics">${metric('Full plan',percent(stats.progress),countLabel(stats.progress))}
          ${metric('Through today',percent(stats.throughToday),countLabel(stats.throughToday))}
          ${metric('Recent consistency',percent(stats.consistency),countLabel(stats.consistency))}
          ${metric('Your streak',streak(stats.personalStreak??0))}
          ${metric('Perfect days',stats.perfectDays??0)}
          ${metric('Chapters in completed readings',stats.chapters??0)}
          ${metric('Scheduled days left',stats.remainingDays??0)}
          ${metric('Readings together',n)}</div>
        <p class="muted">${n===stats.progress.total&&n?'Plan complete!':next<=stats.progress.total?(next-n)+' readings to the next '+next+'-reading milestone.':'Keep reading together!'}</p>
        <small class="muted">Consistency uses the last ${stats.consistency.days} scheduled day${stats.consistency.days===1?'':'s'} before today. Streaks skip rest days and do not end until a scheduled day is missed. Counts reflect synced readings for current group members.</small>
      </section>`;
    details.scrollTop=scrollTop;
  }
  async function refreshReadingStats(force=false){
    if(!readingStats||readingStatsPending||!thread.isConnected)return;
    if(navigator.onLine===false){
      readingStatsKey='';
      readingStats.querySelector('[data-reading-preview]').textContent='Connect to view progress';
      readingStats.querySelector('[data-reading-details]').innerHTML='<p class="muted">Reading progress requires an internet connection.</p>';
      return;
    }
    if(!force&&Date.now()-readingStatsUpdated<30000&&readingStatsKey)return;
    readingStatsPending=true;
    try{
      const stats=await api(path+'/reading-stats',{signal:lifetime.signal});
      if(!thread.isConnected)return;
      readingStatsUpdated=Date.now();
      const key=JSON.stringify(stats);
      if(key!==readingStatsKey){
        const restore=preserveAnchor();
        readingStatsKey=key;
        readingStats.hidden=false;renderReadingStats(stats);restore();
      }
    }catch(error){
      if(!thread.isConnected)return;
      readingStatsKey='';
      if([401,403,404].includes(error.status))readingStats.hidden=true;
      else{
        readingStats.querySelector('[data-reading-preview]').textContent='Progress unavailable';
        readingStats.querySelector('[data-reading-details]').innerHTML='<p class="muted">Could not refresh reading progress. Reconnect to try again.</p>';
      }
    }finally{readingStatsPending=false;}
  }
  if(readingStats){
    readingStats.addEventListener('click',event=>{if(event.target.closest('[data-reading-more]'))showReadingStatsMore(!readingStatsMore);});
    readingStats.querySelector('details').addEventListener('toggle',event=>{
      if(event.target.open)void refreshReadingStats(true);
      else showReadingStatsMore(false);
    });
  }

  const actions=actionDialog(thread,{onShareAsset:messageId=>shareChatAsset(group?'group':'direct',id,messageId),canReact:()=>!blocked,canPin:()=>pins.canPin,onPin:id=>pins.change(id,true),
    onReply:message=>compose('reply',message),onEdit:message=>compose('edit',message),onAction:mutate});
  draft.querySelector('button').onclick=async()=>{
    if(send.disabled||editChanged()&&!await confirmAction('Discard this message edit?',{label:'Discard edit',danger:true})) return;
    const replying=ref?.type==='reply';
    if (ref?.type==='edit') clearSentChatDraft(editKey,currentEdit());
    resetDraft(true);
    if (replying) saveDraftText();
  };

  let peerAvatarKey;
  function restorePeer(peer){
    const title=nameButton??view.querySelector('h1');
    peerPhoto=peer.photo;
    avatarBox.disabled=!group&&!peerPhoto;
    if(title.textContent!==peer.name)title.textContent=peer.name;
    avatarBox.hidden=group&&!peer.photo;
    const key=JSON.stringify([peer.name,peer.photo,peer.emoji,peer.frame,pictureVersion]);
    if(!avatarBox.hidden&&key!==peerAvatarKey){showChatAvatar(avatarBox,peer,pictureVersion||'');peerAvatarKey=key;}
    if(group){
      addGroupMember.hidden=!peer.canAddMembers;
      editGroup.hidden=!peer.canEditSettings;
    }
    blocked=Boolean(peer.blocked);
    if(block){
      const label=blocked?'Unblock contact':'Block contact';
      if(block.getAttribute('aria-label')!==label){
        block.setAttribute('aria-label',label);
        block.title=label;
        block.innerHTML=icon(blocked?'unblock':'block');
      }
      block.hidden=false;
    }
    form.hidden=blocked;
  }

  let previewReady,showingPreview=false;
  const cachedReady=new Promise(resolve=>{previewReady=resolve;});
  function load(mode='live',cursor=null){
    pending??=loadPage(mode,cursor).finally(()=>{pending=null;});
    return pending;
  }
  async function loadPage(mode,cursor){
    const muteAtStart=muteVersion;
    older.disabled=true;
    if(!loaded)status.textContent='Loading messages…';
    try {
      const query=new URLSearchParams();
      if(mode==='older'||mode==='anchor')query.set('before',cursor);
      if(mode==='live'&&newest!==null)query.set('after',newest);
      if(mode==='live'&&revision!==null)query.set('since',revision);
      const params=query.toString();
      const prefetched=initialReply&&mode==='live'&&!params?initialReply:null;
      if(prefetched)initialReply=null;
      const live=prefetched??api(messagePath+(params?'?'+params:'')).then(value=>({value}),error=>({error}));
      if(!loaded&&mode==='live'&&!params&&!hasExplicitAnchor&&navigator.onLine!==false){
        const cached=await readCachedConversation(messagePath);
        if(cached?.peer&&Array.isArray(cached.messages)&&thread.isConnected){
          restorePeer(cached.peer);form.hidden=true;log.inert=true;
          if(block)block.hidden=true;
          insertMessages(cached.messages);
          status.textContent='Refreshing messages…';
          syncChromeInsets();
          scrollBottom();
          showingPreview=true;previewReady();
        }
      }
      const result=await live;
      if(result.error)throw result.error;
      let reply=result.value;
      if(!thread.isConnected)return;
      log.inert=false;
      const initial=!loaded;
      const unreadTarget=initial&&!hasExplicitAnchor&&navigator.onLine!==false&&mode==='live'&&Number.isSafeInteger(reply.peer.newestUnread)?reply.peer.newestUnread:null;
      let openingHistory=false;
      if(unreadTarget!==null&&!reply.messages.some(message=>message.id===unreadTarget)){
        // Find unread messages outside the latest page before painting the log.
        const latest=reply;
        const anchored=await api(messagePath+'?before='+(unreadTarget+1));
        if(!thread.isConnected)return;
        if(anchored.messages.some(message=>message.id===unreadTarget)){
          newest=latest.messages.at(-1)?.id??null;revision=latest.revision;backlog=false;
          reply=anchored;openingHistory=true;
        }
      }
      const restore=preserveAnchor();
      const previousHeight=visibleLog.clientHeight;
      restorePeer(reply.peer);
      newestUnread=Number.isSafeInteger(reply.peer.newestUnread)?reply.peer.newestUnread:null;
      mute.hidden=false;
      const current=reply.peer.notificationsMuted;
      if(!mute.disabled&&muteAtStart===muteVersion&&typeof current==='boolean'&&current!==muted)showMute(current);
      mentions.setChoices(reply.mentionChoices??[]);
      pins.update(reply.pinned,reply.canPin);
      void refreshReadingStats();
      const reset=initial||mode==='latest'||mode==='anchor';
      if(reset){
        // Keep the cached DOM when the validated latest page contains the same
        // messages. Reconcile all current fields without restarting media.
        const samePreview=showingPreview&&initial&&!openingHistory&&mode==='live'&&
          reply.messages.length===items.size&&reply.messages.every(message=>items.has(message.id));
        if(!samePreview)replaceTimeline();
        showingPreview=false;
        historyMode=mode==='anchor'||openingHistory;
        before=reply.nextBefore;
        // Keep the delta cursor when opening a detached window into old history.
        if(!historyMode){newest=reply.messages.at(-1)?.id??null;revision=reply.revision;backlog=false;}
      }
      let changed=false;
      if(mode==='older'||mode==='anchor'||openingHistory){
        changed=insertMessages(reply.messages,mode==='older');
        before=reply.nextBefore;
      }else{
        if(!historyMode)changed=insertMessages(reply.messages,false,!reset);
        if(reply.messages.length)newest=reply.messages.at(-1).id;
        revision=reply.revision;
        backlog=reply.hasMore||reply.hasMoreUpdates;
        applyChanges(reply.updates);
      }
      storedAttachments.update();
      if(!items.size&&!log.childElementCount)log.innerHTML='<p class="chat-empty muted">Start the conversation.</p>';
      loaded=true;
      if(initial)readNotificationsAt(threadRoute);
      history.hidden=before===null;
      status.textContent=blocked?'This contact is blocked.':'';
      syncChromeInsets();
      if(mode==='anchor')log.scrollTop=0;
      else if(unreadTarget!==null){
        if(positionMessage(unreadTarget))readAnchor=unreadTarget;
        else scrollBottom();
      }else if(reset)scrollBottom();
      else if(changed||reply.updates.length||visibleLog.clientHeight!==previousHeight)restore();
      syncBottom();
      if(navigator.onLine!==false){
        void markRead();
        if(!historyMode){
          const entries=itemsInView().slice(-80).map(entry=>entry.message);
          void saveOfflineConversation(messagePath,{...reply,messages:entries,updates:[],hasMore:false,hasMoreUpdates:false,
            nextBefore:before!==null||items.size>entries.length?entries[0]?.id??null:null});
        }
      }
      return mode==='live'&&backlog?'backlog':changed||reply.updates.length?'changed':'idle';
    } catch(error){
      if(!loaded){replaceTimeline();log.inert=false;}
      if([401,403,404].includes(error.status)){
        profileViewer.close();
        groupViewer?.close();
        replaceTimeline();
        pins.clear();
        if(readingStats){readingStats.hidden=true;readingStatsKey="";readingStatsUpdated=0;}
        loaded=false;historyMode=false;backlog=false;before=null;newest=null;revision=null;lastMarked=null;readAnchor=null;newestUnread=null;
        form.hidden=history.hidden=true;syncBottom();
        if(block)block.hidden=true;
        mute.hidden=true;
        if(group)addGroupMember.hidden=editGroup.hidden=true;
      }
      errorIn(status,error);
      return 'error';
    } finally {older.disabled=false;}
  }

  function positionMessage(id){
    const node=items.get(id)?.node;
    if(!node)return false;
    followLatest=false;
    centerChatMessage(log,node,visibleLog);
    syncBottom();
    return true;
  }
  function reveal(id){
    if(!positionMessage(id))return false;
    readNotificationsAt(threadRoute+'/'+id);
    items.get(id).node.focus({preventScroll:true});
    return true;
  }
  async function revealMessage(id){
    if(reveal(id))return true;
    await pending;
    if(!thread.isConnected)return false;
    if(reveal(id))return true;
    await load('anchor',id+1);
    return reveal(id);
  }

  async function savePollVote(messageId,ballot){
    try{
      // An in-flight write finishes before the latest queued ballot is sent.
      while(ballot){
        const reply=await api(path+'/fellowship',post(ballot));
        const entry=items.get(messageId)?.message;
        const current=entry?.poll?.id===reply.poll.id&&reply.messageRevision>=(entry.revision??0)
          ?{...entry,revision:reply.messageRevision,poll:reply.poll}:entry;
        const desired=pollVotes.get(messageId);
        const changed=desired.revision!==ballot.revision||desired.choices.length!==ballot.choices.length||
          desired.choices.some(choice=>!ballot.choices.includes(choice));
        ballot=changed&&thread.isConnected&&acceptsPollVote(current?.poll,desired)?desired:null;
        if(!ballot)pollVotes.delete(messageId);
        if(thread.isConnected&&current?.poll)applyMessage(current,true,true);
        if(changed&&!ballot&&thread.isConnected&&current?.poll)notice(pollClosed(current.poll)?'Voting has closed.':'This poll changed. Choose again.');
      }
    }catch(error){
      pollVotes.delete(messageId);
      const entry=items.get(messageId)?.message;
      if(thread.isConnected&&entry?.poll)applyMessage(entry,true,true);
      if(thread.isConnected)notice(error.message);
    }
    await pending;
    if(thread.isConnected)await load();
  }

  log.addEventListener('click',async event=>{
    const prayer=event.target.closest('[data-prayer-id]');
    if(group&&prayer){
      const card=prayer.closest('[data-chat-prayer]');
      if(card.inert)return;
      card.inert=true;
      try{
        await api(path+'/fellowship',post({kind:prayer.dataset.prayerAction,id:prayer.dataset.prayerId,...(prayer.dataset.prayerAction==='prayer-answered'?{answered:prayer.dataset.answered==='true'}:{})}));
        await pending;
        if(thread.isConnected)await load();
      }catch(error){errorIn(status,error);}
      finally{card.inert=false;}
      return;
    }
    const editPoll=event.target.closest('[data-edit-poll]');
    const vote=event.target.closest('[data-poll-id]');
    if(group&&editPoll){
      const poll=items.get(Number(editPoll.closest('[data-dm-id]').dataset.dmId))?.message.poll;
      if(poll?.canEdit)openPollEditor(thread,id,poll,()=>{void load();});
      return;
    }
    if(group&&vote){
      const choices=vote.closest('[data-chat-poll]');
      const messageId=Number(vote.closest('[data-dm-id]').dataset.dmId);
      const poll=items.get(messageId)?.message.poll;
      if(!poll||pollClosed(poll)||choices.inert||vote.disabled)return;
      const data=pollSelectionAction(choices,poll,vote);
      if(!data)return;
      previewPollVote(choices,poll,data.choices);
      const saving=pollVotes.has(messageId);
      pollVotes.set(messageId,data);
      if(!saving){
        const submit=vote.hasAttribute('data-submit-vote');
        if(submit)choices.inert=true;
        try{await savePollVote(messageId,data);}
        finally{if(submit)choices.inert=false;}
      }
      return;
    }
    const original=event.target.closest('[data-dm-original]');
    if(original){
      const originalId=Number(original.dataset.dmOriginal);
      if(!await revealMessage(originalId)&&thread.isConnected)notice('The original message is unavailable.');
      return;
    }
    const options=event.target.closest('[data-dm-options]');
    if(options){
      const message=items.get(Number(options.closest('[data-dm-id]').dataset.dmId))?.message;
      if(message)actions.open(message,options);
    }
  });
  bottom.onclick=async()=>{
    await pending;
    if(historyMode||backlog)await load('latest');
    else scrollBottom();
    void markRead();
  };
  bindForm(form,async()=>{
    if(!thread.isConnected)return;
    const body=input.value;
    if(ref?.type==='edit'){
      if(!body.trim())throw new Error('Enter a message before saving.');
      const submitted=currentEdit();
      await mutate(ref.id,jsonRequest('PATCH',{body,expectedBody:ref.originalBody}));
      clearSentChatDraft(editKey,submitted);
      if (thread.isConnected) {
        if (input.value===submitted.body) resetDraft(true);
        else {
          ref.originalBody=body;
          showDraftReference();
          saveDraftText();
        }
      }
      return;
    }
    if(attachments.recording)throw new Error('Stop recording before sending.');
    if(!body.trim()&&!attachments.file)throw new Error('Enter a message or attach media.');
    const submitted=currentDraft();
    await attachments.send(messagePath,{body,replyTo:ref?.id??null});
    clearSentChatDraft(path,submitted);
    if(!thread.isConnected)return;
    attachments.clear();
    const unchanged=input.value===submitted.body;
    if (unchanged) {
      input.value='';
      resetDraft();
      savedText=JSON.stringify(currentDraft());
    }
    await pending;
    if(historyMode||backlog)await load('latest');
    else {followLatest=true;await load();scrollBottom();}
  });
  keepComposerFocus(form);
  older.onclick=()=>{if(before!==null)load('older',before);};
  if(block)block.onclick=async()=>{
    block.disabled=true;
    try{
      await api(path+'/block',post({blocked:!blocked}));
      await pending;
      if(thread.isConnected)await load();
    }catch(error){if(thread.isConnected)errorIn(status,error);}
    finally{block.disabled=false;}
  };
  const initialLoad=load();
  const initialStats=refreshReadingStats();
  function focusComposerOnOpen(){
    if(!thread.isConnected||view.inert||form.hidden||hasExplicitAnchor||!matchMedia('(pointer: fine)').matches)return;
    const active=document.activeElement;
    if(active!==document.body&&active?.id!=='main')return;
    input.setSelectionRange(input.value.length,input.value.length);
    input.focus({preventScroll:true});
  }
  view.addEventListener('chatentered',()=>{focusComposerOnOpen();void markRead();},{once:true});
  void initialLoad.then(focusComposerOnOpen);
  pollMessages(thread,async()=>{
    refreshPollDeadlines(log);
    const outcome=await load();
    // An open group-wide blind poll can close without a new chat message.
    if(outcome==='idle'&&group&&[...items.values()].some(({message})=>message.poll?.resultsHidden&&message.poll.deadline==null))return 'changed';
    return outcome;
  });
  if(group){
    const revealing=new Set();
    const deadlineTimer=setInterval(()=>{
      if(!thread.isConnected){clearInterval(deadlineTimer);return;}
      if(document.hidden||navigator.onLine===false)return;
      refreshPollDeadlines(log);
      for(const {message} of items.values()){
        if(!message.poll?.resultsHidden||message.poll.deadline==null||message.poll.deadline>Date.now()||revealing.has(message.id))continue;
        revealing.add(message.id);
        void api(path+'/message?message='+message.id).then(reply=>{
          if(thread.isConnected&&items.has(message.id))applyChanges([reply.message]);
        }).catch(()=>{}).finally(()=>revealing.delete(message.id));
      }
    },1000);
  }
  return (async()=>{
    await Promise.race([initialLoad,cachedReady]);
    if(hasExplicitAnchor&&thread.isConnected){
      if(await revealMessage(explicitAnchor))readAnchor=explicitAnchor;
      openingAnchor=false;
      void markRead();
    }
    // Stats should normally arrive with the messages, but must not hold up chat.
    if(readingStats&&!showingPreview)await Promise.race([initialStats,new Promise(resolve=>setTimeout(resolve,300))]);
  })();
}
