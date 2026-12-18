import {glimmerTagText} from './glimmer-tags.js';
import {adminEditLink,confirmAction,esc,icon,heading,iconButton,linkButton,empty,row,shareLinkButton,showAvatar} from '../ui.js';
import {stack} from './components.js';
import {glimmerAuthorGroups,glimmerAuthorKey,glimmerAuthorOrder,glimmerPlayback,glimmerPlaybackWithAuthor,glimmerSequence} from './catalog.js';
import {api} from '../api.js';
import {reelSoundtrack,taggedCaption,wireCommunityReel} from '../reels.js';
import {wireStoryPlayback,stopStoryPlayback} from '../story-playback.js';
export function glimmerAge(created,now=Date.now()) {
  const age=Math.max(0,now-Number(created));
  return !Number.isFinite(age)?'':age<60000?'Now':age<3600000?Math.floor(age/60000)+'m':age<86400000?Math.floor(age/3600000)+'h':Math.floor(age/86400000)+'d';
}
export function glimmerFeedMarkup({reels,viewed,glimmerStatus}) {
  const profiles=glimmerAuthorGroups(reels,glimmerAuthorOrder(reels,viewed));
  const rings=[...profiles.values()].map(posts=>{
    const firstUnseen=posts.find(post=>!viewed.has(post.id));
    const item=firstUnseen??posts[0];
    const author=item.author||'ACS';
    const label=author+(firstUnseen?' · New Glimmers':' · Viewed Glimmers');
    return '<a class="glimmer-profile'+(firstUnseen?' is-new':' is-viewed')+'" data-glimmer-profile="'+esc(item.id)+'" href="#glimmers/'+esc(item.id)+'" aria-label="'+esc(label)+'" title="'+esc(author)+'">'+
      '<span class="glimmer-profile-ring" aria-hidden="true"><span class="glimmer-profile-photo"></span></span>'+
      '<span class="glimmer-profile-name">'+esc(author)+'</span></a>';
  });
  return '<section class="glimmer-feed"><div class="glimmer-feed-scroll"><header class="glimmer-feed-head">'+heading('Glimmers')+linkButton('My archive','#glimmer-archive','outline','history')+'</header>'+(glimmerStatus?empty(glimmerStatus):!rings.length?empty('No glimmers yet. Share the first moment.'):'<div class="glimmer-profiles">'+rings.join('')+'</div>')+'</div>'+linkButton('Share a glimmer','#new-glimmer','primary glimmer-feed-share','plus')+'</section>';
}
// Keep author order independent of seen status so successive swipes do not
// reorder the feed as the currently playing post gets marked seen.
export function glimmerAuthorPlayback(reels,viewed,item,direction,order=glimmerAuthorOrder(reels,viewed)){
  const authors=glimmerAuthorGroups(reels,order);
  const keys=[...authors.keys()];
  const index=keys.indexOf(glimmerAuthorKey(item));
  const posts=index<0?undefined:authors.get(keys[index+direction]);
  return posts?glimmerPlayback(posts,viewed):[];
}
export function glimmerProgress(reels,item){
  const posts=glimmerAuthorGroups(reels).get(glimmerAuthorKey(item))??[];
  const index=posts.findIndex(post=>post.id===item.id);
  return {position:index+1,total:posts.length,segments:posts.map((post,i)=>({
    id:post.id,state:i===index?'active':i<index?'seen':'upcoming'
  }))};
}
function syncGlimmerProgress(progress,{position,total,segments}){
  progress.setAttribute('aria-label','Glimmer '+position+' of '+total);
  const existing=new Map([...progress.children].map(segment=>[segment.dataset.glimmerSegment,segment]));
  const ordered=segments.map(({id,state})=>{
    const segment=existing.get(id)??document.createElement('span');
    segment.dataset.glimmerSegment=id;
    segment.className=state;
    segment.setAttribute('aria-hidden','true');
    return segment;
  });
  if(ordered.length!==progress.children.length||ordered.some((segment,i)=>progress.children[i]!==segment)){
    // Reuse the active node: the playback clock retains its fill reference.
    progress.replaceChildren(...ordered);
  }
}

