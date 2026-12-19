import {eventText} from './components.js';
import {adminEditLink,esc,linkButton,icon,localDateKey,deviceAccountId,iconButton,shareLinkButton,bindImageTitleFallback,showDialog} from '../ui.js';
import {homePhotoPreview,homePhotoPosition} from './image-upload.js';
import {api} from '../api.js';
import {createPhotoViewer,bindPhotoPreviews} from './photo-viewer.js';
import {syncContent} from '../account-content.js';
import {loadTodayScripture,openPersonalScriptureSchedule,scriptureChapterLinks,scriptureFigures} from './scripture-schedule.js';
const originalPhoto='/assets/acs-intro.jpg';
const defaultPhoto={id:'original',src:originalPhoto};
const photoDuration=7000;
export function dashboard(){
  return `<section class="daily home-summary" aria-label="Welcome">
    <img class="home-welcome-photo" width="1280" height="720" alt="" decoding="async">
    <button class="home-photo-open" type="button" aria-label="Enlarge welcome photo" aria-haspopup="dialog" data-photo-open disabled></button>
    <div class="home-welcome-copy"><h1 data-daily-greeting></h1><time class="home-welcome-clock" data-local-clock></time></div>
    <div class="home-photo-edit">${adminEditLink('media','home-photos','Edit welcome photo')}</div>
    <div class="home-photo-controls" id="home-photo-controls" role="group" aria-label="Welcome photos" hidden>
      <button class="button outline" type="button" data-photo-step="-1" aria-label="Previous photo" title="Previous photo">${icon('back')}</button>
      <button class="button outline" type="button" data-photo-pause aria-label="Pause photo rotation">${icon('pause')}</button>
      <button class="button outline" type="button" data-photo-step="1" aria-label="Next photo" title="Next photo">${icon('next')}</button>
    </div><div class="home-photo-countdown" aria-hidden="true" hidden><span></span></div>
    <span class="sr-only" data-photo-status role="status"></span>
  </section>`;
}
export function homeScripture(){
  return `<section class="panel daily-verse home-scripture" data-home-section="scripture"><div class="section-head"><p class="eyebrow">Scripture for today</p>${adminEditLink('reading','home-scripture','Edit shared Scripture for today')}
    ${deviceAccountId?iconButton('calendar','Schedule',{attributes:'data-personal-scripture aria-haspopup="dialog"'}):''}
    <a class="icon-button compact-action" href="#bible" aria-label="Read Bible" title="Read Bible">${icon('book')}</a></div><div data-daily-passages>Loading Scripture…</div>
  <div class="home-scripture-actions"><button type="button" class="button outline" data-start-seven-minutes aria-haspopup="dialog">Seven Minutes with the Lord</button>
    ${iconButton('fullscreen','Full screen Scripture for today',{attributes:'data-scripture-fullscreen aria-haspopup="dialog" disabled'})}
    <time class="muted" data-last-seven-minutes hidden></time></div></section>`;
}
export function homeEvents(){return '<section class="block home-events" data-home-section="events"><div class="section-head"><h2>Upcoming events</h2>'+linkButton('View all','#events','text-button')+'</div><div data-daily-events>Loading events…</div></section>';}
const eventDay=new Intl.DateTimeFormat(undefined,{weekday:'short',month:'short',day:'numeric'});
const eventTime=new Intl.DateTimeFormat(undefined,{timeStyle:'short'});
function homeEventDate(start,now){
  const tomorrow=new Date(now);
  tomorrow.setDate(tomorrow.getDate()+1);
  const day=localDateKey(new Date(start));
  const label=day===localDateKey(now)?'Today':day===localDateKey(tomorrow)?'Tomorrow':eventDay.format(start);
  return '<time datetime="'+new Date(start).toISOString()+'">'+esc(label+' · '+eventTime.format(start))+'</time>';
}
function homeEventCard(event,now,featured){
  const href='#events/'+event.id;
  const when=homeEventDate(event.starts,now);
  const location=event.location?'<span>'+esc(event.location)+'</span>':'';
  const hideTitle=event.graphic&&event.hideListTitle;
  const titleAttributes=' data-card-title'+(hideTitle?' class="sr-only"':'');
  const artwork=event.graphic&&(featured||hideTitle)?'<img class="'+(featured?'home-featured-artwork':'home-row-artwork')+
    '" data-card-artwork src="'+esc(event.graphic)+'" alt="'+esc(event.graphicAlt??'')+'" decoding="async">':'';
  const details=event.details?'<p class="home-event-details">'+eventText(event.details)+'</p>':'';
  if(!featured)return '<article class="list-row home-event-row" data-artwork-card><a class="home-event-link" href="'+esc(href)+'">'+artwork+
    '<strong'+titleAttributes+'>'+esc(event.title)+'</strong>'+
    '<span class="home-event-meta">'+when+location+'</span></a>'+details+'</article>';
  const canRsvp=event.rsvpDeadline==null||event.rsvpDeadline>now.getTime();
  const label=event.hasRsvpForm&&!event.response&&canRsvp?'RSVP':'View event';
  const meta=location+(event.response==='going'?'<strong>Going</strong>':'');
  return '<article class="panel home-featured-event" data-artwork-card>'+(artwork?'<button class="photo-preview home-featured-preview" type="button" data-view-photo aria-haspopup="dialog" aria-label="View graphic for '+esc(event.title)+'">'+artwork+'</button>':'')+
    '<div class="home-featured-content"><div><p class="home-event-time">'+when+'</p><h3'+titleAttributes+'>'+esc(event.title)+'</h3>'+
    (meta?'<p class="home-event-meta">'+meta+'</p>':'')+details+'</div>'+
    '<div class="form-actions">'+linkButton(label,href,'primary home-event-link')+adminEditLink('events','events/'+event.id,'Edit event')+shareLinkButton(href,event.title,{label:'Share event link'})+'</div></div></article>';
}
function wireClock(root,updatePhotos) {
  const clock=root.querySelector('[data-local-clock]');
  const greeting=root.querySelector('[data-daily-greeting]');
  let timer;
  function update() {
    clearTimeout(timer);
    const now=new Date();
    const hour=now.getHours();
    const message='Good '+(hour<12?'morning':hour<18?'afternoon':'evening')+'.';
    if (greeting.textContent!==message) greeting.textContent=message;
    clock.dateTime=now.toISOString();
    clock.textContent=eventDay.format(now)+' · '+eventTime.format(now);
    clock.title=now.toLocaleString(undefined,{dateStyle:'full',timeStyle:'short'});
    updatePhotos(now);
    if (!document.hidden) timer=setTimeout(update,60000-now.getTime()%60000);
  }
  document.addEventListener('visibilitychange',update);
  window.addEventListener('pageshow',update);
  root.addEventListener('panelhide',()=>{
    clearTimeout(timer);
    document.removeEventListener('visibilitychange',update);
    window.removeEventListener('pageshow',update);
  },{once:true});
  update();
}
function wireWelcomePhotos(root){
  const welcome=root.querySelector('.home-summary');
  let image=welcome.querySelector('.home-welcome-photo');
  const opener=welcome.querySelector('[data-photo-open]');
  const controls=welcome.querySelector('.home-photo-controls');
  const progress=welcome.querySelector('.home-photo-countdown');
  const pause=controls.querySelector('[data-photo-pause]');
  const status=welcome.querySelector('[data-photo-status]');
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const lifetime=new AbortController();
  const options={signal:lifetime.signal};
  let photos,carousel,sources=[],index=0,playing=!motion.matches,countdown,hovering=false,focused=false;
  const previewKey='acs-home-photo-previews';
  let savedPreviews={};
  try{savedPreviews=JSON.parse(localStorage.getItem(previewKey))??{};}catch{}
  let displayRequest=0,loading=false,preloaded,centerLine,displayedPhoto,allowOriginalFallback=true;
  function align(){
    image.style.objectPosition='center '+homePhotoPosition(centerLine,image.clientWidth,image.clientHeight,image.naturalWidth,image.naturalHeight)+'%';
  }
  function watchImage(){
    image.addEventListener('load',align,options);
    align();
  }
  const resize=new ResizeObserver(align);
  resize.observe(welcome);
  watchImage();
  // Uploaded photos come in screen-sized copies (1280 or 2560 px wide); the viewer opens the original.
  function fitted(src){
    if(!src.startsWith('/api/home-photos/'))return src;
    const pixels=Math.max(welcome.clientWidth,320)*Math.min(devicePixelRatio||1,3);
    return src+'?w='+(pixels>1280?2560:1280);
  }
  function loadFull(src,priority='auto'){
    const full=image.cloneNode(false);
    full.removeAttribute('src');
    full.classList.remove('is-preview','is-entering');
    full.fetchPriority=priority;
    full.dataset.photo=src;
    full.src=fitted(src);
    return {src,full,ready:full.decode().then(()=>full,()=>null)};
  }
  // The decoded photo fades in over whatever is showing (the soft preview or the previous photo),
  // which is removed once the fade ends. Reduce Motion swaps at once.
  function swapIn(full){
    const old=image;
    image=full;
    if(motion.matches||!old.getAttribute('src')){old.replaceWith(full);return;}
    full.classList.add('is-entering');
    old.after(full);
    let removed=false;
    const done=()=>{if(removed)return;removed=true;old.remove();full.classList.remove('is-entering');};
    full.addEventListener('animationend',done,{once:true});
    setTimeout(done,900);
  }
  function preloadNext(){
    if(sources.length<2)return;
    const src=sources[(index+1)%sources.length].src;
    if(preloaded?.src!==src)preloaded=loadFull(src,'low');
  }
  function clearPhoto(){
    image.removeAttribute('src');
    opener.disabled=true;
    displayedPhoto=undefined;
    const edit=welcome.querySelector('.home-photo-edit a');
    if(edit)edit.hash='admin/home-photos';
  }
  async function show(announce=false){
    const request=++displayRequest;
    const photo=sources[index];
    if(!photo){
      loading=false;
      return;
    }
    const preview=photo.preview??(photo.src===originalPhoto?'/assets/acs-intro-preview.jpg':savedPreviews[photo.src]);
    const active=()=>!lifetime.signal.aborted&&request===displayRequest;
    loading=true;
    syncRotation();
    const pending=preloaded?.src===photo.src?preloaded:loadFull(photo.src,'high');
    preloaded=undefined;
    pending.full.fetchPriority='high';
    // Only the first photo needs a placeholder. Keep the current photo sharp
    // during later transitions, even if the next download takes longer.
    const placeholder=opener.disabled&&preview?setTimeout(()=>{
      if(active()){displayedPhoto=photo;centerLine=photo.centerLine;image.classList.add('is-preview');image.src=preview;align();}
    },180):undefined;
    let full=await pending.ready;
    clearTimeout(placeholder);
    if(!active())return;
    if(!full&&!preview&&photo.src!==originalPhoto&&allowOriginalFallback){
      full=await loadFull(originalPhoto).ready;
      if(!active())return;
    }
    if(full){
      swapIn(full);
      centerLine=full.dataset.photo===photo.src?photo.centerLine:null;
      watchImage();
      opener.disabled=false;
      if(!preview&&full.dataset.photo===photo.src){
        try{
          savedPreviews[photo.src]=homePhotoPreview(full);
          localStorage.setItem(previewKey,JSON.stringify(savedPreviews));
        }catch{/* The full photo remains usable when device storage is unavailable. */}
      }
    }else if(preview){
      centerLine=photo.centerLine;
      image.classList.add('is-preview');
      image.src=preview;
      align();
      opener.disabled=true;
    }
    if(full||preview){
      displayedPhoto=photo;
      const edit=welcome.querySelector('.home-photo-edit a');
      if(edit)edit.hash='admin/home-photos/'+(photo.id??'original');
      if(announce)status.textContent='Photo '+(index+1)+' of '+sources.length;
    }
    loading=false;
    if(countdown)countdown.currentTime=0;
    preloadNext();
    syncRotation();
  }
  function syncRotation(){
    const label=playing?'Pause photo rotation':'Play photo rotation';
    if(pause.getAttribute('aria-label')!==label){
      pause.innerHTML=icon(playing?'pause':'play');
      pause.setAttribute('aria-label',label);
    }
    pause.title=label;
    if(!countdown)return;
    if(playing&&!loading&&!document.hidden&&!hovering&&!focused&&!viewer.openState){
      if(countdown.currentTime>=photoDuration)step(1);
      else countdown.play();
    }else countdown.pause();
  }
  function step(direction,announce=false){
    index=(index+direction+sources.length)%sources.length;
    show(announce);
  }
  controls.querySelectorAll('[data-photo-step]').forEach(button=>{
    button.onclick=()=>step(Number(button.dataset.photoStep),true);
  });
  pause.onclick=()=>{playing=!playing;syncRotation();};
  const viewer=createPhotoViewer(root,{label:'Welcome photo',filename:'acs-welcome-photo',fallback:originalPhoto,onClose:syncRotation});
  function setControlsVisible(visible){
    const carousel=sources.length>1;
    controls.hidden=!carousel||!visible;
    opener.setAttribute('aria-label',carousel&&controls.hidden?'Show welcome photo controls':'Enlarge welcome photo');
    if(carousel){
      opener.setAttribute('aria-controls',controls.id);
      opener.setAttribute('aria-expanded',String(!controls.hidden));
    }else{
      opener.removeAttribute('aria-controls');
      opener.removeAttribute('aria-expanded');
    }
    if(carousel&&controls.hidden)opener.removeAttribute('aria-haspopup');
    else opener.setAttribute('aria-haspopup','dialog');
  }
  opener.onclick=()=>{
    if(sources.length>1&&controls.hidden){
      setControlsVisible(true);
      return;
    }
    const fitted=image.dataset.photo&&displayedPhoto?.src===image.dataset.photo;
    viewer.open(fitted?image.dataset.photo:image.currentSrc||image.src,opener,undefined,undefined,fitted?image.currentSrc||image.src:null);
    syncRotation();
  };
  document.addEventListener('click',event=>{
    if(!controls.hidden&&!event.composedPath().includes(welcome)&&!viewer.openState)setControlsVisible(false);
  },options);
  welcome.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!controls.hidden){
      event.preventDefault();
      opener.focus();
      setControlsVisible(false);
    }
  },options);
  welcome.addEventListener('pointerenter',event=>{if(event.pointerType==='mouse'){hovering=true;syncRotation();}},options);
  welcome.addEventListener('pointerleave',()=>{hovering=false;syncRotation();},options);
  welcome.addEventListener('focusin',event=>{focused=event.target!==opener||opener.matches(':focus-visible');syncRotation();},options);
  welcome.addEventListener('focusout',event=>{
    focused=welcome.contains(event.relatedTarget);
    if(!focused)syncRotation();
  },options);
  motion.addEventListener('change',()=>{playing=!motion.matches;syncRotation();},options);
  root.addEventListener('panelhide',()=>{lifetime.abort();resize.disconnect();preloaded=undefined;viewer.close();countdown?.cancel();},{once:true});
  function updateSources(now){
    if(!photos)return;
    const time=String(now.getHours()).padStart(2,'0')+':'+String(now.getMinutes()).padStart(2,'0');
    const scheduled=photos.filter(({displayHours:hours})=>{
      if(!hours)return false;
      const {start,end}=hours;
      return start<end?start<=time&&time<end:start<=time||time<end;
    });
    const eligible=scheduled.length?scheduled:photos.filter(photo=>!photo.displayHours);
    const next=carousel?eligible:eligible.slice(0,1);
    if(next.length===sources.length&&next.every((photo,i)=>photo===sources[i])){
      syncRotation();
      return;
    }
    const current=sources[index];
    const controlsVisible=!controls.hidden;
    sources=next;
    index=Math.max(0,sources.indexOf(current));
    if(preloaded&&!sources.some(photo=>photo.src===preloaded.src))preloaded=undefined;
    if(displayedPhoto&&!sources.includes(displayedPhoto))clearPhoto();
    setControlsVisible(controlsVisible);
    status.textContent='';
    countdown?.cancel();
    countdown=undefined;
    progress.hidden=sources.length<2;
    if(!progress.hidden){
      countdown=progress.firstElementChild.animate(
        [{transform:'scaleX(1)'},{transform:'scaleX(0)'}],{duration:photoDuration,fill:'both'}
      );
      countdown.onfinish=syncRotation;
    }
    if(sources[index]!==current)show();
    else preloadNext();
    syncRotation();
  }
  api('home-photos',{signal:lifetime.signal}).catch(()=>null).then(config=>{
    if(lifetime.signal.aborted||!root.isConnected)return;
    photos=Array.isArray(config?.photos)&&config.photos.length?[...config.photos]:[defaultPhoto];
    carousel=config?.mode==='carousel';
    allowOriginalFallback=!photos.some(photo=>photo.id==='original'&&photo.displayHours);
    savedPreviews=Object.fromEntries(photos.filter(photo=>!photo.preview&&savedPreviews[photo.src]).map(photo=>[photo.src,savedPreviews[photo.src]]));
    // Shuffle once so the relative order stays stable as photos enter and leave the rotation.
    for(let i=carousel?photos.length-1:0;i>0;i--){
      const j=Math.floor(Math.random()*(i+1));
      [photos[i],photos[j]]=[photos[j],photos[i]];
    }
    updateSources(new Date());
  }).catch(()=>{});
  return updateSources;
}
function wireScripture(root){
  const readings=root.querySelector('[data-daily-passages]');
  const edit=root.querySelector('[data-personal-scripture]');
  const fullscreen=root.querySelector('[data-scripture-fullscreen]');
  const lifetime=new AbortController();
  let generation=0,timer,day,presentation;
  let current;
  function updatePassage(scripture,links=[]){
    current=scripture;
    readings.innerHTML=scriptureFigures(current,links);
    fullscreen.disabled=!current.reference;
    if(presentation)presentation.dialog.querySelector('[data-presented-passages]').innerHTML=scriptureFigures(current);
  }
  function closePresentation(restore=true){
    const state=presentation;
    if(!state)return;
    presentation=null;
    document.removeEventListener('fullscreenchange',state.fullscreenChanged);
    if(state.dialog.open)state.dialog.close();
    state.dialog.remove();
    if(state.native&&document.fullscreenElement===document.documentElement)document.exitFullscreen().catch(()=>{});
    if(restore&&fullscreen.isConnected&&!root.hidden)fullscreen.focus({preventScroll:true});
  }
  fullscreen.onclick=async()=>{
    if(presentation||fullscreen.disabled||lifetime.signal.aborted)return;
    const dialog=document.createElement('dialog');
    dialog.className='scripture-fullscreen';
    dialog.setAttribute('aria-label','Scripture for today');
    dialog.innerHTML=`<header class="scripture-fullscreen-header"><p class="eyebrow">Scripture for today</p>
      ${iconButton('x','Exit full screen Scripture',{attributes:'data-exit-scripture autofocus'})}</header>
      <div class="scripture-fullscreen-scroll" tabindex="0" aria-label="Daily passage"><div data-presented-passages>${scriptureFigures(current)}</div></div>`;
    const state=presentation={dialog,native:false,fullscreenChanged:()=>{
      if(presentation===state&&state.native&&!document.fullscreenElement)closePresentation();
    }};
    dialog.querySelector('[data-exit-scripture]').onclick=()=>closePresentation();
    dialog.addEventListener('cancel',event=>{event.preventDefault();closePresentation();});
    dialog.addEventListener('close',()=>{if(presentation===state)closePresentation();},{once:true});
    root.append(dialog);
    const documentRoot=document.documentElement;
    if(!document.fullscreenElement&&documentRoot.requestFullscreen){
      try{await documentRoot.requestFullscreen();state.native=true;}catch{}
    }
    if(presentation!==state){
      if(state.native&&document.fullscreenElement===documentRoot)document.exitFullscreen().catch(()=>{});
      return;
    }
    document.addEventListener('fullscreenchange',state.fullscreenChanged);
    showDialog(dialog);
  };
  function refreshDate(){
    clearTimeout(timer);
    if(document.hidden)return;
    if(day!==localDateKey())void render();
    const next=new Date();
    next.setHours(24,0,0,0);
    timer=setTimeout(refreshDate,Math.max(100,next-Date.now()+50));
  }
  async function render(){
    day=localDateKey();
    const request=++generation;
    try{
      const scripture=await loadTodayScripture({signal:lifetime.signal});
      const links=await scriptureChapterLinks(scripture.reference).catch(()=>[]);
      if(request===generation&&!lifetime.signal.aborted){
        updatePassage(scripture,links);
      }
    }catch{if(request===generation&&!lifetime.signal.aborted)updatePassage({text:'Open the Bible to read today.',reference:''});}
  }
  if(edit)edit.onclick=()=>openPersonalScriptureSchedule(edit);
  window.addEventListener('acs-account-content',event=>{if(event.detail==='scripture')void render();},{signal:lifetime.signal});
  document.addEventListener('visibilitychange',refreshDate,{signal:lifetime.signal});
  window.addEventListener('online',()=>void render(),{signal:lifetime.signal});
  root.addEventListener('panelhide',()=>{clearTimeout(timer);lifetime.abort();closePresentation(false);},{once:true});
  refreshDate();
  void syncContent('scripture');
}
export function wireDashboard(root){
  wireClock(root,wireWelcomePhotos(root));
  void wireScripture(root);
  const el=root.querySelector('[data-daily-events]');
  bindImageTitleFallback(el);
  bindPhotoPreviews(el,root);
  const lifetime=new AbortController();
  let pending=false,loaded=false;
  async function loadEvents(){
    if(pending)return;
    pending=true;
    try{
      const {events}=await api('events?view=home',{signal:lifetime.signal});
      if(lifetime.signal.aborted||!el.isConnected)return;
      const now=new Date();
      const upcoming=events.filter(event=>event.published!==0&&(event.starts>=now||event.ends>now)).slice(0,3);
      el.innerHTML=upcoming.length?upcoming.map((event,index)=>homeEventCard(event,now,index===0)).join(''):
        '<p class="muted">No upcoming events.</p>';
      loaded=true;
    }catch{
      if(!loaded&&!lifetime.signal.aborted)el.textContent='Events unavailable.';
    }finally{pending=false;}
  }
  window.addEventListener('online',loadEvents,{signal:lifetime.signal});
  root.addEventListener('panelhide',()=>lifetime.abort(),{once:true});
  void loadEvents();
}
