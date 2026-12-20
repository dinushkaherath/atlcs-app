import {bindPersonalActions} from './features/personal-library.js';
import {createSearch} from './features/search.js';
import {syncPreferences,startSync} from './preference-sync.js';
import {migrateReadingStorage,offerGuestReadingImport} from './features/reading-storage.js';
import {startContentSync} from './account-content.js';
import {api,readNotificationsAt,workRunning} from './api.js';
import {profileForView,setKeyboardPreference,bindKeyboardPreference,keyboardShortcutsEnabled,openKeyboardHelp,showDialog,keepTabFocus,addFieldClear,get,put,icon,showAvatar,initialProfile,offlineProfileAtStartup,empty,linkButton,confirmAction,openShareLink,notice} from './ui.js';
import {canonicalGlimmerRoute,itemRoute} from './item-links.js';
import {internalTeamPart} from './team-routes.js';
import {createPlayer} from './player.js';
import {youtubeId} from './youtube.js';
import {createCatalog,glimmerAuthorOrder,glimmerPlayback,glimmerPlaybackWithAuthor,updateGlimmerLinks} from './features/catalog.js';
import {createMediaViews} from './features/media.js';
import {collectionLink} from './features/components.js';
import {recordLaunch,startUsage,trackPage} from './app-usage.js';
import {pages,navigation,primaryTab,itemDirection,focusDirectionalItem} from './features/navigation.js';
import {renderRoute,isCommunityPage,renderCommunityGate,staffSectionLabel} from './features/routes.js';
import {startOfflineLibrary} from './features/offline-library.js';
import {startAppUpdates,checkForUpdateWithStatus} from './features/updates.js';
import {applyAppTextSize,applyHandedness} from './features/theme.js';
import {clearInputProtection,hasUnsavedInput} from './features/forms.js';
import {startMorningRevival} from './features/morning-revival.js';

keepTabFocus(document.body);
applyAppTextSize();
applyHandedness();
bindPersonalActions();
if(!offlineProfileAtStartup)await syncPreferences({startup:true});
document.documentElement.dataset.theme=get('theme','system');
startSync();
migrateReadingStorage();
const logoLinks=[...document.querySelectorAll('.logo-link')];
const store=createCatalog({includeGlimmers:Boolean(initialProfile?.email),onChange:()=>{updateGlimmerLinks(logoLinks,store);scheduleGlimmerExpiry();}});
const {collections,curatedCollections,streams,mediaFor}=store;
const mediaDetails=new Set(['series','collections','collection']);
let mediaRequest,glimmerExpiryTimer;
const main=document.querySelector('#main');
const pageScroll=document.querySelector('#page-scroll');
const viewRoot=document.querySelector('#view');
const retainedTabs=new Set(['bible','songs','admin']);
const panels=new Map();
const scrollPositions=new Map();
const panelKey=path=>path?.startsWith('admin/')?'admin':path;
let view;
startUsage();
let route;
let mountedPanel;
const after=document.querySelector('#view-after');
const dialog=document.querySelector('#search-dialog');
const input=document.querySelector('#hub-search');
addFieldClear(input);
let current='home';
let singRoute='songs';