export function glimmerPreloadTargets(reels,viewed,item,ids,order){
  const sequence=glimmerSequence(reels,ids,order);
  const index=sequence.findIndex(post=>post.id===item.id);
  const candidates=[
    index>=0?sequence[index+1]:null,index>0?sequence[index-1]:null,
    glimmerAuthorPlayback(reels,viewed,item,1,order)[0],
    glimmerAuthorPlayback(reels,viewed,item,-1,order)[0]
  ];
  const seen=new Set([item.id]);
  return candidates.filter(post=>post&&!seen.has(post.id)&&seen.add(post.id));
}

const visualTransitions=new WeakMap(),preloadPools=new WeakMap(),slideEntries=new WeakMap();

function createGlimmerEntry(item,preload='auto'){
  const photo=Boolean(item.photo),visual=document.createElement(photo?'img':'video');
  const avatar=document.createElement('span');
  const profile={name:item.author||'ACS',...(item.community?item.authorAvatar:{photo:'assets/acs-icon.png'})};
  showAvatar(avatar,profile);
  const avatarImage=avatar.querySelector('img');
  if(avatarImage&&!avatarImage.complete){
    // Retain the same requested image, with initials until its bytes arrive.
    const fallback=document.createElement('span');
    showAvatar(fallback,{name:profile.name,emoji:profile.emoji});
    avatar.prepend(fallback);avatarImage.hidden=true;
    avatarImage.addEventListener('load',()=>{
      fallback.remove();avatarImage.hidden=false;avatar.dispatchEvent(new Event('avatarready'));
    },{once:true});
    avatarImage.addEventListener('error',()=>avatar.dispatchEvent(new Event('avatarready')),{once:true});
  }
  const entry={id:item.id,source:item.photo||item.video,photo,visual,avatar,decoded:false,failed:false};
  function decoded(){
    entry.decoded=true;
    visual.dispatchEvent(new Event('glimmerdecoded'));
  }
  if(photo){
    visual.alt='Photo shared by '+profile.name;
    visual.draggable=false;visual.decoding='async';
    visual.fetchPriority='low';
    visual.addEventListener('load',()=>{
      if(visual.decode)visual.decode().then(decoded,()=>{if(visual.naturalWidth>0)decoded();});
      else decoded();
    },{once:true});
  }else{
    visual.playsInline=true;visual.muted=true;visual.preload=preload;
    visual.setAttribute('aria-label','Glimmer video');
  }
  visual.addEventListener('error',()=>{entry.failed=true;});
  visual.src=entry.source||'';
  return entry;
}
function disposeEntry(entry){
  if(!entry)return;
  const {visual,avatar}=entry;
  if(!entry.photo){visual.pause();visual.removeAttribute('src');visual.load();}
  else visual.removeAttribute('src');
  avatar.querySelector('img')?.removeAttribute('src');
  visual.remove();avatar.remove();
}
function clearPreloads(view){
  const pool=preloadPools.get(view);
  if(!pool)return;
  pool.controller.abort();
  for(const entry of pool.entries.values())disposeEntry(entry);
  pool.root.remove();preloadPools.delete(view);
}
function poolFor(view,story){
  let pool=preloadPools.get(view);
  if(pool?.root.parentElement===story)return pool;
  clearPreloads(view);
  const root=document.createElement('div');
  root.className='glimmer-preload-bin';root.setAttribute('aria-hidden','true');root.inert=true;
  story.append(root);
  pool={root,entries:new Map(),wanted:new Map(),controller:new AbortController()};
  preloadPools.set(view,pool);
  view.addEventListener('panelhide',()=>clearPreloads(view),{once:true,signal:pool.controller.signal});
  return pool;
}
function stashEntry(pool,entry){
  entry.visual.className='';entry.avatar.className='';
  entry.visual.dataset.glimmerPreload=entry.id;
  if(!entry.photo){
    entry.visual.pause();
    try{entry.visual.currentTime=0;}catch{}
  }
  pool.root.append(entry.visual,entry.avatar);
  pool.entries.set(entry.id,entry);
}
function releaseSlide(view,slide,warm=true){
  if(!slide)return;
  const entry=slideEntries.get(slide),pool=preloadPools.get(view);
  slide.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
  slide.querySelectorAll('audio').forEach(audio=>audio.pause());
  if(warm&&entry&&!entry.failed&&pool?.wanted.get(entry.id)?.source===entry.source&&!pool.entries.has(entry.id)&&entry.visual.hasAttribute('src')){
    stashEntry(pool,entry);
  }else disposeEntry(entry);
  slideEntries.delete(slide);slide.remove();
}
function takeEntry(pool,item){
  let entry=pool.entries.get(item.id);
  pool.entries.delete(item.id);
  if(entry&&(entry.failed||entry.source!==(item.photo||item.video))){disposeEntry(entry);entry=null;}
  entry??=createGlimmerEntry(item);
  delete entry.visual.dataset.glimmerPreload;
  entry.visual.className=entry.photo?'reel-photo':'glimmer-video';
  entry.avatar.className='story-avatar';entry.avatar.setAttribute('aria-hidden','true');
  if(entry.photo)entry.visual.fetchPriority='high';
  else entry.visual.preload='auto';
  return entry;
}
function preloadAdjacent(view,story,targets,occupied){
  const pool=poolFor(view,story);
  pool.wanted=new Map(targets.map((item,index)=>[item.id,{item,source:item.photo||item.video,index}]));
  for(const [id,entry] of pool.entries){
    if(pool.wanted.get(id)?.source!==entry.source||entry.failed){
      disposeEntry(entry);pool.entries.delete(id);
    }
  }
  if(document.hidden||navigator.onLine===false)return;
  const occupiedIds=new Set(occupied.map(slide=>slideEntries.get(slide)?.id));
  let videos=0;
  for(const {item} of pool.wanted.values()){
    const mode=item.photo||videos++<2?'auto':'metadata';
    if(pool.entries.has(item.id)||occupiedIds.has(item.id))continue;
    stashEntry(pool,createGlimmerEntry(item,mode));
  }
}

