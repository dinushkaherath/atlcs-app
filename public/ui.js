import {api,clearAccountCache,configureDeviceStorage,readOfflineProfile,requestJSON,saveOfflineProfile,verifyDeviceStorageAccount} from './api.js';
import {itemURL,namedChatLink} from './item-links.js';

const paths = {
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff:'<path d="m3 3 18 18M10 5.2a11 11 0 0 1 2-.2c6.5 0 10 7 10 7a18 18 0 0 1-3.1 3.9M6.4 6.4A19 19 0 0 0 2 12s3.5 7 10 7c1.9 0 3.5-.5 5-1.4"/>',
  refresh:'<path d="M20 7v5h-5M4 17v-5h5M5.5 8a7.5 7.5 0 0 1 12-3L20 8M4 16l2.5 3a7.5 7.5 0 0 0 12-3"/>',
  ellipsis:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  message:'<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 9 9 0 0 1-4-.9L3 21l1.9-5.5A9 9 0 0 1 4 11.5a8.5 8.5 0 0 1 17 0Z"/><path d="M8 11.5h.01m4 0h.01m4 0h.01" stroke-width="2.5"/>',
  shield:'<path d="m12 3 8 3v5c0 5-3.5 8-8 10-4.5-2-8-5-8-10V6z"/><path d="m9 12 2 2 4-4"/>',
  edit:'<path d="m13 6 5 5M4 20l4.5-1 11-11a2.5 2.5 0 0 0-3.5-3.5l-11 11L4 20Z"/>',
  transcript:'<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8m-8 4h8m-8 4h5"/>',
  trash:'<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  volume:'<path d="M11 5 6 9H3v6h3l5 4zM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/>',
  mute:'<path d="M11 5 6 9H3v6h3l5 4zM16 9l5 6m0-6-5 6"/>',
  fullscreen:'<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  minimize:'<path d="M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5"/>',
  pip:'<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11" width="6" height="5" rx="1"/>',
  bookmark:'<path d="M6 4h12v16l-6-4-6 4z"/>',
  copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  share:'<path d="M12 15V3m-4 4 4-4 4 4M7 10H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-1"/>',
  compare:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14M6 10h3m-3 4h3m6-4h3m-3 4h3"/>',
  highlight:'<path d="m7 14 8-8 4 4-8 8H7v-4Zm8-8 2-2 4 4-2 2M4 20h16"/>',
  trumpet:'<path d="M2 9v4m0-2h3m0-1h11l5-4v12l-5-4H5v-4Zm3 4v3a2 2 0 0 0 2 2h5a2 2 0 0 0 2-2v-3M8 10V6m3 4V6m3 4V6M7 6h2m1 0h2m1 0h2"/>',
  bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  bellOff:'<path d="m3 3 18 18M10 21h4M9 3a6 6 0 0 1 9 5c0 2 .2 3.5.6 4.6M6 8c0 7-3 7-3 9h14"/>',
  block:'<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>',
  unblock:'<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.8-1.2M12 15v2"/>',
  profile:'<circle cx="12" cy="7" r="4"/><path d="M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2"/>',
  heart:'<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0l-1 1-1-1a5.5 5.5 0 0 0-7.8 7.8l8.8 8.7 8.8-8.7a5.5 5.5 0 0 0 0-7.8z"/>',
  home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  play:'<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z" fill="currentColor" stroke-width="1"/>',
  pause:'<path d="M9 5H6v14h3zm9 0h-3v14h3z"/>',
  book:'<path d="M12 5v16m0-16c-2-2-6-2-10-1v15c4-1 8-1 10 2 2-2 6-3 10-2V4c-4-1-8-1-10 1Z"/>',
  music:'<path d="M9 18V5l12-2v13M9 9l12-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="18" cy="16" rx="3" ry="2"/>',
  guitar:'<path d="m14 10 6-6m-3-1 3 3 2-2-3-3-2 2M14 10c-2-4-5-3-6 0-1 2-3 0-5 3-4 6 3 11 7 7 3-2 1-4 3-5 3-1 3-4 1-5Z"/><circle cx="9" cy="15" r="2"/>',
  piano:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16"/><path d="M7.5 4v9h3V4m3 0v9h3V4" fill="currentColor" stroke="none"/>',
  ukulele:'<path d="m13 11 6-6m-3-1 3 3 2-2-3-3-2 2M13 11c-2-2-4-2-6 0-1 1-1 3-3 4-3 3 2 8 5 6 2-1 3-3 4-4 2-2 2-4 0-6Z"/><circle cx="9" cy="16" r="1.5"/>',
  chords:'<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M9.3 4v16m5.4-16v16M4 9.3h16M4 14.7h16"/><path d="M6.7 7h.01M12 12h.01m5.3 5h.01" stroke-width="3"/>',
  barreChord:'<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M9.3 4v16m5.4-16v16M4 9.3h16M4 14.7h16"/><path d="M4 7h16" stroke-width="4" stroke-linecap="round"/>',
  chordsOff:'<path d="M8 4h11a1 1 0 0 1 1 1v11m-4 4H5a1 1 0 0 1-1-1V8m5.3 7v5m5.4-16v5M15 9.3h5M4 14.7h5M3 3l18 18"/>',
  chordsAll:'<path d="M12 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M9.3 4v16m5.4-8v8M4 9.3h8M4 14.7h16M18 2v8m-4-4h8"/><path d="M6.7 7h.01M12 12h.01m5.3 5h.01" stroke-width="3"/>',
  personPlus:'<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2m3-15v8m-4-4h8"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4"/><circle cx="9" cy="7" r="4"/><path d="M17 3a4 4 0 0 1 0 8"/>',
  undo:'<path d="m8 4-5 5 5 5M4 9h10a5 5 0 0 1 0 10h-3"/>',
  redo:'<path d="m16 4 5 5-5 5M20 9H10a5 5 0 0 0 0 10h3"/>',
  history:'<path d="M3 11a9 9 0 1 1 2.6 7M3 4v7h7m2-4v5l4 2"/>',
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  zoom:'<circle cx="10" cy="10" r="6.5"/><path d="m15 15 5 5M7 10h6m-3-3v6"/>',
  zoomOut:'<circle cx="10" cy="10" r="6.5"/><path d="m15 15 5 5M7 10h6"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1"/>',
  gridLarge:'<rect x="4" y="4" width="7" height="7" rx="1.2"/><rect x="13" y="4" width="7" height="7" rx="1.2"/><rect x="4" y="13" width="7" height="7" rx="1.2"/><rect x="13" y="13" width="7" height="7" rx="1.2"/>',
  square:'<rect x="4.5" y="4.5" width="15" height="15" rx="2"/>',
  gridSmall:'<path d="M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4zM4 16h4v4H4zM10 16h4v4h-4zM16 16h4v4h-4z"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  settings:'<path d="m10 3-.5 2.4-1.7 1-2.3-.8L3.5 9l1.8 1.6v2.8L3.5 15l2 3.4 2.3-.8 1.7 1 .5 2.4h4l.5-2.4 1.7-1 2.3.8 2-3.4-1.8-1.6v-2.8L20.5 9l-2-3.4-2.3.8-1.7-1L14 3z"/><circle cx="12" cy="12" r="3"/>',
  back:'<path d="m14 6-6 6 6 6"/>',
  next:'<path d="m10 6 6 6-6 6"/>',
  chevron:'<path d="m9 6 6 6-6 6"/>',
  'chevron-up':'<path d="m6 15 6-6 6 6"/>',
  'chevron-down':'<path d="m6 9 6 6 6-6"/>',
  link:'<path d="M14 4h6v6m0-6-9 9m7 0v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6"/>',
  x:'<path d="m6 6 12 12M18 6 6 18"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  checklist:'<path d="m3 6 2 2 3-4m-5 11 2 2 3-4m4-6h9m-9 9h9"/>',
  minus:'<path d="M5 12h14"/>',
  move:'<path d="M12 3v18M3 12h18M9 6l3-3 3 3m-6 12 3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M5 16v4h14v-4"/>',
  headphones:'<path d="M3 14v-2a9 9 0 0 1 18 0v2M3 14h4v6H4a1 1 0 0 1-1-1zm18 0h-4v6h3a1 1 0 0 0 1-1z"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  reply:'<path d="m10 9-6 5 6 5v-4h3a7 7 0 0 1 7 4v-3a7 7 0 0 0-7-7h-3Z"/>',
  pin:'<path d="m16 3 5 5-4 2-2 4v3l-2 2-3-3-5 5m5-5-5-5 2-2h3l4-2 2-4Z"/>',
  unpin:'<path d="m3 3 18 18M16 3l5 5-4 2-1 2m-2 6-1 1-3-3-5 5m5-5-5-5 2-2h2"/>',
  video:'<rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-3v10l-4-3"/>',
  cameraFlip:'<path d="M6 7h3l2-3h4l2 3h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2"/><path d="M8 12a4.5 4.5 0 0 1 8-1m0-3v3h-3m3 3a4.5 4.5 0 0 1-8 1m0 3v-3h3"/>',
  dualCamera:'<rect x="3" y="4" width="18" height="16" rx="2"/><rect x="12" y="7" width="6" height="7" rx="1"/>',
  photo:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
  folder:'<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  lock:'<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  star:'<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  globe:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  upload:'<path d="M12 16V4m-5 5 5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>'
};