document.querySelectorAll('[data-icon]').forEach(el=>{el.innerHTML=icon(el.dataset.icon);});
const messageLink=document.querySelector('.header-messages');
let morningRevivalActive=false;
// Poll only while visible; push and successful read events bypass the interval.
const UNREAD_POLL_MS=30000; // push/read events bypass this; 10s polling was a request every navigation-scale interval
let unreadRequest,unreadChecked=0,unreadAgain=false,unreadGeneration=0,unreadInterval=UNREAD_POLL_MS,unreadSample;
const messageBadge=document.createElement('span');
messageBadge.className='header-unread';messageBadge.hidden=true;
messageLink.append(messageBadge);
const announcementLink=document.querySelector('.header-announcements');
const announcementBadge=document.createElement('span');
announcementBadge.className='header-unread';announcementBadge.hidden=true;
announcementLink.append(announcementBadge);
let deviceBadgeCount;
function syncDeviceBadge(total) {
  if (!Number.isSafeInteger(total)||total<0||typeof navigator.setAppBadge!=='function'||deviceBadgeCount===total)return;
  deviceBadgeCount=total;
  Promise.resolve().then(()=>total===0&&typeof navigator.clearAppBadge==='function'?navigator.clearAppBadge():navigator.setAppBadge(total)).catch(()=>{if(deviceBadgeCount===total)deviceBadgeCount=undefined;});
}
function refreshMessageBadge(force=false,changed=false) {
  if(changed)unreadGeneration++;
  if (morningRevivalActive||document.hidden||navigator.onLine===false) return;
  if(unreadRequest){unreadAgain||=changed;return;}
  if(!force&&Date.now()-unreadChecked<unreadInterval)return;
  unreadChecked=Date.now();
  const generation=unreadGeneration;
  unreadRequest=api('notification-unread').then(({total,announcements=0,notifications=announcements,deviceTotal=total+notifications})=>{
    if(generation!==unreadGeneration)return;
    const sample=total+':'+notifications;
    unreadInterval=sample===unreadSample?Math.min(60000,unreadInterval+UNREAD_POLL_MS):UNREAD_POLL_MS;
    unreadSample=sample;
    if(!morningRevivalActive)syncDeviceBadge(deviceTotal);
    announcementBadge.hidden=!notifications;announcementBadge.textContent=notifications>99?'99+':String(notifications);
    announcementLink.setAttribute('aria-label',notifications?'Notifications, '+notifications+' unread':'Notifications');
    messageBadge.hidden=!total;messageBadge.textContent=total>99?'99+':String(total);
    messageLink.setAttribute('aria-label',total?'Messages, '+total+' unread':'Messages');
  }).catch(error=>{
    if(generation!==unreadGeneration)return;
    unreadInterval=Math.min(120000,unreadInterval*2);
    if ([401,403].includes(error.status)) {unreadInterval=120000;unreadSample=undefined;syncDeviceBadge(0);announcementBadge.hidden=true;announcementLink.setAttribute('aria-label','Notifications');messageBadge.hidden=true;messageLink.setAttribute('aria-label','Messages');}
  }).finally(()=>{unreadRequest=null;if(unreadAgain){unreadAgain=false;refreshMessageBadge(true);}});
}
window.addEventListener('acs-messages-read',()=>refreshMessageBadge(true,true));
window.addEventListener('acs-announcements-read',()=>refreshMessageBadge(true,true));
window.addEventListener('online',()=>refreshMessageBadge(true,true));
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshMessageBadge(true);});
window.addEventListener('focus',()=>refreshMessageBadge(true));
window.addEventListener('pageshow',event=>{if(event.persisted)refreshMessageBadge(true,true);});
navigator.serviceWorker?.addEventListener('message',event=>{
  if(['acs-messages-changed','acs-announcements-changed','acs-notifications-changed'].includes(event.data?.type)){deviceBadgeCount=undefined;refreshMessageBadge(true,true);}
});
setInterval(()=>refreshMessageBadge(),UNREAD_POLL_MS);
showAvatar(document.querySelector('.profile-link'),initialProfile??{});
const player=createPlayer(streams,updatePlaybackLists);
const media=createMediaViews(store,player);
const setActiveTab=navigation('#mobile-nav',initialProfile?.staff);
function updateSlot(value,selector,render) {
  const slot=value?.querySelector(selector);
  if(!slot)return;
  const markup=render();
  if (slot.innerHTML!==markup) slot.innerHTML=markup;
}
function updatePlaybackLists() {
  if(current==='home')updateSlot(view,'[data-home-playback]',media.homePlayback);
  if(current==='media'){
    updateSlot(view,'[data-media-playback]',media.mediaPlayback);
    updateSlot(view,'[data-media-favorites]',media.mediaFavorites);
  }
  if(current==='history')updateSlot(view,'[data-history-list]',media.historyList);
  if (current==='profile') media.updateContinue(view);
  if (mediaDetails.has(current))media.updateSeriesRows(view,current,route.split('/').slice(1).join('/'));
}
const search=createSearch({dialog,input,target:document.querySelector('#hub-results'),refreshLocalItems:()=>loadMedia({full:true}),localItems:()=>[
  ...[...curatedCollections,...collections].map(c=>({title:c.title,copy:c.subtitle,href:collectionLink(c),glyph:'folder'})),
  ...streams.map(i=>({title:i.title,copy:i.subtitle,href:i.community?'#glimmers/'+i.id:'#play/'+i.id,glyph:'play',youtube:Boolean(youtubeId(i.video))})),
  ...pages.map(([id,title,glyph])=>({title,href:'#'+id,glyph}))
]});
function keyboardShortcutTargetIsEditable(target){
  return target instanceof Element&&Boolean(target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'));
}
function focusCurrentTabField(){
  if(!view||view.hidden)return false;
  const fields=[...view.querySelectorAll('input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]),textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')]
    .filter(field=>!field.disabled&&!field.readOnly&&field.getClientRects().length>0);
  const localSearch=current==='admin'&&fields.find(field=>field.closest('.admin-workspace-page')&&field.matches('input[type="search"],[role="search"] input'));
  const searchField=localSearch||fields.find(field=>field.matches('input[type="search"],[role="search"] input'));
  const field=searchField??fields[0];
  if(!field)return false;
  field.focus();
  return true;
}
let keyboardPrefixTimer;
let keyboardPrefix='';
function resetKeyboardPrefix(){clearTimeout(keyboardPrefixTimer);keyboardPrefix='';}
function scrollPageTo(position){
  pageScroll.scrollTo({top:position,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}
function focusNearbyVerse(direction){
  if(!view||view.hidden)return false;
  const verses=[...view.querySelectorAll('#verses [data-verse-number]')].filter(verse=>verse.getClientRects().length>0);
  if(!verses.length)return false;
  const currentIndex=verses.indexOf(document.activeElement);
  const initialVerse=verses.find(verse=>verse.classList.contains('verse-selected'))??verses[0];
  const next=direction==='first'?verses[0]:direction==='last'?verses.at(-1):
    currentIndex<0?initialVerse:verses[Math.max(0,Math.min(verses.length-1,currentIndex+(['down','right'].includes(direction)?1:-1)))];
  next.focus({preventScroll:true});
  next.scrollIntoView({block:'nearest'});
  return true;
}
function focusAdminSectionNavigation(){
  const button=view?.querySelector('.admin-nav-button[aria-current="true"]');
  if(!button||view.hidden)return false;
  if(!button.getClientRects().length)view.querySelector('.admin-workspace')?.dispatchEvent(new Event('acs-admin-navigation'));
  button.focus();
  return true;
}
async function openAdminShortcut(){
  if(current==='admin'&&focusAdminSectionNavigation())return;
  await navigate({destination:'#admin',focus:true,waitForRender:true});
  if(current==='admin'&&(document.activeElement===main||document.activeElement===document.body))focusAdminSectionNavigation();
}
function runGoToShortcut(key){
  if(key==='a'){void openAdminShortcut();return true;}
  if(key==='t'&&current==='admin'){
    const jump=view?.querySelector('[data-admin-command]');
    if(!jump)return false;
    jump.click();
    return true;
  }
  const destinations={h:'#home',e:'#media',r:'#bible',s:'#songs',m:'#more',n:'#notifications',i:'#messages',p:'#profile'};
  if(key==='g'){scrollPageTo(0);return true;}
  if(destinations[key]){
    const destination=destinations[key]==='#songs'?'#'+singRoute:destinations[key];
    void navigate({destination,focus:true});
    return true;
  }
  return false;
}
document.addEventListener('keydown',event=>{
  if(!keyboardShortcutsEnabled()||event.defaultPrevented||event.isComposing||event.altKey)return;
  if((event.metaKey||event.ctrlKey)&&!event.shiftKey&&event.key.toLowerCase()==='u'){
    event.preventDefault();
    resetKeyboardPrefix();
    if(!event.repeat)void checkForUpdateWithStatus(notice);
    return;
  }
  if(current==='admin'&&(event.metaKey||event.ctrlKey)&&!event.shiftKey&&event.key.toLowerCase()==='k'&&!document.querySelector('dialog[open]')){
    const workspace=view?.querySelector('.admin-workspace');if(workspace){event.preventDefault();workspace.dispatchEvent(new Event('acs-admin-command'));return;}
  }
  const openDialog=document.querySelector('dialog[open]');
  if(openDialog&&openDialog!==dialog)return;
  const target=event.target;
  const searchShortcut=(event.metaKey||event.ctrlKey)&&!event.shiftKey&&event.key.toLowerCase()==='f';
  // Single-line fields (page search boxes) have no find of their own, so Cmd/Ctrl+F opens app search there too;
  // multi-line text and rich editors keep the browser's find.
  if(searchShortcut&&(!keyboardShortcutTargetIsEditable(target)||target instanceof HTMLInputElement)){
    event.preventDefault();
    search.open();
    return;
  }
  if(openDialog===dialog)return;
  if(event.metaKey||event.ctrlKey||keyboardShortcutTargetIsEditable(target))return;
  if(keyboardPrefix){
    const prefix=keyboardPrefix;
    resetKeyboardPrefix();
    if(prefix==='g'&&runGoToShortcut(event.key)){event.preventDefault();return;}
  }
  if(!event.shiftKey&&/^[1-5]$/.test(event.key)){
    const tab=document.querySelector('#mobile-nav [aria-keyshortcuts="'+event.key+'"]:not([inert], [inert] *)');
    if(tab){
      event.preventDefault();
      if(!event.repeat)void navigate({destination:tab.getAttribute('href'),focus:true});
      return;
    }
  }
  if(!event.shiftKey&&event.key==='6'){
    event.preventDefault();
    if(!event.repeat){
      const toggle=document.querySelector('#mobile-nav [data-tab=staff][aria-expanded]');
      if(toggle)toggle.click();
      else void navigate({destination:'#team/today',focus:true});
    }
    return;
  }
  if(!event.shiftKey&&/^[7-90]$/.test(event.key)){
    const selector={'7':'.logo-link','8':'.header-announcements','9':'.header-messages','0':'.profile-link'}[event.key];
    const control=document.querySelector(selector);
    if(control){
      event.preventDefault();
      if(!event.repeat)control.click();
      return;
    }
  }
  if(event.key==='?'){
    event.preventDefault();
    const page=document.body.dataset.page;
    openKeyboardHelp(primaryTab(page)==='media'?'media':page);
    return;
  }
  if(current==='songs'&&view&&!view.hidden){
    const selectors={' ':'[data-song-fullscreen]',s:'[data-share-route]',f:'[data-favorite]',c:'[data-song-chords]',i:'[data-song-instrument]','+':'[data-transpose-up]','=':'[data-transpose-up]','-':'[data-transpose-down]'};
    const selector=Object.hasOwn(selectors,event.key)?selectors[event.key]:null;
    const button=selector&&view.querySelector(selector);
    if(button&&button.getClientRects().length){
      event.preventDefault();
      if(!button.disabled&&(!event.repeat||['+','=','-'].includes(event.key)))button.click();
      return;
    }
  }
  if(current==='bible'&&view&&!view.hidden&&event.key===' '&&!target.closest?.('button,a')){
    const button=view.querySelector('[data-bible-fullscreen]');
    if(button&&!button.disabled){
      event.preventDefault();
      if(!event.repeat)button.click();
      return;
    }
  }
  if(current==='bible'&&view&&!view.hidden&&((!event.shiftKey&&'pcinmyvtr'.includes(event.key)&&event.key.length===1)||(event.shiftKey&&event.key.toLowerCase()==='r'))){
    const command=new CustomEvent('bible-action-key',{cancelable:true,detail:{key:event.key.toLowerCase(),shift:event.shiftKey,repeat:event.repeat}});
    if(!view.dispatchEvent(command)){event.preventDefault();return;}
  }
  if(current==='staff'&&!event.shiftKey&&/^[a-z]$/.test(event.key)){
    const layout=view?.querySelector('.staff-today-layout');
    const focusedRow=target.closest?.('[data-today-entry]');
    const hoveredRow=layout&&matchMedia('(any-hover: hover)').matches&&layout.querySelector('[data-today-entry]:hover');
    // Keyboard focus wins over a pointer parked on another activity.
    const row=(target.matches?.(':focus-visible')&&focusedRow)||hoveredRow||focusedRow;
    const tab=!row&&document.querySelector(`.staff-list-tabs:not([inert]) [aria-keyshortcuts="${event.key.toUpperCase()}"]`);
    if(tab){
      event.preventDefault();
      if(!event.repeat&&!tab.hasAttribute('aria-current'))void navigate({destination:tab.getAttribute('href'),focus:true});
      return;
    }
    const status={a:'absent',t:'tardy',d:'done'}[event.key];
    const button=status&&row?.querySelector(`[data-act=today-status][data-value="${status}"]:enabled:not([aria-disabled="true"])`);
    if(button&&layout?.contains(button)){
      event.preventDefault();
      if(!event.repeat)button.click();
      return;
    }
  }
  const itemMove=itemDirection(event.shiftKey&&event.key.length===1?event.key.toLowerCase():event.key);
  if(current==='bible'&&view&&!view.hidden&&(event.key==='Escape'||event.shiftKey&&itemMove)){
    const command=new CustomEvent('bible-selection-key',{cancelable:true,detail:{key:event.key,direction:itemMove}});
    if(!view.dispatchEvent(command)){event.preventDefault();return;}
  }
  if(itemMove&&!event.shiftKey){
    // Native media, interactive chat logs and the Glimmer viewer own their arrows.
    if(target instanceof Element&&target.closest('audio,video,[role="slider"],[role="spinbutton"],[role="combobox"],[role="menu"],[role="tablist"],[role="log"]'))return;
    if(document.body.dataset.page==='glimmers')return;
    const nav=target instanceof Element&&target.closest('#mobile-nav');
    if(current==='staff'&&view?.querySelector('.staff-today-layout')){
      if(itemMove==='down'&&target.closest?.('[data-act=today-create-appointment]')){
        const done=target.closest('.staff-today-next')?.querySelector('[data-act=today-status][data-value=done]:enabled');
        if(done){
          event.preventDefault();
          done.focus();
          return;
        }
      }
      if(event.key==='h'||event.key==='l'){
        if(focusDirectionalItem(nav||view,event.key==='h'?'left':'right'))event.preventDefault();
        return;
      }
    }
    const edge=itemMove==='first'||itemMove==='last';
    if(current==='bible'&&(!nav||edge||event.key==='j'||event.key==='k')&&focusNearbyVerse(itemMove)){
      event.preventDefault();
      return;
    }
    if(current==='admin'&&!nav){
      const section=view?.querySelector('.admin-workspace-page:not([hidden])');
      if(section){
        if(!section.contains(target)){
          if(focusAdminSectionNavigation())event.preventDefault();
        }else if(focusDirectionalItem(section,itemMove,{
          ordered:event.key==='j'||event.key==='k',
          selector:'button,a[href],summary,[role="button"]',preferPrimary:false
        }))event.preventDefault();
        return;
      }
    }
    const mediaSequence=primaryTab(current)==='media'&&(event.key==='j'||event.key==='k');
    if(focusDirectionalItem(mediaSequence||edge?view:nav||view,itemMove,{ordered:mediaSequence}))event.preventDefault();
    return;
  }
  if(event.key==='G'){
    event.preventDefault();
    scrollPageTo(pageScroll.scrollHeight);
    return;
  }
  if(event.key==='g'){
    event.preventDefault();
    keyboardPrefix='g';
    keyboardPrefixTimer=setTimeout(resetKeyboardPrefix,900);
    return;
  }
  if(event.key==='/'){
    event.preventDefault();
    if(current==='bible'){
      const button=view?.querySelector('[data-bible-search]');
      if(!event.repeat&&button&&!button.disabled)button.click();
      return;
    }
    if(!focusCurrentTabField())search.open();
    return;
  }
  if(event.key!=='`'&&event.key!=='~')return;
  const tabs=[...document.querySelectorAll('#mobile-nav [data-tab]')];
  if(!tabs.length)return;
  event.preventDefault();
  const active=primaryTab(current);
  const index=tabs.findIndex(tab=>tab.dataset.tab===active);
  const direction=event.shiftKey||event.key==='~'?-1:1;
  const next=tabs[(index+direction+tabs.length)%tabs.length];
  const destination=next.getAttribute('href');
  void navigate({destination,focus:true});
});
function renderPage(part='',item=null,openChatDraft=false){
  const playback=current==='glimmers'?window.history.state:null;
  return renderRoute(current,view,part,item,{store,media,player,after,main,loadMedia,navigate,openChatDraft,glimmerIds:playback?.glimmerIds,glimmerAuthors:playback?.glimmerAuthors});
}
function restorePageScroll(panel,position){
  pageScroll.scrollTo(0,position);
  if(pageScroll.scrollTop+1>=position)return;
  // A page restored by Back can still be waiting for its first data render.
  const listeners=new AbortController();
  const observer=new ResizeObserver(()=>{
    pageScroll.scrollTo(0,position);
    if(pageScroll.scrollTop+1>=position)done();
  });
  const timeout=setTimeout(done,3000);
  function done(){
    listeners.abort();
    observer.disconnect();
    clearTimeout(timeout);
  }
  observer.observe(panel);
  panel.addEventListener('panelhide',done,{signal:listeners.signal});
  for(const event of ['pointerdown','wheel','touchstart','keydown']){
    window.addEventListener(event,done,{capture:true,passive:true,signal:listeners.signal});
  }
}
function requestedRoute(hash=location.hash) {
  hash=canonicalGlimmerRoute(itemRoute(hash)??hash);
  const [page,...parts]=hash.slice(1).split('/');
  const part=parts.join('/');
  // #team addresses use the names shown in the app; the staff pages keep their own section names.
  if(page==='team')return {next:'staff',part:internalTeamPart(part),key:'team'+(part?'/'+part:'')};
  const next=page==='together'?'more':page||'home';
  return {next,part,key:next+(part?'/'+part:'')};
}
function restoreCurrentRoute() {
  if (requestedRoute().key!==route) window.history.pushState(null,'','#'+route);
}
let navigationPending=false;
let chatEntrance;
function cancelChatEntrance(){
  if(!chatEntrance)return;
  const {previous,panel,timer}=chatEntrance;
  clearTimeout(timer);
  previous.remove();
  if(panel){
    delete panel.dataset.chatEnterPending;
    panel.classList.remove('chat-entering');
    panel.inert=false;
  }
  chatEntrance=undefined;
}
function revealChatEntrance(panel){
  if(chatEntrance?.panel!==panel)return;
  delete panel.dataset.chatEnterPending;
  panel.inert=false;
  panel.dispatchEvent(new Event('chatentered'));
  if(!panel.querySelector('.direct-thread')||matchMedia('(prefers-reduced-motion: reduce)').matches){
    cancelChatEntrance();
    return;
  }
  panel.classList.add('chat-entering');
  chatEntrance.timer=setTimeout(cancelChatEntrance,280);
}
// Keep the last painted content in place while a short route load settles.
// The outgoing panel is hidden to feature code and inaccessible to input.
let routeCover;
function releaseRouteCover(){
  if(!routeCover)return;
  const {cover,panel,key,timer}=routeCover;
  routeCover=null;
  clearTimeout(timer);
  if(panels.get(key)===panel)viewRoot.append(panel);
  cover.remove();
}
function coverRoute(panel,key,rect,bounds){
  const cover=document.createElement('div');
  cover.className='route-cover';
  cover.setAttribute('aria-hidden','true');
  Object.assign(cover.style,{top:bounds.top+'px',left:bounds.left+'px',width:bounds.width+'px',height:bounds.height+'px'});
  const frame=document.createElement('div');
  frame.inert=true;
  Object.assign(frame.style,{position:'absolute',top:rect.top-bounds.top+'px',left:rect.left-bounds.left+'px',width:rect.width+'px'});
  cover.append(frame);
  viewRoot.append(cover);
  panel.hidden=true;
  frame.append(panel);
  routeCover={cover,panel,key,timer:setTimeout(releaseRouteCover,300)};
}
window.addEventListener('acs-account-scope-changed',releaseRouteCover);
window.addEventListener('acs-staff-access',event=>{if(!event.detail)releaseRouteCover();});
async function navigate({destination,replaceHistory=false,focus=false,autoplay=false,restoreScroll=false,openChatDraft=false,glimmerIds,glimmerAuthors,glimmerDirection,waitForRender=false,searchPhrase}={}) {
  if (morningRevivalActive||navigationPending) return;
  destination=canonicalGlimmerRoute(destination);
  if(!destination&&canonicalGlimmerRoute(location.hash)!==location.hash)window.history.replaceState(window.history.state,'',canonicalGlimmerRoute(location.hash));
  const startHash=location.hash;
  let {next,part,key}=requestedRoute(destination);
  if (route===key) return;
  const checks=[];
  const beforeHide=new CustomEvent('panelbeforehide',{cancelable:true,detail:{destination:key,requireConfirmation:check=>checks.push(check)}});
  if (mountedPanel&&!mountedPanel.dispatchEvent(beforeHide)) {
    restoreCurrentRoute();
    return;
  }
  const unsavedDialogs=[...document.querySelectorAll('dialog[open]')].filter(dialog=>hasUnsavedInput(dialog,{leaving:true}));
  if (unsavedDialogs.length||hasUnsavedInput(after,{leaving:true})||
      (current!=='admin'&&mountedPanel&&hasUnsavedInput(mountedPanel,{leaving:true}))) {
    checks.push(()=>confirmAction('Leave this page and discard unsaved changes?',{label:'Discard changes',danger:true}));
  }
  if (checks.length) {
    navigationPending=true;
    try {
      for (const check of checks) {
        if (await check()) continue;
        restoreCurrentRoute();
        return;
      }
    } finally {navigationPending=false;}
    if (location.hash!==startHash) {
      // Back and Forward can change the destination while a confirmation is open.
      destination=undefined;
      glimmerIds=undefined;
      glimmerAuthors=undefined;
      glimmerDirection=undefined;
      searchPhrase=undefined;
      autoplay=focus=openChatDraft=false;
      restoreScroll=true;
      ({next,part,key}=requestedRoute());
      if (route===key) return;
    }
  }
  if (destination) window.history[replaceHistory?'replaceState':'pushState'](glimmerIds||glimmerAuthors?{glimmerIds,glimmerAuthors}:searchPhrase?{searchPhrase}:null,'',destination);
  for (const dialog of unsavedDialogs) dialog.close();
  if(current==='glimmers'&&next==='glimmers'&&part==='browse'&&mountedPanel?.dataset.reelId&&mountedPanel.dataset.communityAccess==='approved'){
    route=key;
    player.stopGlimmer();
    document.body.dataset.page='glimmers-feed';
    updateStage(null);
    trackPage('glimmers','browse');
    await renderPage('browse',null);
    void loadMedia();
    if(focus)main.focus({preventScroll:true});
    return;
  }
  if(glimmerDirection&&current==='glimmers'&&next==='glimmers'&&mountedPanel?.dataset.reelId){
    const item=mediaFor('glimmers',part);
    if(item){
      route=key;
      trackPage('glimmers',part);
      mountedPanel.dispatchEvent(new CustomEvent('glimmerstep',{detail:{item,direction:glimmerDirection,glimmerIds,glimmerAuthors}}));
      void loadMedia();
      if(focus)main.focus({preventScroll:true});
      return;
    }
  }
  const restoringGrid=mountedPanel?.dataset.nextGridRoute==='#'+key;
  cancelChatEntrance();
  const enteringChat=route==='messages'&&mountedPanel?.querySelector('.messages-inbox')&&
    (next==='direct-message'&&part||next==='messages'&&part);
  if (current==='glimmers') player.stopGlimmer();
  const panelId=panelKey(key);
  const previousPanel=panels.get(panelId);
  if(routeCover&&(enteringChat||routeCover.panel===previousPanel||next==='glimmers'||document.body.dataset.page==='glimmers'))releaseRouteCover();
  if (mountedPanel) {
    const outgoingKey=panelKey(route);
    const hold=!routeCover&&!enteringChat&&!previousPanel&&mountedPanel.childElementCount&&
      !mountedPanel.querySelector('[data-route-loading],iframe,video,dialog[open]')&&current!=='glimmers'&&next!=='glimmers';
    const rect=hold&&mountedPanel.getBoundingClientRect(),bounds=hold&&pageScroll.getBoundingClientRect();
    mountedPanel.position=pageScroll.scrollTop;
    scrollPositions.delete(route);
    scrollPositions.set(route,mountedPanel.position);
    if(scrollPositions.size>50)scrollPositions.delete(scrollPositions.keys().next().value);
    mountedPanel.dispatchEvent(new Event('panelhide'));
    if(hold&&rect.height&&bounds.height)coverRoute(mountedPanel,outgoingKey,rect,bounds);
    else if (panels.get(outgoingKey)===mountedPanel) mountedPanel.hidden=true;
    else if(enteringChat){
      // Keep the inbox painted while the destination resolves access and its first page.
      mountedPanel.classList.add('chat-inbox-underlay');
      Object.assign(mountedPanel.style,{inset:'0',width:'100%'});
      mountedPanel.inert=true;
      chatEntrance={previous:mountedPanel};
    }else mountedPanel.remove();
  }
  if(next==='songs'&&singRoute!==key){
    if(singRoute!=='songs'){
      panels.get(singRoute)?.remove();
      panels.delete(singRoute);
    }
    singRoute=key;
  }

  current=next;
  route=key;
  document.body.dataset.page=isCommunityPage(current)?'community-access':current;
  const titleFallback=current==='admin'?'profile':(mediaDetails.has(current)||['play','downloads','new-glimmer'].includes(current))?'media':['group','new-group','invite'].includes(current)?'groups':undefined;
  const tab=primaryTab(current);
  setActiveTab(tab,'#'+singRoute,part);
  const pageTitle=current==='appointments'?'My appointments':current==='staff'?staffSectionLabel(part):current==='notifications'&&['settings','morning-revival'].includes(part)?'Notification settings':current==='admin'?'Admin Panel':current==='finance'?'Finance':current==='giving'?'Giving':current==='shop'?'Shop':current==='direct-message'?'Direct message':current==='reset-password'?'Reset password':current==='feedback'?(part?'Your feedback':'Send feedback'):
    pages.find(x=>x[0]===current)?.[1]??pages.find(x=>x[0]===titleFallback)?.[1]??'ACS';
  document.querySelector('#breadcrumb').textContent=pageTitle;
  document.title=pageTitle==='Home'||pageTitle==='ACS'?'ACS':pageTitle+' · ACS';

  mountedPanel=previousPanel??document.createElement('div');
  view=mountedPanel;
  if(chatEntrance){
    chatEntrance.panel=view;
    view.dataset.chatEnterPending='';
    view.inert=true;
  }
  if(current==='admin')view.dataset.adminTarget=part;
  if (!previousPanel) {
    if (retainedTabs.has(panelId)||current==='songs') panels.set(panelId,view);
    viewRoot.append(view);
  } else {
    view.hidden=false;
    view.dispatchEvent(new CustomEvent('panelshow',{detail:{restoreScroll}}));
  }

  const resultPhrase=(next==='songs'||next==='bible')&&part&&window.history.state?.searchPhrase;
  const position=resultPhrase||(key==='bible'&&!restoreScroll)?0:scrollPositions.get(key)??view.position??0;
  let rendering;
  if (isCommunityPage(current)) {
    updateStage(null);
    const panel=view;
    rendering=openCommunityPage(panel,part,openChatDraft).finally(()=>revealChatEntrance(panel));
  } else {
    const item=mediaFor(current,part);
    if (redirectCommunityPlayback(item)) return;
    trackPage(current,part);
    updateStage(item,autoplay);
    if (!previousPanel||view.querySelector('[data-route-loading]')) rendering=renderPage(part,item);
    if (mediaDetails.has(current)||['media','all-media','play'].includes(current)) loadMedia();
  }

  if(['home','bible','staff','profile','admin','admin-messages','glimmer-reports','finance','events','messages'].includes(next)
      &&(!(next==='events'||next==='messages')||!part)){
    const panel=view;
    Promise.resolve(rendering).then(()=>{
      if(panel===mountedPanel&&route===key&&document.body.dataset.page===next)readNotificationsAt('#'+key);
    }).catch(()=>{});
  }
  if(routeCover){
    const panel=view;
    const reveal=()=>{if(panel===view)releaseRouteCover();};
    if(rendering)Promise.resolve(rendering).then(reveal,reveal);
    else reveal();
  }
  {
    // The first page drawn after opening the app is its launch time.
    const drawn=()=>requestAnimationFrame(recordLaunch);
    Promise.resolve(rendering).then(drawn,drawn);
  }
  if(!restoringGrid)restorePageScroll(view,position);
  if(previousPanel&&resultPhrase&&!rendering)view.dispatchEvent(new CustomEvent('searchphrase',{detail:resultPhrase}));
  if (focus) main.focus({preventScroll:true});
  if(waitForRender)await rendering;
}
async function openCommunityPage(panel,part,openChatDraft) {
  panel.innerHTML='<p role="status">Checking community access…</p>';
  try {
    const status=navigator.onLine===false&&initialProfile?.storageId?
      {signedIn:true,communityApproved:initialProfile.communityApproved}:await api('auth/status');
    if (panel!==view) return;
    if (!status.communityApproved) {
      await renderCommunityGate(panel,status,()=>openCommunityPage(panel,part,openChatDraft));
      return;
    }
    document.body.dataset.page=current==='glimmers'?'glimmers-feed':current;
    if (current==='glimmers') {
      await loadMedia();
      if (panel!==view) return;
      panel.dataset.communityAccess='approved';
    }
    if(current==='glimmers'&&!part){
      const glimmerAuthors=glimmerAuthorOrder(store.reels,store.viewed);
      const sequence=glimmerPlayback(store.reels,store.viewed,glimmerAuthors);
      part=sequence[0]?.id??'browse';
      route='glimmers/'+part;
      window.history.replaceState(sequence.length?{glimmerIds:sequence.map(reel=>reel.id),glimmerAuthors}:null,'','#'+route);
    }
    const item=mediaFor(current,part);
    if(current==='glimmers'&&item){
      if(!window.history.state?.glimmerAuthors)window.history.replaceState({...window.history.state,glimmerAuthors:glimmerAuthorOrder(store.reels,store.viewed)},'',location.hash);
      player.pause();
      document.body.dataset.page='glimmers';
    }
    updateStage(current==='glimmers'?null:item);
    trackPage(current,part);
    await renderPage(part,item,openChatDraft);
  } catch(error) {
    if (panel!==view)return;
    panel.innerHTML=empty(error.message,'<button type="button" class="button primary" data-community-retry>Try again</button>');
    panel.querySelector('[data-community-retry]').onclick=()=>openCommunityPage(panel,part,openChatDraft);
  }
}
function redirectCommunityPlayback(item) {
  if (current!=='play') return false;
  const community=item?.community?item:!item&&store.reels.find(r=>r.community&&r.id===route.split('/').slice(1).join('/'));
  if(!community)return false;
  window.history.replaceState(null,'','#glimmers/'+community.id);
  navigate();
  return true;
}
function updateStage(item,autoplay=false) {
  after.querySelector('[data-reel-track]')?.pause();
  after.replaceChildren();
  const playable=Boolean(item?.video||item?.audio);
  player.show(playable,false);
  if (playable) player.open(item,autoplay);
  else if (item?.photo) player.pause();
}
function loadMedia({full=false}={}) {
  if(full&&mediaRequest)void store.load({full:true});
  mediaRequest??=(async()=>{
    const changed=await store.load({full});
    if (!changed) return;
    updatePlaybackLists();
    if(current==='all-media')media.updateAllMedia(view);
    if(current==='media'){
      updateSlot(view,'[data-media-collections]',media.mediaCollections);
      media.updateMediaSearch(view,{refresh:true});
    }
    if (current==='play'||mediaDetails.has(current)||(current==='glimmers'&&view.dataset.communityAccess==='approved')) {
      const part=route.split('/').slice(1).join('/');
      const item=mediaFor(current,part);
      if (redirectCommunityPlayback(item)) return;
      if(current==='glimmers'&&item&&view.dataset.reelId===item.id){
        view.dispatchEvent(new Event('glimmerfeedchange'));
        return;
      }
      if(current==='glimmers'){
        document.body.dataset.page=item?'glimmers':'glimmers-feed';
        if(item)player.pause();
      }
      updateStage(current==='glimmers'?null:item);
      renderPage(part,item);
    }
  })().finally(()=>{mediaRequest=null;});
  return mediaRequest;
}

window.history.scrollRestoration='manual';
window.addEventListener('acs-account-scope-changed',clearInputProtection);
window.addEventListener('beforeunload',event=>{
  if (!hasUnsavedInput()&&!workRunning({leaving:true})) return;
  event.preventDefault();
  event.returnValue='';
});
window.addEventListener('popstate',()=>navigate({restoreScroll:true}));
navigator.serviceWorker?.addEventListener('message',event=>{
  if(event.data?.type!=='acs-open-notification'||typeof event.data.path!=='string'||!event.data.path.startsWith('#'))return;
  event.ports[0]?.postMessage(true);
  void navigate({destination:event.data.path,focus:true});
});
window.addEventListener('hashchange',()=>navigate());
let lastSheetTap=-Infinity,lastCoordCalendarTap=-Infinity;
document.addEventListener('click',event=>{
  const bookmark=event.target.closest('[data-library-bookmark]');
  if(bookmark&&!event.defaultPrevented&&current==='library'){
    const id=bookmark.dataset.libraryBookmark,seconds=Number(bookmark.dataset.bookmarkPosition);
    const item=store.catalog.find(record=>record.id===id&&!record.community);
    if(item&&Number.isFinite(seconds)&&seconds>=0){
      void navigate({destination:'#play/'+id,waitForRender:true}).then(()=>{
        if(route==='play/'+id)player.openBookmark(item,seconds);
      });
    }
    return;
  }
  const link=event.target.closest('a');
  const share=event.target.closest('[data-share-route]');
  if(share&&!event.defaultPrevented)openShareLink(share.dataset.shareRoute,share.dataset.shareTitle,share);
  if (event.target.closest('[data-action=search]')) {
    search.open();
  }
  if (!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey) return;
  const sheetTap=link.dataset.staffPage==='calendar'&&event.detail>0;
  const now=performance.now();
  const coordTap=link.matches('.staff-list-tabs a[href="#team/coord/calendar"]')&&event.detail>0;
  const showCoordToday=coordTap&&now-lastCoordCalendarTap<400;
  lastCoordCalendarTap=coordTap&&!showCoordToday?now:-Infinity;
  const jumpToNow=sheetTap&&now-lastSheetTap<400;
  lastSheetTap=sheetTap&&!jumpToNow?now:-Infinity;
  if(sheetTap&&/^staff\/calendar(?:$|\/(?:now|week|date)(?:\/|$))/.test(route)){
    event.preventDefault();
    if(jumpToNow){
      view.dataset.sheetNow='1';
      view.dispatchEvent(new Event('sheetnow'));
    }
    return;
  }
  if(coordTap&&/^staff\/coor\/calendar(?:\/today)?$/.test(route)){
    event.preventDefault();
    if(!showCoordToday)return;
    view.dataset.coordCalendarToday='1';
    view.dispatchEvent(new Event('coordcalendartoday'));
    return;
  }
  const destination=showCoordToday?'#team/coord/calendar/today':jumpToNow?'#team/sheet/now':canonicalGlimmerRoute(link.getAttribute('href'));
  if (!destination?.startsWith('#')) return;
  event.preventDefault();
  if (destination==='#main') {main.focus({preventScroll:true});pageScroll.scrollTo(0,0);return;}
  if (dialog.contains(link)) dialog.close();
  if (destination===location.hash) {
    if(link.dataset.searchPhrase)view.dispatchEvent(new CustomEvent('searchphrase',{detail:link.dataset.searchPhrase}));
    if(destination==='#bible'&&link.classList.contains('nav-item')){
      pageScroll.scrollTo(0,0);
      view.dispatchEvent(new Event('bibleentry'));
    }
    return;
  }
  const autoplay=/^#(?:play|glimmers)\//.test(destination)&&!link.classList.contains('mini-open');
  let glimmerIds,glimmerAuthors;
  if(link.hasAttribute('data-glimmer-profile')){
    const item=mediaFor('glimmers',destination.slice('#glimmers/'.length));
    if(item){
      glimmerAuthors=glimmerAuthorOrder(store.reels,store.viewed);
      glimmerIds=glimmerPlaybackWithAuthor(store.reels,store.viewed,item,undefined,glimmerAuthors).map(reel=>reel.id);
    }
  }
  void navigate({destination,focus:event.detail===0,autoplay,openChatDraft:link.hasAttribute('data-open-chat-draft'),searchPhrase:link.dataset.searchPhrase,
    glimmerIds,glimmerAuthors});
});
let lastMediaResume=0;
function resumeMedia(force=false){
  if(morningRevivalActive||document.hidden||navigator.onLine===false||(!force&&Date.now()-lastMediaResume<60000))return;
  lastMediaResume=Date.now();
  void loadMedia();
}
document.addEventListener('visibilitychange',()=>resumeMedia());
window.addEventListener('focus',()=>resumeMedia());
window.addEventListener('online',()=>resumeMedia(true));
updateGlimmerLinks(logoLinks,store);
const setupDialog=document.querySelector('#browser-setup');
const setupOptOutKey='atlcs:browser-setup-opt-out';
const guideSeenKey='atlcs:welcome-guide-seen';
const tourDialog=document.querySelector('#app-tour');
let guideSeen=false,setupPresented=false;
function deviceFlag(key){
  try{return localStorage.getItem(key)==='1';}catch{return false;}
}
function saveDeviceFlag(key){
  try{localStorage.setItem(key,'1');}catch{}
}
function showBrowserSetup(){
  const setup=setupDialog;
  if(typeof setup?.showModal!=='function'||setup.open)return;
  const optedOut=deviceFlag(setupOptOutKey);
  const installed=navigator.standalone||matchMedia('(display-mode: standalone)').matches;
  const showSetup=!installed&&!optedOut&&!setupPresented;
  const showGuide=!guideSeen&&!deviceFlag(guideSeenKey)&&!optedOut;
  if(!showSetup&&!showGuide)return;
  setup.querySelector('#browser-setup-heading').textContent=showSetup?'Set up ACS on this device':'Welcome to ACS';
  setup.querySelector('[data-welcome-guide]').hidden=!showGuide;
  setup.querySelector('[data-device-setup]').hidden=!showSetup;
  setup.querySelector('[data-setup-opt-out]').hidden=!showSetup;
  const checkbox=setup.querySelector('[name="skip-setup"]');
  checkbox.checked=false;
  const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const android=/Android/.test(navigator.userAgent);
  const install=setup.querySelector('[data-install-steps]');
  if(ios){
    install.textContent='In Safari, tap Share, then Add to Home Screen. Turn on Open as Web App if shown, then tap Add.';
    if(!setup.dataset.iosAdjusted){
      setup.querySelector('[data-notification-steps]').prepend('Launch ACS from the Home Screen first. ');
      setup.dataset.iosAdjusted='1';
    }
  }else if(android){
    install.textContent='In Chrome, open the three-dot menu, choose Install and create shortcut or Add to Home screen, then choose Install.';
  }else{
    setup.querySelector('[data-install-label]').textContent='Install ACS as an app';
    install.textContent='In Chrome, use the install icon in the address bar or choose Install page as app from the browser menu. In Safari on Mac, choose File → Add to Dock.';
  }
  setup.querySelector('[value="tour"]').hidden=!showGuide;
  setup.querySelector('[value="done"]').classList.toggle('primary',!showGuide);
  setup.querySelector('[value="done"]').classList.toggle('outline',showGuide);
  setup.querySelector('[value="done"]').textContent=showSetup?'Got it':'Not now';
  setup.querySelector('[value="notifications"]').hidden=!showSetup||ios||!('PushManager' in window)||!('Notification' in window);
  setup.returnValue='';
  setup.addEventListener('close',()=>{
    if(showGuide){guideSeen=true;saveDeviceFlag(guideSeenKey);}
    if(showSetup&&checkbox.checked)saveDeviceFlag(setupOptOutKey);
    main.focus({preventScroll:true});
    if(setup.returnValue==='tour')void startTour();
    else if(setup.returnValue==='notifications')void navigate({destination:'#notifications/settings',focus:true});
  },{once:true});
  showDialog(setup);
  if(showSetup)setupPresented=true;
  setup.scrollTop=0;
}
bindKeyboardPreference(tourDialog.querySelector('[data-keyboard-preference]'));
const tourSteps=[
  {page:'home',title:'Start on Home',glyph:'home',copy:'Find today’s Scripture, Seven Minutes with the Lord, announcements, and upcoming events.'},
  {page:'media',title:'Hear the recordings',glyph:'headphones',copy:'Browse collections and recordings. Choose a recording to listen, or download it for offline listening.'},
  {page:'bible',title:'Read the Bible',glyph:'book',copy:'Choose a book and chapter, or follow a daily reading plan. Tap a verse to see more actions.'},
  {page:'songs',title:'Sing together',glyph:'music',copy:'Search by title, hymn number, or lyrics. Open a song for its words and available chords.'},
  {page:'more',title:'Explore More',glyph:'ellipsis',copy:'Find small groups, free resources, and other helpful links.'},
  {page:'home',target:'.search-trigger',title:'Find what you need',glyph:'search',copy:'Tap the magnifying glass at the top to search Bible references, recordings, songs, and pages.'},
  {page:'notifications',target:'.header-announcements',title:'Stay up to date',glyph:'bell',copy:'Open the bell to see notifications and announcements. Notification settings, linked from there and from Profile, turns on push for this device and chooses which alerts you receive.'},
  {page:'notifications',part:'morning-revival',target:'#morning-revival-settings',title:'Set your Morning Revival',glyph:'book',copy:'Under Notification settings → Quiet hours, set your Morning Revival time. Choose today’s Scripture or Seven Minutes with the Lord, then save your quiet hours.'},
  {page:'messages',target:'.header-messages',title:'Connect through Messages',glyph:'message',copy:'Open Messages for direct and group chats. Sign in and request community access to join conversations once approved.'},
  {page:'profile',target:'.profile-link',keyboard:true,title:'Are you a power user?',glyph:'settings',copy:'Enable keyboard shortcuts to move between tabs and use page actions. Press ? to see the shortcuts for your current page. You can change this in Profile anytime.'},
  {page:'profile',target:'.profile-link',title:'Make ACS yours',glyph:'profile',copy:'Sign in or create an account, adjust your settings, and request community access for messages and Glimmers. You can replay this tour here anytime.'}
];
let activeTour=null;
function clearTourHighlight(){
  document.querySelectorAll('[data-tour-highlight]').forEach(el=>el.removeAttribute('data-tour-highlight'));
}
async function showTourStep(index){
  const tour=activeTour;
  if(!tour||tour.busy)return;
  tour.busy=true;
  const step=tour.steps[index];
  clearTourHighlight();
  const back=tourDialog.querySelector('[data-tour-back]');
  const next=tourDialog.querySelector('[data-tour-next]');
  back.disabled=next.disabled=true;
  try{
    if(tour.present){
      const target=await tour.present(step);
      if(activeTour!==tour)return;
      if(!target?.isConnected){await finishTour({restore:false});return;}
      target.setAttribute('data-tour-highlight','');
    }else{
      const targetRoute=step.page==='songs'?singRoute:step.page+(step.part?'/'+step.part:'');
      await navigate({destination:'#'+targetRoute,replaceHistory:true,waitForRender:Boolean(step.part)});
      if(activeTour!==tour)return;
      if(route!==targetRoute){await finishTour({restore:false});return;}
      const selector=step.target??'#mobile-nav [data-tab="'+step.page+'"]';
      document.querySelectorAll(selector).forEach(el=>el.setAttribute('data-tour-highlight',''));
    }
    tourDialog.querySelector('[data-tour-keyboard]').hidden=!step.keyboard;
    if(step.keyboard)tourDialog.querySelector('[data-keyboard-preference]').checked=keyboardShortcutsEnabled();
    tour.index=index;
    tourDialog.querySelector('[data-tour-progress]').textContent='Step '+(index+1)+' of '+tour.steps.length;
    tourDialog.querySelector('[data-tour-icon]').innerHTML=icon(step.glyph);
    const title=tourDialog.querySelector('#app-tour-title');
    title.textContent=step.title;
    tourDialog.querySelector('[data-tour-description]').textContent=step.copy;
    tourDialog.querySelector('[data-tour-dots]').innerHTML=tour.steps.map((_,i)=>'<span'+(i===index?' class="current"':'')+'></span>').join('');
    next.textContent=index===tour.steps.length-1?'Finish':'Next';
  }finally{
    if(activeTour===tour){
      tour.busy=false;back.disabled=index===0;next.disabled=false;
      next.focus({preventScroll:true});
    }
  }
}
async function startTour(opener,{steps=tourSteps,present,onFinish}={}){
  if(activeTour||morningRevivalActive||!steps.length)return;
  activeTour={originalRoute:route,originalHash:location.hash,originalState:history.state,originalScroll:pageScroll.scrollTop,opener,steps,present,onFinish,index:0,busy:false};
  showDialog(tourDialog);
  await showTourStep(0);
}
async function finishTour({restore=true}={}){
  const tour=activeTour;
  if(!tour)return;
  activeTour=null;
  clearTourHighlight();
  if(tourDialog.open)tourDialog.close();
  if(tour.onFinish)tour.onFinish(restore&&route===tour.originalRoute);
  else{
    guideSeen=true;
    saveDeviceFlag(guideSeenKey);
  }
  if(restore&&tour.originalRoute&&route!==tour.originalRoute){
    await navigate({destination:'#'+tour.originalRoute,replaceHistory:true,restoreScroll:true});
  }
  if(restore&&route===tour.originalRoute){
    history.replaceState(tour.originalState,'',tour.originalHash||location.pathname+location.search);
    pageScroll.scrollTo(0,tour.originalScroll);
  }
  // Profile is mounted on demand; its original button may have been replaced.
  if(tour.opener&&restore&&route===tour.originalRoute&&!tour.opener.isConnected){
    try{await import('./features/profile.js');}catch{}
    await new Promise(resolve=>requestAnimationFrame(resolve));
  }
  const opener=tour.opener?.isConnected?tour.opener:tour.opener&&restore&&route===tour.originalRoute?document.querySelector(tour.present?'[data-open-admin-guide]':'[data-open-app-guide]'):main;
  (opener??main).focus({preventScroll:true});
  void offerAccountPrompts();
}
tourDialog.querySelector('[data-tour-back]').onclick=()=>{if(activeTour?.index>0)void showTourStep(activeTour.index-1);};
tourDialog.querySelector('[data-tour-next]').onclick=()=>{
  if(!activeTour||activeTour.busy)return;
  if(activeTour.index===activeTour.steps.length-1)void finishTour();
  else void showTourStep(activeTour.index+1);
};
tourDialog.querySelector('[data-tour-skip]').onclick=()=>{if(!activeTour?.busy)void finishTour();};
window.addEventListener('popstate',()=>{if(activeTour)void finishTour({restore:false});});
tourDialog.addEventListener('cancel',event=>{event.preventDefault();if(!activeTour?.busy)void finishTour();});
document.addEventListener('acs-admin-tour',event=>{
  if(current==='admin')void startTour(event.detail.opener,event.detail);
});
document.addEventListener('click',event=>{
  const opener=event.target.closest('[data-open-app-guide]');
  if(opener)void startTour(opener);
});
const powerUserPrompt=document.querySelector('#power-user-prompt');
let powerUserPromptShown=false;
function showPowerUserPrompt(){
  powerUserPromptShown=true;
  const form=powerUserPrompt.querySelector('form');
  const buttons=form.querySelectorAll('button');
  const status=form.querySelector('[role=status]');
  let saving=false;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(saving||!event.submitter||!setKeyboardPreference(event.submitter.value==='on'))return;
    saving=true;
    buttons.forEach(button=>{button.disabled=true;});
    try{
      await api('profile/keyboard-prompt',{method:'POST',headers:{'X-ACS-Account':initialProfile.storageId}});
      powerUserPrompt.close();
    }catch{
      status.hidden=false;
      status.textContent='Your device setting is saved. Reconnect and choose again to finish.';
    }finally{
      saving=false;
      buttons.forEach(button=>{button.disabled=false;});
    }
  };
  showDialog(powerUserPrompt);
}
let offeringAccountPrompts=false;
async function offerAccountPrompts(){
  if(offeringAccountPrompts||morningRevivalActive||activeTour||document.querySelector('dialog[open]'))return;
  offeringAccountPrompts=true;
  try{
    if(initialProfile?.email&&!powerUserPromptShown&&navigator.onLine!==false){
      const profile=await profileForView().catch(()=>null);
      if(profile?.keyboardPromptPending&&!document.hidden&&!morningRevivalActive&&!activeTour&&!document.querySelector('dialog[open]')){
        showPowerUserPrompt();
        return;
      }
    }
    await offerGuestReadingImport();
    if(!morningRevivalActive&&initialProfile?.email){
      const {offerSignInPushPrompt}=await import('./features/notifications.js');
      await offerSignInPushPrompt();
    }
  }finally{offeringAccountPrompts=false;}
}
async function openApp(){
  await navigate();
  if(!initialProfile?.keyboardPromptPending)showBrowserSetup();
  const setup=document.querySelector('#browser-setup[open]');
  if(setup)setup.addEventListener('close',()=>void offerAccountPrompts(),{once:true});
  else void offerAccountPrompts();
  refreshMessageBadge(true);
  if(navigator.onLine===false)void loadMedia();
  else resumeMedia();
}
powerUserPrompt.addEventListener('close',()=>void offerAccountPrompts());
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&initialProfile?.keyboardPromptPending&&!powerUserPromptShown)void offerAccountPrompts();
});
window.addEventListener('online',()=>{
  void offerAccountPrompts();
});
const quietSchedule=navigator.onLine===false?get('quiet-hours-schedule',initialProfile?.quietHours):initialProfile?.quietHours;
if (navigator.onLine!==false&&quietSchedule) put('quiet-hours-schedule',quietSchedule);
startMorningRevival(quietSchedule,{
  onOpen(){
    morningRevivalActive=true;
    player.pause();
    syncDeviceBadge(0);
  },
  onClose(){
    morningRevivalActive=false;
    main.focus({preventScroll:true});
    void openApp();
  }
});
if(!morningRevivalActive)await openApp();
// Pop-ups wait until the app is visible and no existing dialog or protected edit is active.
let popupChecking=false;
let popupSeen=new Set(get('announcement-popups-seen',[]));
function canShowAnnouncementPopup(){
  return !morningRevivalActive&&!offeringAccountPrompts&&!activeTour&&!document.hidden&&
    navigator.onLine!==false&&!document.querySelector('dialog[open]')&&!document.fullscreenElement&&
    !document.webkitFullscreenElement&&!hasUnsavedInput(viewRoot)&&current!=='admin';
}
async function checkAnnouncementPopups(){
  if(popupChecking||!canShowAnnouncementPopup())return;
  popupChecking=true;
  try{
    const {announcements}=await api('announcements?view=popups');
    const item=announcements.find(a=>a.showPopup&&!popupSeen.has(a.id));
    if(!item)return;
    const {showAnnouncementPopup}=await import('./features/announcements.js');
    if(!canShowAnnouncementPopup())return;
    showAnnouncementPopup(item,()=>{
      popupSeen.add(item.id);
      put('announcement-popups-seen',[...popupSeen]);
    });
  }catch{}finally{popupChecking=false;}
}
window.setTimeout(checkAnnouncementPopups,1000);
setupDialog?.addEventListener('close',()=>window.setTimeout(checkAnnouncementPopups,300));
// Focus, visibility and reconnecting check at once; the timer only catches announcements published while the app stays open.
window.setInterval(checkAnnouncementPopups,60000);
window.addEventListener('focus',checkAnnouncementPopups);
window.addEventListener('online',checkAnnouncementPopups);
document.addEventListener('visibilitychange',checkAnnouncementPopups);
startAppUpdates();
function startBackgroundSync(){
  startContentSync();
  startOfflineLibrary();
}
if(typeof window.requestIdleCallback==='function')window.requestIdleCallback(startBackgroundSync,{timeout:1500});
else window.setTimeout(startBackgroundSync,0);
function warmDeviceData(){
  if(navigator.onLine===false)return;
  void Promise.allSettled(['events?view=home','announcements','reading-schedule','reading-plans','home-photos'].map(path=>api(path)));
}
window.setTimeout(warmDeviceData,3000);
window.addEventListener('online',warmDeviceData);