// The complete slide (media, author, progress, controls and caption) is the
// transition unit. No timer or view receipt starts under a loading cover.
function transitionGlimmer(view,outgoing,incoming,entry,direction,signal,onReady){
  const listeners=new AbortController(),{visual,avatar,photo}=entry;
  let animations=[],finished=false,started=false,avatarTimer,timeout,animationTimer,primeTimer,priming=false,suspended=false,allowAvatarFallback=false;
  const state={outgoing,get started(){return started;},cancel};
  visualTransitions.set(view,state);
  const mediaReady=()=>photo?entry.decoded&&visual.naturalWidth>0:visual.readyState>=2&&!visual.seeking;
  const avatarReady=()=>{const image=avatar.querySelector('img');return !image||image.complete||allowAvatarFallback;};
  function cleanup(){
    listeners.abort();
    clearTimeout(avatarTimer);clearTimeout(timeout);clearTimeout(animationTimer);clearTimeout(primeTimer);
    if(priming){priming=false;visual.pause();}
    animations.forEach(animation=>animation.cancel());
    if(visualTransitions.get(view)===state)visualTransitions.delete(view);
  }
  function cancel(keep=null){
    if(finished)return;
    finished=true;cleanup();
    if(outgoing!==keep)releaseSlide(view,outgoing);
  }
  function finish(){
    if(finished)return;
    finished=true;cleanup();
    releaseSlide(view,outgoing);
    onReady(mediaReady()&&!entry.failed);
  }
  function reveal(){
    if(finished||started)return;
    started=true;
    incoming.classList.remove('glimmer-waiting');
    incoming.querySelector('.glimmer-visual').removeAttribute('aria-busy');
    if(!outgoing||!direction||document.hidden||!incoming.animate){finish();return;}
    const options={duration:240,easing:'cubic-bezier(.22,.75,.28,1)',fill:'both'};
    const translate=offset=>({transform:'translateX('+offset+'%)'});
    try{
      animations=[
        outgoing.animate([translate(0),translate(-100*direction)],options),
        incoming.animate([translate(100*direction),translate(0)],options)
      ];
      animations[1].finished.then(finish,finish);
      // A suspended animation must never strand controls in an old slide.
      animationTimer=setTimeout(finish,400);
    }catch{finish();}
  }
  function check(){
    if(finished||started||suspended||document.hidden)return;
    if(entry.failed||visual.error||(photo&&visual.complete&&!visual.naturalWidth)){reveal();return;}
    if(!mediaReady())return;
    if(priming){
      priming=false;visual.pause();
      if(visual.currentTime>.025){
        try{visual.currentTime=0;}catch{}
        if(!mediaReady())return;
      }
    }
    if(avatarReady()){reveal();return;}
    avatarTimer??=setTimeout(()=>{allowAvatarFallback=true;check();},400);
  }
  function suspend(){
    suspended=true;
    clearTimeout(primeTimer);
    if(priming){priming=false;visual.pause();}
  }
  function recover(){
    if(document.hidden)return;
    suspended=false;
    if(started){finish();return;}
    // A decoded image may have been suspended before its promise settled.
    if(photo&&visual.complete&&visual.naturalWidth>0)entry.decoded=true;
    check();
    if(!photo&&!finished&&!started&&!mediaReady()){
      clearTimeout(primeTimer);
      primeTimer=setTimeout(primeVideo,400);
    }
  }
  signal.addEventListener('abort',()=>cancel(),{once:true,signal:listeners.signal});
  for(const event of ['glimmerdecoded','loadeddata','canplay','seeked','error'])visual.addEventListener(event,check,{signal:listeners.signal});
  avatar.addEventListener('avatarready',check,{signal:listeners.signal});
  document.addEventListener('visibilitychange',()=>document.hidden?suspend():recover(),{signal:listeners.signal});
  document.addEventListener('resume',recover,{signal:listeners.signal});
  document.addEventListener('freeze',suspend,{signal:listeners.signal});
  for(const event of ['pageshow','focus'])window.addEventListener(event,recover,{signal:listeners.signal});
  for(const event of ['pagehide','blur'])window.addEventListener(event,suspend,{signal:listeners.signal});
  // WebKit may defer the first video frame until play() is requested. Prime
  // silently behind the loading cover and pause/rewind before revealing it.
  const startButton=incoming.querySelector('[data-glimmer-start]');
  function primeVideo(){
    if(photo||finished||started||suspended||document.hidden||mediaReady())return;
    if(priming){priming=false;visual.pause();}
    priming=true;
    visual.muted=true;
    visual.play().then(check).catch(()=>{
      if(finished||started||!priming)return;
      priming=false;
      startButton.hidden=false;
    });
  }
  if(!photo){
    startButton.addEventListener('click',primeVideo,{signal:listeners.signal});
    primeTimer=setTimeout(primeVideo,900);
  }
  timeout=setTimeout(()=>{
    if(finished||started)return;
    incoming.querySelector('.glimmer-loading-text').textContent='Still loading Glimmer…';
    if(startButton)startButton.hidden=false;
  },8000);
  check();
}