export const icon = name => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths[name]+'</svg>';
export const esc = (s = '') => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function iconButton(glyph,label,{type='button',danger=false,attributes=''}={}){
  const name=esc(label);
  return `<button type="${type}" class="icon-button compact-action${danger?' danger':''}" aria-label="${name}" title="${name}" ${attributes}>${icon(glyph)}</button>`;
}
export const adminEditButtonsKey='show-admin-edit-buttons';
export function adminEditLink(permission,target,label){
  if(!initialProfile?.admin&&!initialProfile?.permissions?.[permission])return '';
  if(!get(adminEditButtonsKey,false))return '';
  return '<a class="icon-button compact-action" href="#admin/'+esc(target)+'" aria-label="'+esc(label)+'" title="'+esc(label)+'">'+icon('edit')+'</a>';
}
export function shareLinkButton(route,title,{label='Share link',className='icon-button compact-action'}={}){
  return `<button type="button" class="${esc(className)}" data-share-route="${esc(route)}" data-share-title="${esc(title)}" aria-label="${esc(label)}" title="${esc(label)}" aria-haspopup="dialog">${icon('share')}</button>`;
}
export function bindImageTitleFallback(list){
  list.addEventListener('error',({target:image})=>{
    if (!image.matches('img[data-card-artwork]')) return;
    (image.closest('[data-view-photo]')||image).hidden=true;
    image.closest('[data-artwork-card]').querySelector('[data-card-title]').classList.remove('sr-only');
  },true);
}
export function searchField(id,label,{placeholder,name,required=false,autofocus=false}={}){
  return `<div class="field"><label for="${esc(id)}">${esc(label)}</label><div class="clearable-search">
    <input id="${esc(id)}" type="search"${name?' name="'+esc(name)+'"':''}${placeholder?' placeholder="'+esc(placeholder)+'"':''}${required?' required':''}${autofocus?' autofocus':''}>
    <button type="button" data-search-clear aria-label="Clear search" title="Clear search" hidden>${icon('x')}</button>
  </div></div>`;
}
// Focus only an explicit result; a subsequent Enter activates the focused control.
export function bindSearchEnter(input,firstResult,prepare,focus=result=>result.focus()){
  let revision=0;
  input.addEventListener('input',()=>{revision++;});
  input.addEventListener('blur',()=>{revision++;});
  input.addEventListener('keydown',async event=>{
    if(event.key!=='Enter'||event.isComposing||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    event.preventDefault();
    if(!input.value.trim()||event.repeat)return;
    const current=++revision;
    if(prepare)await prepare();
    if(current!==revision||!input.isConnected||input.ownerDocument.activeElement!==input)return;
    const result=firstResult();
    if(result&&!result.disabled&&!result.closest('[hidden],[inert]'))focus(result);
  });
}
export function bindSearchClear(input,button,onInput,onClear) {
  const sync=()=>{button.hidden=!input.value;};
  sync();
  input.addEventListener('input',()=>{sync();onInput?.();});
  input.form?.addEventListener('reset',()=>queueMicrotask(sync));
  button.addEventListener('click',()=>{
    input.value='';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.focus({preventScroll:true});
    onClear?.();
  });
}
export function addFieldClear(input,{label='Clear search',onClear}={}) {
  const owner=input.closest('label');
  const anchor=owner?.control===input?owner:input;
  const wrapper=document.createElement('div');
  wrapper.className='clearable-search clearable-field';
  const button=document.createElement('button');
  button.type='button';
  button.dataset.searchClear='';
  button.setAttribute('aria-label',label);
  button.title=label;
  button.innerHTML=icon('x');
  anchor.before(wrapper);
  wrapper.append(anchor,button);
  bindSearchClear(input,button,undefined,onClear);
}
export function addPasswordToggle(input, fieldName) {
  const label=input.closest('label');
  const wrapper=document.createElement('div');
  wrapper.className='password-field';
  const button=document.createElement('button');
  button.type='button';
  label.before(wrapper);
  wrapper.append(label,button);

  function setVisible(visible) {
    input.type=visible?'text':'password';
    button.title=(visible?'Hide ':'Show ')+fieldName;
    button.setAttribute('aria-label',button.title);
    button.innerHTML=icon(visible?'eyeOff':'eye');
  }
  button.addEventListener('click',()=>setVisible(input.type==='password'));
  const hide=()=>setVisible(false);
  input.form.addEventListener('reset',hide);
  hide();
  return hide;
}
// Resolve the signed-in identity before any feature reads private device data.
export const preferenceKeys=['theme','bible','bible-size','read-chapters','verse-tools','song-favorites','song-chords','media-favorites','media-bookmarks','playback','playback-rate'];
export function storagePrefix(profile) {return profile?.email&&profile?.storageId?'atlcs:account:'+profile.storageId+':':'atlcs:guest:';}
const deviceProfileKey='atlcs:offline-profile';
const readProfile=(timeout=4000)=>requestJSON('/api/profile',{cache:'no-store'},timeout);
let accessExpires=0;
function rememberOfflineProfile(profile,previous){
  accessExpires=profile?.email?Date.now()+86400000:0;
  if(previous?.profile.storageId&&previous.profile.storageId!==profile.storageId)void clearAccountCache(previous.profile.storageId);
  try{
    if(profile.email&&profile.storageId){
      // The whole profile (with access flags) lets the next launch start without waiting for /api/profile.
      // A prompt still due is not kept, so a stale copy never shows it twice.
      localStorage.setItem(deviceProfileKey,JSON.stringify({profile:{...profile,communityApproved:profile.communityApproved||profile.admin,keyboardPromptPending:false},expires:accessExpires,full:true}));
    }else localStorage.removeItem(deviceProfileKey);
  }catch{}
}
let profile=null,usingOfflineProfile=false,startedFromSaved=false;
const profileWaitKey='atlcs:profile-wait';
if(typeof window!=='undefined') {
  let previous,wait=false;
  try{previous=JSON.parse(localStorage.getItem(deviceProfileKey));}catch{}
  // After a sign-in, sign-out or account switch, wait for the real profile once, so the previous account never shows.
  try{wait=sessionStorage.getItem(profileWaitKey)==='1';sessionStorage.removeItem(profileWaitKey);}catch{}
  if(navigator.onLine===false){
    if(previous?.expires>Date.now()){profile=previous.profile;usingOfflineProfile=true;}
  }
  else if(!wait&&previous?.full&&previous.expires>Date.now()&&previous.profile?.storageId){
    // Start with the saved profile; it is checked against /api/profile right after startup.
    profile=previous.profile;startedFromSaved=true;accessExpires=previous.expires;
  }
  else try{
    profile=await readProfile();
    rememberOfflineProfile(profile,previous);
  }catch(error){
    if((!error.status||error.status>=500)&&previous?.expires>Date.now()){profile=previous.profile;usingOfflineProfile=true;}
  }
  if(usingOfflineProfile)accessExpires=previous.expires;
  let policy,limits;
  try{policy=JSON.parse(localStorage.getItem(storagePrefix(profile)+'chat-attachment-storage'));limits=JSON.parse(localStorage.getItem(storagePrefix(profile)+'chat-attachment-limits'));}catch{}
  configureDeviceStorage(profile?.storageId,policy,usingOfflineProfile?previous?.expires:undefined,limits,usingOfflineProfile);
  if(!usingOfflineProfile&&!startedFromSaved)void saveOfflineProfile(profile);
}
export function positionAvatarPhoto(image,{x,y,zoom}) {
  // Use the same anchor for the cover crop and the extra zoom.
  image.style.objectPosition=x+'% '+y+'%';
  image.style.transformOrigin=image.style.objectPosition;
  image.style.transform='scale('+zoom/100+')';
}
export function showAvatar(target,{name='',emoji='',photo='',frame=null}={},version='',lazy=false) {
  if (!target) return;
  const initials=name.trim().split(/\s+/).slice(0,2).map(word=>[...word][0]??'').join('').toUpperCase();
  const fallback=()=>{
    if (emoji||initials) target.textContent=emoji||initials;
    else target.innerHTML=icon('profile');
  };
  if (!photo) return fallback();
  const image=document.createElement('img');
  image.alt='';
  if (frame) positionAvatarPhoto(image,frame);
  image.addEventListener('error',()=>{if (image.parentElement===target) fallback();},{once:true});
  const url=photo+(version?'?v='+encodeURIComponent(version):'');
  target.replaceChildren(image);
  const held=heldAvatar(url);
  if (held) image.src=held;
  else if (lazy&&avatarWatcher) {avatarWaiting.set(image,url);avatarWatcher.observe(image);}
  else loadAvatar(image,url);
}
// Access-checked photos are sent no-store, which Chrome takes as "download again" on every redraw.
// Pictures this page already loaded are kept in memory only (never on disk) for ten minutes;
// reopening the app or changing account starts empty.
const avatars=new Map(),avatarLoads=new Map(),avatarWaiting=new WeakMap();
const avatarWatcher=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
  for(const entry of entries){
    if(!entry.isIntersecting)continue;
    avatarWatcher.unobserve(entry.target);
    const url=avatarWaiting.get(entry.target);avatarWaiting.delete(entry.target);
    if(url&&entry.target.isConnected)loadAvatar(entry.target,url);
  }
},{rootMargin:'300px'}):null;
function heldAvatar(url){
  const entry=avatars.get(url);
  if(!entry)return null;
  if(entry.until<Date.now()){avatars.delete(url);setTimeout(()=>URL.revokeObjectURL(entry.src),60000);return null;}
  return entry.src;
}
function loadAvatar(image,url){
  if(!url.startsWith('/api/')||typeof URL.createObjectURL!=='function'){image.src=url;return;}
  let load=avatarLoads.get(url);
  if(!load){
    load=fetch(url,{credentials:'same-origin'}).then(response=>{
      if(!response.ok||!/^image\//.test(response.headers.get('Content-Type')??''))throw new Error('Photo unavailable');
      return response.blob();
    }).then(blob=>{
      const src=URL.createObjectURL(blob);
      avatars.set(url,{src,until:Date.now()+600000});
      // Oldest first; a removed picture may still be on screen, so revoke it later.
      while(avatars.size>400){const [oldest,entry]=avatars.entries().next().value;avatars.delete(oldest);setTimeout(()=>URL.revokeObjectURL(entry.src),60000);}
      return src;
    }).finally(()=>avatarLoads.delete(url));
    avatarLoads.set(url,load);
  }
  load.then(src=>{image.src=src;},()=>image.dispatchEvent(new Event('error')));
}
export function showChatAvatar(target,item,version=''){
  const key=JSON.stringify([item.name,item.photo,item.frame,version]);
  if(target.dataset.avatarKey===key)return false;
  showAvatar(target,{name:item.name,photo:item.photo,frame:item.frame},version,true);
  target.dataset.avatarKey=key;
  return true;
}
export const initialProfile=profile;
export const offlineProfileAtStartup=usingOfflineProfile;
const prefix=storagePrefix(profile);
export const deviceAccountId=profile?.email?profile.storageId:null;
let profileSnapshot=usingOfflineProfile||startedFromSaved?null:profile;
let profileCheck,accountReloading=false;
const chatDraftPrefix=prefix+'chat-draft:';
export function readChatDraft(thread) {
  if (!deviceAccountId) return {body:''};
  const key=chatDraftPrefix+thread;
  try {
    const value=localStorage.getItem(key);
    if (value!==null) {
      const draft=JSON.parse(value);
      if (typeof draft?.body==='string') return draft;
    }
  } catch {}
  try {
    const text=sessionStorage.getItem(key);
    if (text!==null) {
      const draft={body:text};
      saveChatDraft(thread,draft);
      return draft;
    }
  } catch {}
  return {body:''};
}
export function saveChatDraft(thread,draft) {
  if (!deviceAccountId) return false;
  const key=chatDraftPrefix+thread;
  try {
    if (draft.body||draft.reply||draft.recipient||draft.edit) localStorage.setItem(key,JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch {return false;}
  try {sessionStorage.removeItem(key);} catch {}
  return true;
}
export function clearSentChatDraft(thread,submitted) {
  if (JSON.stringify(readChatDraft(thread))===JSON.stringify(submitted)) saveChatDraft(thread,{body:''});
}
export async function forgetDeviceAccount(){
  try{localStorage.removeItem(deviceProfileKey);}catch{}
  await clearAccountCache(deviceAccountId);
}
const accountChangeKey='atlcs:account-changed';
export function signalAccountChange(){
  try{localStorage.setItem(accountChangeKey,crypto.randomUUID());}catch{/* Focus also checks account scope. */}
}
export function reloadAccount(){
  if(accountReloading)return;
  accountReloading=true;
  try{sessionStorage.setItem(profileWaitKey,'1');}catch{}
  profileSnapshot=null;
  window.dispatchEvent(new Event('acs-account-scope-changed'));
  const launch=new URL(location.href);
  launch.searchParams.set('acs-recovered','account');
  location.replace(launch);
}
function verifyScope(timeout){
  if(accountReloading)return Promise.resolve(null);
  if(profileCheck)return profileCheck;
  const before=profileSnapshot;
  profileCheck=readProfile(timeout).then(current=>{
    if(accountReloading)return null;
    if(storagePrefix(current)!==prefix){
      reloadAccount();
      return null;
    }
    verifyDeviceStorageAccount();
    if(startedFromSaved&&before===null){
      startedFromSaved=false;
      const access=value=>JSON.stringify([Boolean(value?.admin),Boolean(value?.staff),Boolean(value?.communityApproved||value?.admin),value?.permissions??null,value?.roles??null]);
      // Menus and tabs were drawn from the saved access; reopen when it changed (rare).
      if(access(profile)!==access(current)){rememberOfflineProfile(current);reloadAccount();return null;}
      Object.assign(profile,current);
    }
    // A save that finished during this check is newer than the requested snapshot.
    if(profileSnapshot===before){
      profileSnapshot=current;
      if(Boolean((before??initialProfile)?.staff)!==Boolean(current?.staff))window.dispatchEvent(new CustomEvent('acs-staff-access',{detail:Boolean(current?.staff)}));
      rememberOfflineProfile(current);
      void saveOfflineProfile(current);
    }
    return profileSnapshot;
  }).finally(()=>{profileCheck=null;});
  return profileCheck;
}
export function watchAccountExpiry(){
  const remaining=accessExpires-Date.now();
  if(remaining<=0)reloadAccount();
  else window.setTimeout(watchAccountExpiry,remaining);
}
export async function profileForView(){
  if(accountReloading)return null;
  if(navigator.onLine===false&&deviceAccountId){
    const cached=await readOfflineProfile();
    if(cached)return cached;
    throw new Error('Profile is unavailable offline.');
  }
  if(profileSnapshot)return profileSnapshot;
  try{return await verifyScope(15000);}
  catch(error){
    if(!error.status||error.status>=500){
      const cached=await readOfflineProfile();
      if(cached)return cached;
    }
    throw error;
  }
}
export function rememberProfileEdit(previous,fields){
  if(accountReloading)return;
  profileSnapshot={...(profileSnapshot??previous),...fields};
  verifyDeviceStorageAccount();
  rememberOfflineProfile(profileSnapshot);
  void saveOfflineProfile(profileSnapshot);
}
if(typeof window!=='undefined') {
  function checkVisibleScope(){
    if(document.hidden)return;
    if(deviceAccountId&&Date.now()>=accessExpires){reloadAccount();return;}
    if(navigator.onLine!==false)void verifyScope().catch(()=>{});
  }
  window.addEventListener('acs-confirmed-account-revoked',()=>reloadAccount());
  window.addEventListener('focus',checkVisibleScope);
  window.addEventListener('online',checkVisibleScope);
  window.addEventListener('pageshow',event=>{if(event.persisted)checkVisibleScope();});
  window.addEventListener('storage',event=>{if(event.key===accountChangeKey)reloadAccount();});
  document.addEventListener('visibilitychange',checkVisibleScope);
  // A launch from the saved profile checks it at once (readProfile waits up to 4 seconds; a failure keeps the saved copy).
  if(startedFromSaved)queueMicrotask(()=>void verifyScope(8000).catch(error=>{if(error?.status===401)reloadAccount();}));
}
export const get=(key,fallback,scope=prefix)=>{try{return JSON.parse(localStorage.getItem(scope+key))??fallback;}catch{return fallback;}};
export function put(key,value){try{localStorage.setItem(prefix+key,JSON.stringify(value));if(typeof window!=='undefined'&&preferenceKeys.includes(key))window.dispatchEvent(new Event('acs-preference-change'));return true;}catch{return false;}}
export const keyboardShortcutsEnabled=()=>get('keyboard-shortcuts',false)===true;

export function setKeyboardPreference(enabled){
  if(!put('keyboard-shortcuts',enabled)){
    notice('Device storage could not save your keyboard preference.');
    return false;
  }
  document.documentElement.toggleAttribute('data-keyboard-shortcuts',enabled);
  document.querySelectorAll('[data-keyboard-preference]').forEach(control=>{control.checked=enabled;});
  return true;
}

export function bindKeyboardPreference(input){
  input.checked=keyboardShortcutsEnabled();
  document.documentElement.toggleAttribute('data-keyboard-shortcuts',input.checked);
  input.onchange=()=>{
    if(!setKeyboardPreference(input.checked))input.checked=keyboardShortcutsEnabled();
  };
}

export function openKeyboardHelp(page){
  const dialog=document.querySelector('#keyboard-help-dialog');
  const current=dialog.querySelector('[data-current-shortcuts]');
  const others=dialog.querySelector('[data-other-shortcuts]');
  for(const section of dialog.querySelectorAll('[data-shortcuts-for]')){
    (section.dataset.shortcutsFor.split(' ').includes(page)?current:others).append(section);
  }
  others.open=false;
  showDialog(dialog);
  dialog.scrollTop=0;
}

export function localStorageEntries(match,scope=prefix){
  const entries=[];
  try{
    for(let index=0;index<localStorage.length;index++){
      const key=localStorage.key(index);
      if(key?.startsWith(scope+match)){
        const name=key.slice(scope.length);
        const value=get(name,null,scope);
        if(value!==null)entries.push([name,value]);
      }
    }
  }catch{}
  return entries;
}
export function clearDeviceData(){
  for (const storage of [globalThis.localStorage,globalThis.sessionStorage].filter(Boolean)) {
    for(let i=storage.length-1;i>=0;i--){
      const key=storage.key(i);
      if(key?.startsWith(prefix))storage.removeItem(key);
    }
  }
}
export function legacyPreferences(){const out={};for(const k of preferenceKeys){try{const v=localStorage.getItem('atlcs:'+k);if(v!==null)out[k]=JSON.parse(v);}catch{}}return out;}
export function importLegacyPreferences(){let copied=0;for(const [k,v] of Object.entries(legacyPreferences())){if(get(k,null)===null&&put(k,v))copied++;}return copied;}
export function localDateKey(date=new Date()){
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
const recordingDateFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'});
export function recordingDateLabel(value) {
  if (!value) return '';
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.getTime())?recordingDateFormat.format(date):'';
}
export const time = (seconds = 0) => {
  const n = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(n/3600);
  const minutes = Math.floor(n/60)%60;
  return (hours ? hours+':'+String(minutes).padStart(2,'0') : minutes)+':'+String(n%60).padStart(2,'0');
};
export const youtubeMark = '<svg class="youtube-mark" viewBox="0 0 24 18" role="img" aria-label="YouTube"><title>YouTube</title><rect width="24" height="18" rx="4" fill="#e62117"/><path d="m10 5 6 4-6 4z" fill="#fff"/></svg>';
export const heading = (title, subtitle = '', eyebrow = '', {youtube=false}={}) => '<div class="page-heading">'+(eyebrow?'<p class="eyebrow">'+esc(eyebrow)+'</p>':'')+'<h1>'+esc(title)+(youtube?youtubeMark:'')+'</h1>'+(subtitle?'<p class="muted">'+esc(subtitle)+'</p>':'')+'</div>';
export const empty = (message, link='') => '<div class="empty"><p>'+esc(message)+'</p>'+link+'</div>';
export const linkButton = (title, href, style='outline', glyph) => '<a class="button '+style+'" href="'+esc(href)+'">'+(glyph?icon(glyph):'')+esc(title)+'</a>';
export const row = ({title, copy, href, art, glyph = 'link', end, progress, disabled, youtube, action, searchPhrase}) => {
  const contents=(art?'<img class="thumb" src="'+esc(art)+'" loading="lazy" alt="">':'<span class="row-icon">'+icon(glyph)+'</span>')+'<div><h3>'+esc(title)+(youtube?youtubeMark:'')+'</h3>'+(copy?'<p class="muted">'+esc(copy)+'</p>':'')+(progress?'<div class="progress" aria-hidden="true"><span style="width:'+Math.min(100,Math.max(0,progress))+'%"></span></div>':'')+'</div><span class="end">'+(end?esc(end):href?icon('next'):'')+'</span>';
  const main=href&&!disabled?'<a class="list-row" href="'+esc(href)+'"'+(searchPhrase?' data-search-phrase="'+esc(searchPhrase)+'"':'')+'>'+contents+'</a>':'<div class="list-row">'+contents+'</div>';
  return action?'<div class="row-with-action">'+main+action+'</div>':main;
};
let noticeTimer;
export function notice(message,{undo}={}) {
  const el=document.querySelector('#notice');
  el.textContent=message;
  if(typeof undo==='function'){
    const button=document.createElement('button');
    button.type='button';button.className='button text-button';button.textContent='Undo';
    button.onclick=()=>{el.hidden=true;undo();};
    el.append(' ',button);
  }
  el.hidden=false;
  clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>{el.hidden=true;},undo?8000:4000);
}

async function loadShareChats(dialog,url,title){
  const shared=namedChatLink(title||'',url,location.origin)||url;
  const section=dialog.querySelector('[data-share-chats]');
  const status=section.querySelector('[role=status]');
  const list=section.querySelector('ul');
  const results=await Promise.allSettled([api('direct-messages?share=1'),api('groups?chat=1')]);
  if(!dialog.open)return;
  const [direct,groups]=results.map(result=>result.value);
  const chats=[
    ...(direct?.conversations??[]).map(chat=>({...chat,kind:'Direct message',thread:'direct-messages/'+chat.id,
      route:'#direct-message/'+encodeURIComponent(chat.id),activity:chat.created})),
    ...(groups?.groups??[]).filter(chat=>chat.joined).map(chat=>({name:chat.title,photo:chat.picture,kind:'Group chat',
      thread:'groups/'+chat.id,route:'#messages/'+encodeURIComponent(chat.id),activity:chat.chatActivity??0}))
  ].sort((a,b)=>b.activity-a.activity).slice(0,8);
  list.hidden=!chats.length;
  const unavailable=results.some(result=>result.status==='rejected');
  status.textContent=unavailable?(chats.length?'Some conversations could not load.':'Recent conversations could not load.'):
    chats.length?'':'No recent conversations.';
  for(const chat of chats){
    const item=document.createElement('li');
    item.innerHTML=`<a class="messages-item" data-open-chat-draft>
      <span class="messages-item-icon direct-avatar" aria-hidden="true"></span>
      <span class="messages-item-label"><strong></strong><span>${chat.kind}</span></span>
      <span class="messages-next">${icon('next')}</span></a>`;
    const link=item.querySelector('a');
    link.href=chat.route;
    item.querySelector('strong').textContent=chat.name;
    showChatAvatar(item.querySelector('.direct-avatar'),chat);
    link.onclick=event=>{
      if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey){event.preventDefault();return;}
      const draft=readChatDraft(chat.thread);
      const separator=draft.body&&!draft.body.endsWith('\n')?'\n':'';
      const body=draft.body.split('\n').some(line=>line===shared||line===url)?draft.body:draft.body+separator+shared;
      if(body.length>1000||!saveChatDraft(chat.thread,{...draft,body})){
        event.preventDefault();
        status.textContent=body.length>1000?'This draft is too long to add the link. Open the chat to shorten it.':'The chat draft could not be saved.';
        return;
      }
      dialog.close();
    };
    list.append(item);
  }
}

export function openShareLink(route,title,opener,text){
  const url=itemURL(route,location.origin);
  if(!url||document.querySelector('[data-link-dialog][open]'))return;
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog';
  dialog.dataset.linkDialog='';
  dialog.setAttribute('aria-label','Share link');
  const showChats=deviceAccountId&&(initialProfile.communityApproved||initialProfile.admin);
  dialog.innerHTML=`<form class="stack" method="dialog">
    <div class="section-head"><h2>Share link</h2>${iconButton('x','Close',{type:'submit',attributes:'autofocus'})}</div>
    ${showChats?`<section class="stack" data-share-chats aria-label="Recent conversations">
      <h3>Recent conversations</h3><ul class="messages-list" hidden></ul><p role="status">Loading conversations…</p></section>`:''}
    <label class="field">Link<input type="url" readonly></label>
    <p role="status" data-share-status hidden></p><div class="form-actions">
    ${navigator.share?'<button type="button" class="button outline" data-native-share>Share on device…</button>':''}
    <button type="button" class="button primary" data-copy-link>Copy link</button></div></form>`;
  const input=dialog.querySelector('input');
  const status=dialog.querySelector('[data-share-status]');
  input.value=url;
  dialog.querySelector('[data-copy-link]').onclick=async()=>{
    try{
      await navigator.clipboard.writeText(url);
      if(dialog.open)dialog.close();
      notice('Link copied.');
    }catch{
      input.focus();input.select();
      status.textContent='Copy the selected link.';
      status.hidden=false;
    }
  };
  const native=dialog.querySelector('[data-native-share]');
  if(native)native.onclick=async()=>{
    try{await navigator.share({title,url,...(text?{text}:{})});if(dialog.open)dialog.close();}
    catch(error){if(error.name!=='AbortError'){status.textContent='Use Copy link to share this item.';status.hidden=false;}}
  };
  dialog.addEventListener('close',()=>{dialog.remove();if(opener?.isConnected)opener.focus({preventScroll:true});},{once:true});
  document.body.append(dialog);
  showDialog(dialog);
  if(showChats)void loadShareChats(dialog,url,title);
}

// Let the browser handle ordinary Tab navigation (including radio groups,
// native media controls and embedded players). Only redirect at the edges,
// before sequential focus can leave ACS for the browser/window chrome.
const tabFocusCycles=new WeakMap();
export function keepTabFocus(root){
  tabFocusCycles.get(root)?.();
  const guard=()=>{
    const node=document.createElement('span');
    node.className='tab-focus-guard';
    node.tabIndex=0;
    node.setAttribute('aria-hidden','true');
    return node;
  };
  const start=guard(),end=guard();
  function wrap(backward){
    const items=[...root.querySelectorAll('a[href],area[href],button,input,select,textarea,summary,iframe,audio[controls],video[controls],[contenteditable],[tabindex]')]
      .filter(item=>item!==start&&item!==end&&!item.classList.contains('tab-focus-guard')&&
        (item.tabIndex>=0||item.matches('summary:not([tabindex]),[contenteditable]:not([contenteditable="false"]):not([tabindex])'))&&
        !item.matches(':disabled,input[type="hidden"]')&&
        !item.closest('[hidden],[inert],dialog:not([open])')&&
        item.getClientRects().length&&getComputedStyle(item).visibility==='visible')
      .sort((a,b)=>(a.tabIndex>0?a.tabIndex:Infinity)-(b.tabIndex>0?b.tabIndex:Infinity));
    if(backward)items.reverse();
    for(const item of items){
      // Jump to the selected radio, just as native sequential focus would.
      const target=item.matches('input[type="radio"][name]')?
        items.find(other=>other.matches('input[type="radio"]:checked')&&other.name===item.name&&other.form===item.form)??item:item;
      target.focus();
      if(document.activeElement===target)return;
    }
    if(root instanceof HTMLDialogElement)root.focus();
  }
  start.addEventListener('focus',()=>wrap(true));
  end.addEventListener('focus',()=>wrap(false));
  // With no focused control, the first Tab should enter at the beginning
  // (rather than hitting the leading guard and jumping to the end).
  function enter(event){
    if(event.target!==root||event.key!=='Tab'||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey)return;
    event.preventDefault();
    wrap(event.shiftKey);
  }
  root.addEventListener('keydown',enter);
  function place(){
    if(root.firstChild!==start)root.prepend(start);
    if(root.lastChild!==end)root.append(end);
  }
  place();
  // Some dialogs replace their contents while open (e.g. message reactions).
  // Keep the guards at the edges without touching the feature's controls.
  const observer=new MutationObserver(place);
  observer.observe(root,{childList:true});
  function stop(){
    observer.disconnect();root.removeEventListener('keydown',enter);start.remove();end.remove();
    if(tabFocusCycles.get(root)===stop)tabFocusCycles.delete(root);
  }
  tabFocusCycles.set(root,stop);
  return stop;
}

// All modal entry points use the browser top layer and share a conservative
// focus-restoration fallback. Feature-specific close handlers still own drafts,
// cleanup, and intentional focus transfers.
import {trackUsage} from './app-usage.js';
const measuredDialogs=['seven-minutes','photo-viewer','pdf-dialog','song-fullscreen','chord-chart-dialog','bible-fullscreen','reading-plan-editor','verse-dialog'];
export function showDialog(dialog){
  if(!dialog||dialog.open)return;
  // A close event can still be pending when a reusable dialog reopens.
  tabFocusCycles.get(dialog)?.();
  const opener=globalThis.document?.activeElement;
  if(opener?.focus)dialog.addEventListener('close',()=>{
    queueMicrotask(()=>{
      if(dialog.open||!opener?.isConnected||opener.closest?.('[hidden],[inert]'))return;
      const active=document.activeElement;
      if(active===document.body||!active?.isConnected||dialog.contains(active))
        opener.focus({preventScroll:true});
    });
  },{once:true});
  dialog.showModal();
  trackUsage(['search-dialog','keyboard-help-dialog'].includes(dialog.id)?dialog.id:measuredDialogs.find(name=>dialog.classList?.contains?.(name)));
  if(dialog.ownerDocument){
    const stop=keepTabFocus(dialog);
    dialog.addEventListener('close',stop,{once:true});
  }
}

function actionDialog(message,{label='Confirm',danger=false,inputLabel,inputType='text',expected,maxLength=250,restore=document.activeElement}={}) {
  if(document.querySelector('dialog[data-action-dialog][open]'))return Promise.resolve(null);
  const dialog=document.createElement('dialog');
  dialog.dataset.actionDialog='';
  dialog.className='action-dialog';
  dialog.setAttribute('aria-labelledby','action-dialog-description');
  dialog.innerHTML=`<form method="dialog" class="stack">
    <p id="action-dialog-description"></p>
    ${inputLabel?'<label class="field"><span></span><input name="response" required></label>':''}
    <div class="form-actions">${iconButton('x','Cancel',{attributes:'data-cancel'})}
    <button type="submit" class="button primary${danger?' danger':''}"></button></div></form>`;
  dialog.querySelector('p').textContent=message;
  const form=dialog.querySelector('form');
  const input=form.elements.response;
  const submit=form.querySelector('[type=submit]');
  submit.textContent=label;
  if(input){
    input.closest('label').querySelector('span').textContent=inputLabel;
    input.maxLength=maxLength;
    if(inputType==='password'){input.type='password';input.autocomplete='current-password';input.spellcheck=false;}
    if(inputType==='email'){input.type='email';input.autocomplete='email';input.spellcheck=false;}
    if(expected){
      submit.disabled=true;
      input.addEventListener('input',()=>{submit.disabled=input.value!==expected;});
    }
  }
  const cancel=dialog.querySelector('[data-cancel]');
  // Native showModal may scroll a password field into view before the
  // keyboard viewport is known. Focus a non-editable control first, then
  // explicitly focus the input without scrolling in the same user gesture.
  cancel.autofocus=true;
  document.body.append(dialog);
  return new Promise(resolve=>{
    function finish(answer) {
      if (!dialog.isConnected) return;
      if (dialog.open) dialog.close();
      dialog.remove();
      if(restore?.isConnected)restore.focus({preventScroll:true});
      resolve(answer);
    }
    form.addEventListener('submit',event=>{
      event.preventDefault();
      if(expected&&input.value!==expected)return;
      finish(input?input.value:true);
    });
    cancel.addEventListener('click',()=>finish(null));
    dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});
    dialog.addEventListener('close',()=>finish(null),{once:true});
    showDialog(dialog);
    (input||cancel).focus({preventScroll:true});
  });
}

export async function confirmAction(message,options) {
  return (await actionDialog(message,options))===true;
}
export function promptAction(message,options) {
  return actionDialog(message,options);
}
