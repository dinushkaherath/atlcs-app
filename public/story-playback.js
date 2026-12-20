import {keyboardShortcutsEnabled} from './ui.js';
let storyCleanup=()=>{};
// One two-finger sideways swipe moves once: a trackpad keeps sending wheel events after the fingers
// lift, so a new swipe starts only after the wheel has been quiet for a moment.
const wheelQuiet=220;
let wheelLast=-Infinity,wheelDone=false;
export function stopStoryPlayback({keepMedia=false}={}){storyCleanup(keepMedia);storyCleanup=()=>{};}
const holdDelay=350,swipeDistance=55,tapSlop=12;
export function wireStoryPlayback(panel,item,previous,next,main,go=r=>{location.hash=r?'glimmers/'+r.id:'glimmers/browse';},swipe=()=>{},{ready=()=>true}={}) {
  stopStoryPlayback();
  const controller=new AbortController(),signal=controller.signal;
  const media=item.photo?panel.querySelector('.reel-photo'):panel.querySelector('.glimmer-video');
  if(!media)return;
  const progress=panel.querySelector('.story-progress .active');
  const photo=Boolean(item.photo),photoDuration=6000;
  let manualPause=photo&&Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  let photoReady=photo&&media.complete&&media.naturalWidth>0;
  let remaining=photoDuration,pointer=null,held=false,holdTimer;
  let frame=0,last=0,lastFill,updatePause=()=>{},videoAttempt=0;
  let suspended=false,playPending=false,videoNeedsGesture=false,retryTimer,resumeProbe,retries=0,advanced=false;
  const retryDelays=[200,500,1000];
  const adjacent=direction=>{
    const target=direction<0?previous:next;
    return typeof target==='function'?target():target;
  };
  const blocked=()=>suspended||document.hidden||Boolean(document.querySelector('.morning-revival[open],#keyboard-help-dialog[open]'))||Boolean(main.querySelector('.glimmer-extras[open],.glimmer-dialog[open],.photo-viewer[open]'))||
    Boolean(document.activeElement?.matches('input,textarea,select'));

  function paintProgress() {
    if (!progress) return;
    const fraction=photo?1-remaining/photoDuration:
      Number.isFinite(media.duration)&&media.duration>0?media.currentTime/media.duration:0;
    const fill=Math.max(0,Math.min(1,fraction));
    if (fill!==lastFill) {
      progress.style.setProperty('--fill',String(fill));
      lastFill=fill;
    }
  }
  const wantsPlayback=()=>ready()&&!signal.aborted&&!blocked()&&!held&&!manualPause;
  function moving() {
    if (!wantsPlayback()||videoNeedsGesture) return false;
    if (!photo) return Boolean(progress&&!media.paused&&!media.ended&&!media.seeking&&media.readyState>=2);
    return photoReady&&remaining>0;
  }
  function onFrame(now) {
    frame=0;
    if (!moving()) return;
    // A browser may suspend its animation clock without delivering a visibility
    // event. Don't consume the remaining photo time in one background-sized frame.
    if (photo&&now-last<=1000) remaining=Math.max(0,remaining-Math.max(0,now-last));
    paintProgress();
    if (photo&&!remaining) {
      go(adjacent(1),1);
      return;
    }
    last=now;
    frame=requestAnimationFrame(onFrame);
  }
  function syncProgress() {
    paintProgress();
    if (moving()) {
      if (!frame) {
        last=performance.now();
        frame=requestAnimationFrame(onFrame);
      }
    } else if (frame) {
      cancelAnimationFrame(frame);
      frame=0;
    }
  }
  function stopFrame(){
    if(frame)cancelAnimationFrame(frame);
    frame=0;
  }
  function clearRetry(){
    clearTimeout(retryTimer);
    retryTimer=undefined;
  }
  function resetVideoAttempt(){
    ++videoAttempt;
    playPending=false;
    clearRetry();
  }
  function advanceEnded(){
    if(!photo&&media.ended&&wantsPlayback()&&!advanced){
      advanced=true;
      go(adjacent(1),1);
    }
  }
  function retryVideo(){
    if(photo||!wantsPlayback()||videoNeedsGesture||media.ended||!media.paused||retryTimer!==undefined)return;
    if(retries>=retryDelays.length){
      videoNeedsGesture=true;
      updatePause();syncProgress();
      return;
    }
    retryTimer=setTimeout(()=>{
      retryTimer=undefined;
      if(!wantsPlayback()||videoNeedsGesture||media.ended||!media.paused)return;
      ++videoAttempt;playPending=false;
      syncPlayback();
    },retryDelays[retries++]);
  }
  function syncPlayback(){
    if(!photo) {
      if(!wantsPlayback()){
        resetVideoAttempt();
        media.pause();
      }else if(media.ended){
        advanceEnded();
      }else if(media.paused&&!videoNeedsGesture&&!playPending){
        const attempt=++videoAttempt;
        playPending=true;
        media.play().then(()=>{
          if(attempt!==videoAttempt||signal.aborted)return;
          playPending=false;
          if(media.paused)retryVideo();
          else {clearRetry();retries=0;}
        }).catch(error=>{
          if(attempt!==videoAttempt||signal.aborted)return;
          playPending=false;
          if(!wantsPlayback())return;
          // A play request can be interrupted when iOS/Android suspends media.
          // It is not a manual pause; retry on return, then offer a real Play button.
          if(error?.name==='NotAllowedError'||error?.name==='NotSupportedError'){
            clearRetry();videoNeedsGesture=true;
            updatePause();syncProgress();
          }else retryVideo();
        });
        if(media.paused)retryVideo();
      }
    }
    updatePause();
    syncProgress();
  }
  function togglePlayback(){
    if(videoNeedsGesture){
      videoNeedsGesture=false;retries=0;manualPause=false;
      resetVideoAttempt();
    }else manualPause=!manualPause;
    syncPlayback();
  }
  // App switches, lock-screen interruptions and back/forward-cache restores
  // aren't delivered consistently as visibility changes on mobile browsers.
  function suspend(){
    clearTimeout(resumeProbe);
    suspended=true;
    clearPointer();
    stopFrame();
    syncPlayback();
  }
  function resume(){
    if(document.hidden)return;
    suspended=false;
    clearPointer();
    stopFrame();
    if(photo)photoReady=photoReady||(media.complete&&media.naturalWidth>0);
    else {
      resetVideoAttempt();
      retries=0;videoNeedsGesture=false;
      clearTimeout(resumeProbe);
      // Some mobile media elements still report "playing" while their clock
      // is frozen after an OS interruption. Re-prime at most once on return.
      const position=media.currentTime;
      resumeProbe=setTimeout(()=>{
        if(!wantsPlayback()||videoNeedsGesture)return;
        if(media.ended){advanceEnded();return;}
        if(media.paused){retryVideo();return;}
        if(media.seeking||media.readyState<2||Math.abs(media.currentTime-position)>.05)return;
        media.pause();
        resetVideoAttempt();
        syncPlayback();
      },900);
    }
    syncPlayback();
  }
  document.addEventListener('visibilitychange',()=>document.hidden?suspend():resume(),{signal});
  globalThis.window?.addEventListener('blur',suspend,{signal});
  globalThis.window?.addEventListener('pagehide',suspend,{signal});
  globalThis.window?.addEventListener('focus',resume,{signal});
  globalThis.window?.addEventListener('pageshow',resume,{signal});
  document.addEventListener('freeze',suspend,{signal});
  document.addEventListener('resume',resume,{signal});
  // A visible, trusted user interaction is also proof the app returned,
  // even on browsers that omit the corresponding focus event.
  main.addEventListener('pointerdown',event=>{
    if(event.isTrusted&&suspended&&!document.hidden)resume();
  },{capture:true,signal});
  document.addEventListener('acs-morning-revival',syncPlayback,{signal});
  panel.addEventListener('glimmerready',syncPlayback,{signal});
  for (const event of ['focusin','focusout','toggle','close']) {
    main.addEventListener(event,syncPlayback,{capture:true,signal});
  }
  if(photo) {
    media.addEventListener('load',()=>{photoReady=true;syncProgress();},{once:true,signal});
  } else {
    for (const event of ['loadedmetadata','durationchange','play','seeking','seeked','timeupdate']) {
      media.addEventListener(event,syncProgress,{signal});
    }
    media.addEventListener('pause',()=>{syncProgress();retryVideo();},{signal});
    media.addEventListener('playing',()=>{clearRetry();retries=0;syncProgress();},{signal});
    media.addEventListener('canplay',()=>{if(wantsPlayback()&&!videoNeedsGesture)syncPlayback();},{signal});
  }
  const pause=document.createElement('button');
  pause.type='button';
  pause.className='story-circle story-pause';
  updatePause=()=>{
    const paused=manualPause||videoNeedsGesture;
    pause.textContent=paused?'▶':'Ⅱ';
    pause.setAttribute('aria-label',photo?(paused?'Resume photo advancement':'Pause photo advancement'):(paused?'Play video':'Pause video'));
  };
  pause.addEventListener('click',togglePlayback,{signal});
  panel.querySelector('.story-head').prepend(pause);
  if(!photo) {
    media.muted=true;
    media.addEventListener('ended',()=>{syncProgress();advanceEnded();},{signal});
    const mute=document.createElement('button');
    mute.type='button';
    mute.className='story-circle';
    const label=()=>{
      mute.textContent=media.muted?'🔇':'🔊';
      mute.setAttribute('aria-label',media.muted?'Unmute video':'Mute video');
      mute.setAttribute('aria-pressed',String(!media.muted));
    };
    mute.addEventListener('click',()=>{
      if(media.muted&&media.currentTime<2)media.currentTime=0;
      media.muted=!media.muted;
      label();
    },{signal});
    label();panel.querySelector('.story-head').prepend(mute);
  }
  function clearPointer(){
    clearTimeout(holdTimer);
    const wasHeld=held;
    pointer=null;held=false;
    panel.classList.remove('glimmer-held');
    return wasHeld;
  }
  function finishPointer(){
    if(clearPointer())syncPlayback();
  }
  media.addEventListener('pointerdown',e=>{
    if(e.isPrimary===false){finishPointer();return;}
    if(e.pointerType==='mouse'&&e.button!==0)return;
    pointer={x:e.clientX,y:e.clientY,id:e.pointerId,moved:false,held:false};
    if(media.setPointerCapture&&e.pointerId!==undefined)media.setPointerCapture(e.pointerId);
    held=true;syncPlayback();
    holdTimer=setTimeout(()=>{
      if(pointer&&!pointer.moved){
        pointer.held=true;
        panel.classList.add('glimmer-held');
      }
    },holdDelay);
  },{signal});
  media.addEventListener('pointermove',e=>{
    if(!pointer||pointer.id!==e.pointerId||pointer.held)return;
    if(Math.hypot(e.clientX-pointer.x,e.clientY-pointer.y)>tapSlop){
      pointer.moved=true;
      clearTimeout(holdTimer);
    }
  },{signal});
  media.addEventListener('pointerup',e=>{
    if(!pointer||pointer.id!==e.pointerId)return;
    const {held:wasHeld,moved,x,y}=pointer;
    finishPointer();
    // Once a deliberate hold hides the chrome, that entire gesture belongs
    // to the current post. Finger movement or release cannot become a swipe.
    if(wasHeld||blocked())return;
    const dx=e.clientX-x,dy=e.clientY-y;
    const direction=Math.abs(dx)>swipeDistance&&Math.abs(dx)>Math.abs(dy)*1.2?(dx<0?1:-1):0;
    if(direction){swipe(direction);return;}
    if(dy>swipeDistance&&dy>Math.abs(dx)*1.2){go(undefined,0);return;}
    if(dy<-swipeDistance&&-dy>Math.abs(dx)*1.2){
      if(ready()){panel.querySelector('[data-glimmer-comments]')?.click();syncPlayback();}
      return;
    }
    if(moved||Math.hypot(dx,dy)>tapSlop)return;
    const {left,width}=media.getBoundingClientRect();
    const step=e.clientX<left+width/2?-1:1;
    const target=adjacent(step);
    if(target||step>0)go(target,step);
  },{signal});
  for(const type of ['pointercancel','lostpointercapture']){
    media.addEventListener(type,e=>{if(pointer?.id===e.pointerId)finishPointer();},{signal});
  }
  media.addEventListener('contextmenu',e=>e.preventDefault(),{signal});
  media.addEventListener('dragstart',e=>e.preventDefault(),{signal});
  panel.addEventListener('wheel',e=>{
    if(Math.abs(e.deltaX)<Math.abs(e.deltaY))return;
    const now=performance.now();
    if(now-wheelLast>wheelQuiet)wheelDone=false;
    wheelLast=now;
    if(wheelDone){e.preventDefault();return;}
    if(Math.abs(e.deltaX)<25||pointer?.held||blocked())return;
    e.preventDefault();wheelDone=true;swipe(e.deltaX>0?1:-1);
  },{signal,passive:false});
  document.addEventListener('keydown',e=>{if(!keyboardShortcutsEnabled()||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||blocked()||e.target?.matches?.('button,a,summary'))return;const authorDirection=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;if(authorDirection){e.preventDefault();swipe(authorDirection);return;}const direction=e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:0;const target=direction&&adjacent(direction);if(target){e.preventDefault();go(target,direction);}},{signal});
  function cleanup(keepMedia=false){
    clearPointer();stopFrame();clearTimeout(resumeProbe);resetVideoAttempt();controller.abort();
    if(!photo){
      media.pause();
      if(!keepMedia){media.removeAttribute('src');media.load();}
    }
  }
  storyCleanup=cleanup;
  syncPlayback();
  panel.addEventListener('panelhide',()=>cleanup(),{once:true,signal});
}