// Use the browser's old/new screen snapshots so the profile list appears
// underneath the sliding viewer, without a blank intermediate screen.
function dismissGlimmer(main,direction,close){
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return close();
  const root=document.documentElement;
  if(typeof document.startViewTransition==='function'){
    root.dataset.glimmerDismiss=direction;
    try{
      const transition=document.startViewTransition(close);
      transition.ready.catch(()=>{});
      return transition.finished.catch(()=>{}).finally(()=>{delete root.dataset.glimmerDismiss;});
    }catch{delete root.dataset.glimmerDismiss;}
  }
  // Older browsers still get a short, smooth exit and a fade-in of the list.
  if(typeof main.animate!=='function')return close();
  const transform=direction==='right'?'translateX(18%)':direction==='left'?'translateX(-18%)':'translateY(18%)';
  const animation=main.animate([{transform:'none',opacity:1},{transform,opacity:.25}],{duration:180,easing:'ease-in',fill:'forwards'});
  return animation.finished.catch(()=>{}).then(async()=>{
    animation.cancel();
    await close();
    if(document.body.dataset.page==='glimmers-feed')main.animate([{opacity:.35},{opacity:1}],{duration:150,easing:'ease-out'});
  });
}

export function renderGlimmer(view,item,context,direction=0) {
  const {store,after,main,loadMedia,part,glimmerIds,glimmerAuthors,navigate}=context;
  const current=view.querySelector?.('.glimmer-slide:not(.glimmer-outgoing)');
  const pending=visualTransitions.get(view);
  // Rapid swipes during a load retain only the last revealed slide.
  const outgoing=item&&part!=='browse'&&current?(pending&&!pending.started?pending.outgoing:current):null;
  pending?.cancel(outgoing);
  stopStoryPlayback({keepMedia:Boolean(outgoing&&outgoing===current)});
  view.dispatchEvent?.(new Event('glimmerviewreset'));
  if(current&&current!==outgoing)releaseSlide(view,current,false);
  if(!outgoing)clearPreloads(view);
  const slideDirection=direction&&!matchMedia('(prefers-reduced-motion: reduce)').matches?direction:0;
  const close='<a class="story-circle" data-close-glimmer href="#glimmers/browse" aria-label="Close Glimmers">'+icon('x')+'</a>';
  if (part==='browse'||(!part&&!item)) {
    delete view.dataset.reelId;
    view.innerHTML=glimmerFeedMarkup(store);
    const posts=new Map(store.reels.map(reel=>[reel.id,reel]));
    for(const ring of view.querySelectorAll('[data-glimmer-profile]')){
      const post=posts.get(ring.dataset.glimmerProfile);
      const avatar=post.community?post.authorAvatar:{photo:'assets/acs-icon.png'};
      showAvatar(ring.querySelector('.glimmer-profile-photo'),{name:post.author||'ACS',...avatar});
    }
    return;
  }
  if (!item) {
    delete view.dataset.reelId;
    view.innerHTML='<section class="story-empty"><header class="story-head"><h2>Glimmers</h2>'+close+'</header>'+empty(store.glimmerStatus||'This glimmer could not be found.',linkButton('Browse Glimmers','#glimmers/browse','primary','back'))+'</section>';
    return;
  }
  view.dataset.reelId=item.id;
  const ids=glimmerIds?.includes(item.id)?glimmerIds:undefined;
  const authorOrder=glimmerAuthors??glimmerAuthorOrder(store.reels,store.viewed);
  const sequence=()=>glimmerSequence(store.reels,ids,authorOrder);
  const neighbors=step=>{
    const live=sequence();
    const index=live.findIndex(r=>r.id===item.id);
    return index>=0?live[index+step]:undefined;
  };
  const {position,total}=glimmerProgress(store.reels,item);
  const ago=glimmerAge(item.created);
  const contents='<div class="glimmer-visual"></div><header class="story-head"><div class="story-identity"><span data-avatar-slot></span><div class="story-author-info"><strong class="story-author" title="'+esc(item.author||'ACS')+'">'+esc(item.author||'ACS')+'</strong><span class="story-age">'+ago+' · '+position+'/'+total+'</span></div></div><a class="story-circle" href="#new-glimmer" aria-label="Share a glimmer">'+icon('plus')+'</a>'+close+'</header><div class="story-progress" role="group"></div><div class="glimmer-rail">'+(item.community?'<button class="story-circle" data-glimmer-like aria-pressed="false" aria-label="React with heart" disabled>'+icon('heart')+'<span data-heart-count hidden></span></button><button class="story-circle" data-glimmer-comments aria-label="Comments" aria-haspopup="dialog">'+icon('message')+'<span data-comment-count aria-hidden="true" hidden></span></button>':'')+shareLinkButton('#glimmers/'+item.id,item.caption||item.title||'Glimmer',{className:'story-circle'})+'</div>';
  const overlay='<section class="story-bottom glimmer-overlay"><p class="reel-caption">'+glimmerTagText((item.community?item.caption:item.title)||'',item.tags)+esc(taggedCaption(item.tags))+'</p><details class="glimmer-extras"><summary>Options'+(item.soundtrack?' · Soundtrack':'')+'</summary>'+reelSoundtrack(item.soundtrack)+'<div class="story-actions">'+(item.canViewActivity?'<button class="button outline" type="button" data-glimmer-activity>View activity</button>':'')+(item.community?'<button class="button outline" type="button" data-report-reel>Report</button>':'')+(item.community?'':adminEditLink('media','recordings/'+item.id,'Edit recording'))+(item.canEdit?'<button class="button outline" type="button" data-edit-reel>Edit</button>':'')+(item.canRemove?iconButton('trash','Delete',{danger:true,attributes:'data-remove-reel'}):'')+'</div></details><p id="play-message" data-glimmer-message class="play-message" role="status"></p></section>';
  const loading='<div class="glimmer-loading"><div class="glimmer-loading-center"><div class="glimmer-loading-status" role="status"><span class="glimmer-loading-logo"><img src="assets/acs-icon.png" alt=""></span><span class="glimmer-loading-text">Loading Glimmer…</span></div>'+(item.photo?'':'<button class="button outline" type="button" data-glimmer-start hidden>Play video</button>')+'</div></div>';
  let story=outgoing?.parentElement;
  if(!story){
    story=document.createElement('section');story.className='story-top glimmer-immersive';
    view.replaceChildren(story);
  }
  if(outgoing){
    outgoing.classList.add('glimmer-outgoing');
    outgoing.setAttribute('aria-hidden','true');outgoing.inert=true;
    outgoing.querySelector('.glimmer-visual')?.firstElementChild?.classList.remove('reel-photo','glimmer-video');
    outgoing.querySelector('[data-glimmer-message]')?.removeAttribute('id');
    outgoing.querySelectorAll('audio').forEach(audio=>audio.pause());
  }
  const pool=poolFor(view,story),entry=takeEntry(pool,item);
  const slide=document.createElement('div');slide.className='glimmer-slide glimmer-waiting';
  slide.innerHTML=contents+overlay+loading;
  slide.querySelector('.glimmer-visual').setAttribute('aria-busy','true');
  slide.querySelector('.glimmer-visual').append(entry.visual);
  slide.querySelector('[data-avatar-slot]').replaceWith(entry.avatar);
  slideEntries.set(slide,entry);
  story.prepend(slide);
  after.querySelector('[data-reel-track]')?.pause();
  after.replaceChildren();
  const visual=entry.visual,stepsController=new AbortController();
  let playbackReady=false,recorded=false;
  const recordView=()=>{
    if(!playbackReady||recorded||entry.failed||document.hidden)return;
    if(entry.photo?visual.complete&&visual.naturalWidth>0:visual.readyState>=2){
      recorded=true;store.markSeen(item);
    }
  };
  document.addEventListener('visibilitychange',recordView,{signal:stepsController.signal});
  for(const event of ['glimmerdecoded','loadeddata','playing'])visual.addEventListener(event,recordView,{signal:stepsController.signal});
  function showError(){
    slide.querySelector('[data-glimmer-message]').textContent='This glimmer could not be opened.';
  }
  visual.addEventListener('error',showError,{once:true,signal:stepsController.signal});
  if(entry.failed)showError();
  function updateProgress(){
    const progress=glimmerProgress(store.reels,item);
    syncGlimmerProgress(slide.querySelector('.story-progress'),progress);
    slide.querySelector('.story-age').textContent=glimmerAge(item.created)+' · '+progress.position+'/'+progress.total;
  }
  updateProgress();
  function anticipate(){
    preloadAdjacent(view,story,glimmerPreloadTargets(store.reels,store.viewed,item,ids,authorOrder),
      [slide,story.querySelector('.glimmer-outgoing')].filter(Boolean));
  }
  view.addEventListener('glimmerfeedchange',()=>{updateProgress();anticipate();},{signal:stepsController.signal});
  view.addEventListener('glimmerstep',event=>{
    const next=event.detail.item;
    const slide=glimmerAuthorKey(item)!==glimmerAuthorKey(next)?event.detail.direction:0;
    renderGlimmer(view,next,{...context,part:next.id,glimmerIds:event.detail.glimmerIds,glimmerAuthors:event.detail.glimmerAuthors??authorOrder},slide);
  },{signal:stepsController.signal});
  view.addEventListener('glimmerviewreset',()=>stepsController.abort(),{once:true,signal:stepsController.signal});
  let dismissing=false;
  const dismiss=direction=>{
    if(dismissing)return;
    dismissing=true;
    void Promise.resolve(dismissGlimmer(main,direction,()=>navigate({destination:'#glimmers/browse',waitForRender:true})))
      .catch(()=>{}).finally(()=>{dismissing=false;});
  };
  for(const link of slide.querySelectorAll('[data-close-glimmer]'))link.onclick=event=>{
    if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();dismiss('down');
  };
  wireStoryPlayback(slide,item,()=>neighbors(-1),()=>neighbors(1),main,(next,stepDirection)=>{
    if(dismissing)return;
    if(!next){dismiss('down');return;}
    navigate({destination:'#glimmers/'+next.id,glimmerIds:ids,glimmerAuthors:authorOrder,glimmerDirection:stepDirection});
  },direction=>{
    if(dismissing)return;
    const posts=glimmerAuthorPlayback(store.reels,store.viewed,item,direction,authorOrder);
    if(posts.length){
      const next=posts[0];
      const queue=glimmerPlaybackWithAuthor(store.reels,store.viewed,next,sequence().map(post=>post.id),authorOrder);
      navigate({destination:'#glimmers/'+next.id,glimmerIds:queue.map(post=>post.id),glimmerAuthors:authorOrder,glimmerDirection:direction});
    }
    else dismiss(direction<0?'right':'left');
  },{ready:()=>playbackReady});
  wireCommunityReel(slide,item,loadMedia);
  anticipate();
  for(const event of ['visibilitychange','resume'])document.addEventListener(event,anticipate,{signal:stepsController.signal});
  window.addEventListener('online',anticipate,{signal:stepsController.signal});
  window.addEventListener('pageshow',anticipate,{signal:stepsController.signal});
  view.addEventListener('panelhide',()=>{
    stepsController.abort();
    stopStoryPlayback();
    releaseSlide(view,slide,false);
    clearPreloads(view);
  },{once:true,signal:stepsController.signal});
  transitionGlimmer(view,outgoing,slide,entry,slideDirection,stepsController.signal,()=>{
    playbackReady=true;
    recordView();
    slide.dispatchEvent(new Event('glimmerready'));
  });
}
export function renderGlimmerList(panel,archive,glimmer=''){
  if(archive)return renderPrivateArchive(panel);
  panel.innerHTML=heading('Glimmer reports')+
    (glimmer?linkButton('All Glimmer reports','#glimmer-reports','outline','back'):'');
  api('glimmers/reports'+(glimmer?'?glimmer='+encodeURIComponent(glimmer):'')).then(data=>{
    if(!panel.isConnected)return;
    const items=data.reels||data.reports;
    panel.innerHTML+=items.length?stack(items.map(r=>row({title:r.title||r.reason,href:'#glimmers/'+(r.id||r.reel_id),glyph:'video'})).join('')):empty('Nothing here yet.');
  }).catch(e=>{if(panel.isConnected)panel.textContent=e.message;});
}