function scheduleGlimmerExpiry(){
  clearTimeout(glimmerExpiryTimer);
  if(document.hidden)return;
  const expiry=store.reels.reduce((next,item)=>Math.min(next,
    Number.isFinite(item.expires)?item.expires:Infinity,
    Number.isFinite(item.created)?item.created+86400000:Infinity),Infinity);
  if(Number.isFinite(expiry))glimmerExpiryTimer=setTimeout(expireGlimmers,Math.max(0,expiry-Date.now()));
}
function expireGlimmers(){
  const changed=store.pruneExpired();
  scheduleGlimmerExpiry();
  if(!changed||current!=='glimmers'||view?.dataset.communityAccess!=='approved')return;
  const part=route.split('/').slice(1).join('/');
  if(part==='browse'||!mediaFor('glimmers',part)){
    document.body.dataset.page='glimmers-feed';
    route='glimmers/browse';window.history.replaceState(null,'','#'+route);
    updateStage(null);renderPage('browse',null);
  }else view.dispatchEvent(new Event('glimmerfeedchange'));
}
document.addEventListener('visibilitychange',expireGlimmers);
window.addEventListener('pageshow',expireGlimmers);

// The manifest supplies the installed-app default. Reinforce it where the
// Screen Orientation API is available, except during fullscreen video.
let nativeFullscreenVideo=null;
function hasFullscreenVideo(){
  const fullscreen=document.fullscreenElement||document.webkitFullscreenElement;
  return Boolean(nativeFullscreenVideo||fullscreen?.matches?.('video')||fullscreen?.querySelector?.('video'));
}
function applyMobileOrientation(){
  if(!matchMedia('(pointer: coarse)').matches)return;
  const orientation=screen.orientation;
  if(!orientation)return;
  const playingFullscreen=hasFullscreenVideo();
  try{
    if(playingFullscreen){
      if(orientation.lock)orientation.lock('landscape')?.catch(()=>{if(hasFullscreenVideo())orientation.unlock?.();});
      else orientation.unlock?.();
    }
    else if(!orientation.type?.startsWith('portrait')||!document.hidden)orientation.lock?.('portrait-primary')?.catch(()=>{});
  }catch{if(playingFullscreen)orientation.unlock?.();}
}
document.addEventListener('fullscreenchange',applyMobileOrientation);
document.addEventListener('webkitfullscreenchange',applyMobileOrientation);
document.addEventListener('webkitbeginfullscreen',event=>{if(event.target?.tagName==='VIDEO'){nativeFullscreenVideo=event.target;applyMobileOrientation();}},true);
document.addEventListener('webkitendfullscreen',()=>{nativeFullscreenVideo=null;applyMobileOrientation();},true);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)applyMobileOrientation();});
window.addEventListener('pageshow',applyMobileOrientation);
document.addEventListener('pointerup',applyMobileOrientation,{once:true});
applyMobileOrientation();

// Files opened with ACS from the system wait in the Library inbox, like files shared to it.
if('launchQueue' in window)window.launchQueue.setConsumer(async params=>{
  if(!params.files?.length)return;
  try{
    const cache=await caches.open('atlcs-library-inbox-v1');
    for(const handle of params.files){
      const file=await handle.getFile();
      await cache.put('/library-inbox/'+crypto.randomUUID(),new Response(file,{headers:{'Content-Type':file.type||'application/octet-stream','X-File-Name':encodeURIComponent(file.name),'X-Last-Modified':String(file.lastModified)}}));
    }
    location.hash='#library-inbox';
  }catch{/* Opening with ACS still opens the app. */}
});