async function renderPrivateArchive(panel){
  panel.innerHTML=heading('My Glimmer archive','Only you can see your archived Glimmers. Posts leave the active feed after 24 hours.')+
    linkButton('Back to Glimmers','#glimmers/browse','outline','back')+
    '<div data-archive-list class="stack"></div><p data-archive-status role="status"></p><button class="button outline" data-archive-more hidden>Load more</button>';
  const list=panel.querySelector('[data-archive-list]'),status=panel.querySelector('[data-archive-status]'),more=panel.querySelector('[data-archive-more]');
  let offset=0;
  async function load(){
    more.disabled=true;
    status.textContent='Loading archive…';
    try{
      const data=await api('glimmers/archive?offset='+offset);
      if(!list.isConnected)return;
      for(const item of data.reels){
        const card=document.createElement('details');
        card.className='card';
        card.innerHTML='<summary>'+esc(item.title)+' · '+esc(new Date(item.created).toLocaleDateString())+'</summary><div class="stack"><p>'+esc(item.caption)+'</p><div data-archive-media></div><button class="button danger" type="button">Delete permanently</button></div>';
        const media=card.querySelector('[data-archive-media]');
        card.addEventListener('toggle',()=>{
          if(!card.open){media.querySelector('video')?.pause();return;}
          if(media.childNodes.length)return;
          if(item.mediaUnavailable){media.textContent='Original media is no longer available.';return;}
          const visual=document.createElement(item.photo?'img':'video');
          visual.src=item.photo||item.video;
          visual.style.cssText='max-width:100%;max-height:65vh;object-fit:contain';
          if(item.photo)visual.alt=item.title;
          else {visual.controls=true;visual.playsInline=true;visual.preload='metadata';}
          visual.addEventListener('error',()=>{media.textContent='Original media is unavailable.';},{once:true});
          media.append(visual);
        });
        card.querySelector('button').onclick=async event=>{
          if(!await confirmAction('Permanently delete this archived Glimmer?'))return;
          const button=event.target;button.disabled=true;
          try{await api('glimmers/'+item.id,{method:'DELETE'});if(list.isConnected)await renderPrivateArchive(panel);}
          catch(e){status.textContent=e.message;button.disabled=false;}
        };
        list.append(card);
      }
      status.textContent=list.children.length?'':'No archived Glimmers yet.';
      offset=data.nextOffset;
      more.hidden=offset==null;
    }catch(e){status.textContent=e.message;more.hidden=false;}
    finally{more.disabled=false;}
  }
  more.onclick=load;
  await load();
}
