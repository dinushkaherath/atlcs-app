import {playbackMeasurement} from './media-analytics.js';
import {youtubeId,YouTubeMedia} from './youtube.js';
import {keyboardShortcutsEnabled,icon, esc, time, get, put, notice} from './ui.js';
import {localRecording,publicRecording,recordingSource} from './offline-media.js';
import {bindYoutubeFloating} from './features/youtube-floating.js';

const rates=[0.25,0.5,0.75,1,1.25,1.5,1.75,2,2.5,3,3.5,4];
const playerButton=(action,label,glyph,attributes='')=>
  '<button type="button" class="icon-button" data-player="'+action+'" aria-label="'+label+'" title="'+label+'" '+attributes+'>'+icon(glyph)+'</button>';
const skipButton=(action,label,seconds,glyph)=>
  '<button type="button" class="icon-button player-skip" data-player="'+action+'" aria-label="'+label+'" title="'+label+'">'+icon(glyph)+'<span aria-hidden="true">'+seconds+'</span></button>';
const ratePicker=()=>'<select class="player-speed" data-playback-rate aria-label="Playback speed" title="Playback speed">'+
  rates.map(rate=>'<option value="'+rate+'">'+rate+'×</option>').join('')+'</select>';

export function createPlayer(items, onUpdate) {
  const stage=document.querySelector('#media-stage');
  const mini=document.querySelector('#mini');
  stage.setAttribute('role','region');
  stage.setAttribute('aria-label','Media player');
  stage.innerHTML='<div class="player-surface"><video playsinline preload="metadata"></video><div class="youtube-stage" hidden></div>'+
    '<div class="audio-stage" hidden><img data-player-art alt=""><div><p data-player-collection></p><strong data-player-title></strong></div></div></div>'+
    '<audio preload="metadata" hidden></audio>'+
    '<div class="playback-panel">'+
      '<div class="playback-timeline"><span data-player-current>0:00</span><input type="range" min="0" max="0" step="any" value="0" class="playback-seek" data-player-seek aria-label="Playback position" disabled><span data-player-duration>–:––</span></div>'+
      '<div class="playback-actions">'+
        '<div class="playback-volume">'+playerButton('mute','Mute','volume')+'<input type="range" min="0" max="1" step=".05" value="1" data-player-volume aria-label="Volume"></div>'+
        '<div class="playback-transport">'+skipButton('back','Back 10 seconds','10','back')+skipButton('back-short','Back 3 seconds','3','back')+playerButton('toggle','Play','play')+skipButton('forward-short','Forward 10 seconds','10','next')+skipButton('forward','Forward 30 seconds','30','next')+'</div>'+
        '<div class="playback-display">'+ratePicker()+playerButton('pip','Picture in picture','pip','hidden')+playerButton('fullscreen','Fullscreen','fullscreen','hidden')+playerButton('minimize','Minimize player','minimize','hidden')+'<button type="button" class="icon-button" data-youtube-drag aria-label="Hide minimized YouTube player (arrow keys move it)" title="Hide player; drag anywhere to move" hidden>'+icon('minus')+'</button>'+playerButton('expand','Open full player','fullscreen','hidden')+playerButton('collapse','Close minimized player','x','hidden')+'</div>'+
      '</div>'+
      '<div class="playback-feedback" hidden><span data-player-status role="status"></span><button type="button" data-player="retry" hidden>Retry</button></div>'+
    '</div>';
  const video=stage.querySelector('video');
  const youtubeHost=stage.querySelector('.youtube-stage');
  const youtube=new YouTubeMedia(youtubeHost);
  const youtubeFloating=bindYoutubeFloating(stage,updateTransport);
  const audio=stage.querySelector('audio');
  const artwork=stage.querySelector('[data-player-art]');
  const surface=stage.querySelector('.player-surface');
  const audioPanel=stage.querySelector('.audio-stage');
  const seekInput=stage.querySelector('[data-player-seek]');
  const timeline=seekInput.parentElement;
  const volumeInput=stage.querySelector('[data-player-volume]');
  const currentLabel=stage.querySelector('[data-player-current]');
  const durationLabel=stage.querySelector('[data-player-duration]');
  const rateInput=stage.querySelector('[data-playback-rate]');
  const feedback=stage.querySelector('.playback-feedback');
  const status=stage.querySelector('[data-player-status]');
  const retry=stage.querySelector('[data-player=retry]');
  const stageButton=action=>stage.querySelector('[data-player='+action+']');
  const history=()=>get('playback',{});
  const ordered=()=>Object.entries(history()).filter(([id])=>items.some(item=>item.id===id)).sort((a,b)=>b[1].updated-a[1].updated);
  const label=record=>record.complete?'Finished':record.position>0?'Resume at '+time(record.position):'Started';
  const mediaSession=navigator.mediaSession;
  const storedRate=get('playback-rate',1);
  let rate=rates.includes(storedRate)?storedRate:1;
  let active,element=video,mode,pending=null,touched=false,savedAt=0,visible=false,glimmer=false,restoring=false;
  let streamError=false,volume=1,muted=false,bufferTimer,sleepTimer,sleepMinutes=0,miniId,miniTime,miniProgress,miniToggle,miniBack;
  let feedbackText='',feedbackRetry=false,lastSessionPosition=0;
  let timelineFrame=0,scrubPointer=null,scrubPosition=null;
  let measurement,measuring=false;
  function sampleMeasurement(){if(measuring&&measurement&&!element.paused&&!element.seeking)measurement.sample(element.currentTime,duration(),element.playbackRate);}
  function pauseMeasurement(){measuring=false;measurement?.pause();}
  let queue=null;
  let sourceVersion=0,offlineUrl,resolving=false,playWhenReady=false;

  function duration() {
    return Number.isFinite(element.duration)&&element.duration>0?element.duration:0;
  }
  function position() {
    return Math.max(0,pending??element.currentTime);
  }
  function seekTo(seconds) {
    const length=duration();
    if (!active||!length||!Number.isFinite(seconds)) return;
    pending=null;
    restoring=false;
    touched=true;
    element.currentTime=Math.max(0,Math.min(length,seconds));
    updateTime();
  }
  function persist({complete=false, force=false}={}) {
    if (!active||glimmer||!publicRecording(active)||pending!==null||restoring||!touched||element.readyState<1||(element.ended&&!complete)) return;
    const now=Date.now();
    if (!force&&now-savedAt<900) return;
    const records=history();
    const length=duration()||active.duration||0;
    records[active.id]={position:complete?length:element.currentTime,duration:length,complete,updated:now,mode,public:true};
    if (!put('playback',records)&&!streamError) {
      notice('This browser could not save your playback position.');
      streamError=true;
    }
    savedAt=now;
  }
  function updateButton(button,label,glyph) {
    if (!button||button.getAttribute('aria-label')===label) return;
    button.setAttribute('aria-label',label);
    button.title=label;
    button.innerHTML=icon(glyph);
  }
  function pipSupported() {
    return mode==='video'&&element!==youtube&&Boolean((document.pictureInPictureEnabled&&video.requestPictureInPicture)||video.webkitSupportsPresentationMode?.('picture-in-picture'));
  }
  function pipActive() {return document.pictureInPictureElement===video||video.webkitPresentationMode==='picture-in-picture';}
  function syncPipButton(button) {
    if(!button)return;
    button.hidden=!pipSupported();
    button.disabled=video.readyState<1;
    updateButton(button,pipActive()?'Exit picture in picture':'Picture in picture','pip');
    button.setAttribute('aria-pressed',String(pipActive()));
  }
  function miniRender() {
    updateStage();
    const youtubeCompact=element===youtube&&stage.classList.contains('docked');
    mini.hidden=!active||visible||element===youtube&&(!youtubeCompact||youtubeFloating.restoreVisible);
    if (mini.hidden) return;
    const key=active.id+'|'+active.title+'|'+active.art;
    if (miniId!==key) {
      miniId=key;
      mini.innerHTML='<a class="mini-open" href="#play/'+esc(active.id)+'"><img src="'+esc(active.art)+'" alt=""><span><strong>'+esc(active.title)+'</strong><small data-mini-time></small></span></a>'+
        skipButton('back','Back 10 seconds','10','back')+playerButton('toggle','Play','play')+playerButton('pip','Picture in picture','pip','hidden')+playerButton('close','Close player','x')+
        '<progress data-mini-progress max="1" value="0" aria-hidden="true"></progress>';
      miniTime=mini.querySelector('[data-mini-time]');
      miniProgress=mini.querySelector('[data-mini-progress]');
      miniToggle=mini.querySelector('[data-player=toggle]');
      miniBack=mini.querySelector('[data-player=back]');
    }
    miniToggle.hidden=miniBack.hidden=youtubeCompact;
    syncPipButton(mini.querySelector('[data-player=pip]'));
  }
  function paintTimeline() {
    const length=duration();
    const elapsed=length?Math.min(length,scrubPosition??position()):0;
    const fraction=length?elapsed/length:0;
    if ((visible||stage.classList.contains('youtube-mini'))&&!glimmer) {
      if (scrubPointer===null) seekInput.value=elapsed;
      seekInput.style.setProperty('--played',fraction*100+'%');
      const spoken=length?time(elapsed)+' of '+time(length):'Duration unavailable';
      if (seekInput.getAttribute('aria-valuetext')!==spoken) seekInput.setAttribute('aria-valuetext',spoken);
      const shown=time(elapsed);
      if (currentLabel.textContent!==shown) currentLabel.textContent=shown;
    }
    if (miniProgress&&!mini.hidden) miniProgress.value=fraction;
  }
  function syncTimelineFrame() {
    const animate=active&&!glimmer&&!document.hidden&&!element.paused&&!element.ended&&
      !element.seeking&&element.readyState>=2&&scrubPointer===null;
    if (animate&&!timelineFrame) {
      timelineFrame=requestAnimationFrame(()=>{
        timelineFrame=0;
        paintTimeline();
        syncTimelineFrame();
      });
    } else if (!animate&&timelineFrame) {
      cancelAnimationFrame(timelineFrame);
      timelineFrame=0;
    }
  }
  function updateTime() {
    const length=duration();
    const elapsed=length?Math.min(length,position()):0;
    const reading=scrubPosition??elapsed;
    let buffered=0;
    const ranges=element.buffered;
    for (let i=0;i<ranges.length;i++) {
      if (ranges.start(i)<=reading+.25&&ranges.end(i)>=reading) buffered=ranges.end(i);
    }
    seekInput.disabled=!length;
    for (const action of ['back','back-short','forward-short','forward']) stageButton(action).disabled=!length;
    if (seekInput.max!==String(length)) seekInput.max=length;
    seekInput.style.setProperty('--buffered',(length?buffered/length*100:0)+'%');
    const endLabel=length?time(length):'–:––';
    if (durationLabel.textContent!==endLabel) {
      durationLabel.textContent=endLabel;
      timeline.style.setProperty('--timeline-clock',Math.max(4,endLabel.length)+'ch');
    }
    if (miniTime&&!mini.hidden) {
      miniBack.disabled=!length;
      miniTime.textContent=(element.ended?'Finished':element.paused?'Paused':'Playing')+' · '+time(elapsed)+(length?' / '+time(length):'');
    }
    paintTimeline();
    syncTimelineFrame();
    const now=Date.now();
    if (mediaSession&&element!==youtube&&length&&now-lastSessionPosition>850) {
      try {mediaSession.setPositionState({duration:length,position:elapsed,playbackRate:element.playbackRate});} catch {}
      lastSessionPosition=now;
    }
  }
  function resetScrub() {
    scrubPointer=null;
    scrubPosition=null;
  }
  function updateTransport() {
    const label=element.ended?'Replay':element.paused?'Play':'Pause';
    const glyph=element.paused||element.ended?'play':'pause';
    miniRender();
    updateButton(stageButton('toggle'),label,glyph);
    updateButton(miniToggle,label,glyph);
    if (mediaSession) mediaSession.playbackState=active&&element!==youtube?(element.paused?'paused':'playing'):'none';
    updateTime();
    for(const node of document.querySelectorAll('[data-autoplay-status]')){
      node.hidden=!queue;
      if(queue)node.querySelector('span').textContent='Autoplay · '+queue.title+' · '+(queue.index+1)+' / '+queue.items.length;
    }
  }
  function updateOutput() {
    const silent=element.muted||element.volume===0;
    updateButton(stageButton('mute'),silent?'Unmute':'Mute',silent?'mute':'volume');
    volumeInput.value=element.muted?0:element.volume;
    rateInput.value=String(element.playbackRate);
    const fullscreen=document.fullscreenElement===stage||video.webkitDisplayingFullscreen;
    updateButton(stageButton('fullscreen'),fullscreen?'Exit fullscreen':'Fullscreen',fullscreen?'minimize':'fullscreen');
    syncPipButton(stageButton('pip'));
    syncPipButton(mini.querySelector('[data-player=pip]'));
    stageButton('fullscreen').hidden=element===youtube||mode!=='video'||!(document.fullscreenEnabled||video.webkitEnterFullscreen);
  }
  function message(text='',canRetry=false) {
    feedbackText=text;
    feedbackRetry=canRetry;
    status.textContent=text;
    retry.hidden=!canRetry;
    feedback.hidden=!text;
    if (glimmer) {
      const target=document.querySelector('.story-bottom #play-message');
      if (target) target.textContent=text;
    }
  }
  function clearBuffering() {
    clearTimeout(bufferTimer);
    if (feedbackText==='Buffering…') message();
  }
  function youtubeVisible(){
    return !document.hidden&&(visible||stage.classList.contains('youtube-mini'));
  }
  function start() {
    if (!active) return;
    if(element===youtube&&!youtubeVisible())return;
    if(resolving){playWhenReady=true;return;}
    if(!element.getAttribute('src'))return reload(true);
    if (element.error) return reload(true);
    const expected=element;
    const source=expected.getAttribute('src');
    expected.play().catch(error=>{
      if (element===expected&&source===expected.getAttribute('src')&&error.name==='NotAllowedError') message('Select Play to start playback.');
    });
  }
  function attemptRestore() {
    if (pending===null||element.readyState<1) return;
    const target=duration()?Math.min(pending,Math.max(0,duration()-.05)):0;
    pending=null;
    if (Math.abs(element.currentTime-target)>.15) {
      restoring=true;
      element.currentTime=target;
    }
  }
  for (const media of [video,audio,youtube]) {
    const ifCurrent=handle=>()=>{if (media===element&&active) handle();};
    media.addEventListener('loadedmetadata',ifCurrent(()=>{attemptRestore();updateOutput();updateTransport();}));
    for (const event of ['durationchange','progress']) media.addEventListener(event,ifCurrent(updateTime));
    media.addEventListener('timeupdate',ifCurrent(()=>{sampleMeasurement();persist();updateTime();}));
    media.addEventListener('play',ifCurrent(()=>{
      if(media===youtube&&!youtubeVisible()){suspendYoutube();return;}
      touched=true;
      persist({force:true});
      message();
      updateTransport();
      document.querySelector('[data-reel-track]')?.play().catch(()=>{});
    }));
    media.addEventListener('playing',ifCurrent(()=>{measuring=true;sampleMeasurement();clearBuffering();updateTime();}));
    media.addEventListener('canplay',ifCurrent(()=>{clearBuffering();updateOutput();}));
    media.addEventListener('waiting',ifCurrent(()=>{
      pauseMeasurement();
      clearTimeout(bufferTimer);
      bufferTimer=setTimeout(()=>{if (media===element&&!media.paused&&!feedbackRetry) message('Buffering…');},550);
    }));
    media.addEventListener('pause',ifCurrent(()=>{
      pauseMeasurement();
      clearBuffering();
      persist({force:true});
      document.querySelector('[data-reel-track]')?.pause();
      updateTransport();
      onUpdate();
    }));
    media.addEventListener('seeking',ifCurrent(()=>{measurement?.pause();syncTimelineFrame();}));
    media.addEventListener('seeked',ifCurrent(()=>{
      measurement?.pause();
      if (restoring) restoring=false;
      else {touched=true;persist({force:true});}
      const track=document.querySelector('[data-reel-track]');
      if (track&&Number.isFinite(track.duration)&&track.duration>0) track.currentTime=media.currentTime%track.duration;
      updateTransport();
    }));
    media.addEventListener('ended',ifCurrent(()=>{
      sampleMeasurement();measurement?.end();measuring=false;
      persist({complete:true,force:true});
      updateTransport();
      onUpdate();
      if(!queue||glimmer||queue.items[queue.index]?.id!==active.id)return;
      if(queue.index+1>=queue.items.length){queue=null;updateTransport();return;}
      const previous=active.id;
      const queued=queue.items[++queue.index];
      const next=items.find(item=>item.id===queued.id);
      if(!next||!publicRecording(next)){queue=null;updateTransport();notice('Autoplay stopped because the next recording is unavailable.');return;}
      load(next,nextMode(next),0,true);
      if(visible&&location.hash==='#play/'+previous)location.hash='play/'+next.id;
    }));
    media.addEventListener('error',ifCurrent(()=>{
      pauseMeasurement();
      if (!media.getAttribute('src')) return;
      if(offlineUrl&&!active.localRecord){
        load(active,mode,position(),playWhenReady||!media.paused,{streamOnly:true});
        return;
      }
      clearBuffering();
      if(media===youtube){message('YouTube playback is unavailable. Check your connection or whether this video permits embedding.',true);updateTransport();return;}
      message(active.localRecord?'The downloaded recording couldn’t play. Remove it and download it again.':'Playback couldn’t load. Check your connection and retry.',!active.localRecord);
      updateTransport();
    }));
    media.addEventListener('volumechange',ifCurrent(()=>{
      volume=media.volume;
      muted=media.muted;
      updateOutput();
    }));
    media.addEventListener('ratechange',ifCurrent(()=>{
      measurement?.pause();
      // Native fullscreen and YouTube's own controls can change the speed too.
      const actual=media.playbackRate;
      if(!glimmer&&media.readyState>=1&&rates.includes(actual)&&actual!==rate){
        rate=actual;
        put('playback-rate',rate);
        if(media!==youtube)media.defaultPlaybackRate=rate;
      }
      updateOutput();
    }));
  }

  function updateMediaSession() {
    if (!mediaSession) return;
    if (typeof MediaMetadata!=='undefined') {
      try {
        const artwork=active?.art?[{src:new URL(active.art,location.href).href}]:[];
        mediaSession.metadata=active?new MediaMetadata({title:active.title,artist:'Atlanta Christian Students',album:active.collection||'',artwork}):null;
      } catch {}
    }
    try {mediaSession.setPositionState();} catch {}
    const actions={
      play:start,pause:()=>element.pause(),stop:stop,
      seekbackward:({seekOffset})=>seekTo(position()-(seekOffset??10)),
      seekforward:({seekOffset})=>seekTo(position()+(seekOffset??30)),
      seekto:({seekTime})=>seekTo(seekTime)
    };
    for (const [action,handler] of Object.entries(actions)) {
      try {mediaSession.setActionHandler(action,active&&element!==youtube?handler:null);} catch {}
    }
  }
  function clearSource(){
    pauseMeasurement();measurement=null;
    sourceVersion++;
    resolving=false;
    playWhenReady=false;
    element.pause();
    element.removeAttribute('src');
    element.load();
    if(offlineUrl){URL.revokeObjectURL(offlineUrl);offlineUrl=null;}
  }
  function load(item,selectedMode,initial,autoplay=false,{streamOnly=false}={}) {
    resetScrub();
    persist({force:true});
    clearBuffering();
    youtubeFloating.reset();
    clearSource();
    const version=sourceVersion;
    active=item;
    mode=selectedMode;
    // YouTube recordings always play from YouTube. Their uploaded video (kept in Google Drive) is only for downloads,
    // so a downloaded copy on this device plays instead when there is one.
    const companion=mode==='video'&&!streamOnly&&Boolean(youtubeId(item.video)&&item.companionVideo)&&publicRecording(item);
    const source=mode==='video'&&youtubeId(item.video)&&!companion?item.video:recordingSource(item,mode);
    const yt=companion?null:mode==='video'?youtubeId(source):null;
    element=yt?youtube:mode==='audio'?audio:video;
    if(publicRecording(item))measurement=playbackMeasurement(item.id,yt?'youtube':mode);
    stage.dataset.mode=mode;
    video.hidden=mode==='audio'||Boolean(yt);
    youtubeHost.hidden=!yt;
    stage.dataset.youtube=String(Boolean(yt));
    audioPanel.hidden=mode!=='audio';
    if (item.art) {
      video.poster=item.art;
      artwork.src=item.art;
    } else {
      video.removeAttribute('poster');
      artwork.removeAttribute('src');
    }
    stage.querySelector('[data-player-collection]').textContent=item.collection||'';
    stage.querySelector('[data-player-title]').textContent=item.title;
    pending=yt?null:initial>0?initial:null;
    touched=false;
    restoring=false;
    savedAt=0;
    lastSessionPosition=0;
    element.volume=volume;
    element.muted=muted;
    element.defaultPlaybackRate=element.playbackRate=glimmer?1:rate;
    updateMediaSession();
    updateOutput();
    updateTransport();
    playWhenReady=autoplay;
    function useSource(source){
      if(sourceVersion!==version)return;
      resolving=false;
      message();
      element.src=source;
      element.load();
      if(playWhenReady)start();
    }
    if(yt){message();youtube.connect(yt,initial);if(autoplay&&queue&&youtubeVisible())start();return;}
    if(streamOnly||!publicRecording(item)){useSource(source);return;}
    resolving=true;
    message('Loading recording…');
    localRecording(item,mode).then(blob=>{
      if(sourceVersion!==version)return;
      if(!blob&&companion){playYouTube(item,initial,autoplay);return;}
      if(blob)offlineUrl=URL.createObjectURL(blob);
      useSource(offlineUrl||source);
    }).catch(()=>{
      if(sourceVersion!==version)return;
      if(companion){playYouTube(item,initial,autoplay);return;}
      resolving=false;
      message('This download is no longer stored on this device.');
      updateTransport();
    });
  }
  // Switches a recording that was waiting for a downloaded copy to YouTube.
  function playYouTube(item,initial,autoplay){
    resolving=false;
    pauseMeasurement();
    element=youtube;
    if(publicRecording(item))measurement=playbackMeasurement(item.id,'youtube');
    video.hidden=true;
    youtubeHost.hidden=false;
    stage.dataset.youtube='true';
    pending=null;
    element.volume=volume;
    element.muted=muted;
    updateMediaSession();
    updateOutput();
    updateTransport();
    message();
    youtube.connect(youtubeId(item.video),initial);
    if(autoplay&&queue&&youtubeVisible())start();
  }
  function nextMode(item){
    const saved=history()[item.id]?.mode;
    return item[saved]?saved:item.video?'video':'audio';
  }
  function startQueue(title,recordings){
    const items=[...new Map(recordings.filter(item=>publicRecording(item)&&(item.audio||item.video)).map(item=>[item.id,item])).values()];
    if(!items.length)return;
    queue={title,items,index:0};
    const first=items[0];
    show(true);
    load(first,nextMode(first),0,true);
    location.hash='play/'+first.id;
  }
  function open(item,autoplay=false) {
    if(queue&&queue.items[queue.index]?.id!==item.id)queue=null;
    const record=history()[item.id];
    if (active?.id!==item.id||active.localRecord||recordingSource(active,mode)!==recordingSource(item,mode)||(glimmer&&mode!=='video'&&item.video)) {
      const nextMode=glimmer&&item.video?'video':item[record?.mode]?record.mode:item.video?'video':'audio';
      const initial=active?.id===item.id?position():record?.complete?0:record?.position;
      load(item,nextMode,initial,autoplay);
    } else {
      active=item;
      // Reopening an already mounted player is only a presentation change.
      if (autoplay&&element.paused) start();
    }
  }
  function updateStage(){
    const playingYouTube=Boolean(active&&element===youtube&&!glimmer);
    const roomBounds=window.ACSViewport?.bounds({includePlayer:true});
    const room=(roomBounds?.width??window.innerWidth)>=224&&(roomBounds?.height??window.innerHeight)>=280;
    const allowFloating=room&&!document.documentElement.hasAttribute('data-keyboard-open')&&
      !['glimmers','new-glimmer'].includes(document.body.dataset.page);
    const canFloat=playingYouTube&&!visible&&allowFloating;
    const youtubeMini=canFloat&&!youtubeFloating.tucked;
    youtubeFloating.render(canFloat);
    stageButton('minimize').hidden=!playingYouTube||!visible;
    stageButton('expand').hidden=stageButton('collapse').hidden=!youtubeMini;
    stage.classList.toggle('youtube-mini',youtubeMini);
    youtubeHost.inert=youtubeMini;
    stage.classList.toggle('docked',!visible&&!youtubeMini);
    youtubeFloating.place();
    stage.inert=!visible&&!youtubeMini;
    stage.setAttribute('aria-hidden',String(stage.inert));
    if(playingYouTube&&!youtubeVisible())suspendYoutube();
  }
  function show(isVisible,isGlimmer=false) {
    visible=isVisible;
    glimmer=isGlimmer;
    if (visible) youtubeFloating.reset();
    if (!visible||glimmer) resetScrub();
    stage.dataset.presentation=glimmer?'glimmer':'recording';
    video.controls=glimmer;
    updateStage();
    updateTransport();
  }
  function reload(autoplay) {
    if (active) load(active,mode,Math.max(position(),history()[active.id]?.position??0),autoplay);
  }
  function stop() {
    if (!active) return;
    queue=null;
    persist({force:true});
    active=null;
    youtubeFloating.reset();
    pending=null;
    resetScrub();
    clearBuffering();
    clearTimeout(sleepTimer);
    sleepMinutes=0;
    clearSource();
    updateMediaSession();
    updateTransport();
    onUpdate();
  }
  function suspendYoutube(){
    if(active&&element===youtube&&youtube.pause())message('YouTube paused. Select Play to resume.');
  }
  function updateYoutubeLayout(){
    if(active&&element===youtube)updateTransport();
  }
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) {
      suspendYoutube();
      resetScrub();
      persist({force:true});
    }
    if(active&&element===youtube)updateYoutubeLayout();
    else updateTime();
  });
  window.addEventListener('pagehide',()=>{measurement?.pause();suspendYoutube();persist({force:true});});
  window.addEventListener('pageshow',updateYoutubeLayout);
  window.addEventListener('acsviewportchange',updateYoutubeLayout);
  window.addEventListener('blur',()=>persist({force:true}));
  document.addEventListener('fullscreenchange',updateOutput);
  for (const event of ['webkitbeginfullscreen','webkitendfullscreen','webkitpresentationmodechanged','enterpictureinpicture','leavepictureinpicture']) {
    video.addEventListener(event,updateOutput);
  }
  seekInput.addEventListener('pointerdown',event=>{
    if (event.button!==0||!event.isPrimary||seekInput.disabled) return;
    scrubPointer=event.pointerId;
    scrubPosition=seekInput.valueAsNumber;
    syncTimelineFrame();
  });
  seekInput.addEventListener('input',()=>{
    if (scrubPointer===null) seekTo(seekInput.valueAsNumber);
    else {
      scrubPosition=seekInput.valueAsNumber;
      paintTimeline();
    }
  });
  window.addEventListener('pointerup',event=>{
    if (event.pointerId!==scrubPointer) return;
    const destination=scrubPosition;
    resetScrub();
    seekTo(destination);
    syncTimelineFrame();
  });
  window.addEventListener('pointercancel',event=>{
    if (event.pointerId!==scrubPointer) return;
    resetScrub();
    paintTimeline();
    syncTimelineFrame();
  });
  seekInput.addEventListener('keydown',event=>{
    const offsets={ArrowLeft:-5,ArrowDown:-5,ArrowRight:5,ArrowUp:5};
    if (!Object.hasOwn(offsets,event.key)) return;
    event.preventDefault();
    seekTo(position()+offsets[event.key]);
  });
  volumeInput.addEventListener('input',()=>{
    element.volume=volumeInput.valueAsNumber;
    element.muted=false;
  });
  rateInput.addEventListener('change',()=>{
    const selected=Number(rateInput.value);
    if(!rates.includes(selected))return;
    rate=selected;
    put('playback-rate',rate);
    element.defaultPlaybackRate=element.playbackRate=rate;
  });
  document.addEventListener('change',event=>{
    if (!event.target.matches('[data-sleep-timer]')) return;
    clearTimeout(sleepTimer);
    sleepMinutes=Number(event.target.value);
    if (sleepMinutes) sleepTimer=setTimeout(()=>{
      sleepMinutes=0;
      queue=null;updateTransport();
      const select=document.querySelector('[data-sleep-timer]');
      if (select) select.value='0';
      element.pause();
      notice('Sleep timer finished.');
    },sleepMinutes*60000);
  });
  function toggle() {
    if(resolving){playWhenReady=!playWhenReady;return;}
    if (element.paused) start();
    else element.pause();
  }
  surface.addEventListener('click',event=>{
    if (!glimmer&&event.target===video&&active) toggle();
  });
  stage.addEventListener('keydown',event=>{
    if (!keyboardShortcutsEnabled()||glimmer||!active||event.ctrlKey||event.metaKey||event.altKey||
      event.target.matches('input,select,textarea')) return;
    const keys={k:toggle,j:()=>seekTo(position()-10),l:()=>seekTo(position()+30),m:toggleMute};
    if (!Object.hasOwn(keys,event.key.toLowerCase())) return;
    event.preventDefault();
    keys[event.key.toLowerCase()]();
  });
  function toggleMute() {
    if (element.volume===0) {
      element.volume=.6;
      element.muted=false;
    } else element.muted=!element.muted;
  }
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement===stage) await document.exitFullscreen();
      else if (video.webkitDisplayingFullscreen) video.webkitExitFullscreen();
      else if (document.fullscreenEnabled&&stage.requestFullscreen) await stage.requestFullscreen();
      else if (video.webkitEnterFullscreen) {
        video.controls=true;
        video.addEventListener('webkitendfullscreen',()=>{video.controls=glimmer;},{once:true});
        video.webkitEnterFullscreen();
      }
    } catch {message('Fullscreen is unavailable for this recording.');}
  }
  async function togglePip() {
    if (!pipSupported()) return;
    try {
      if (document.pictureInPictureElement===video) await document.exitPictureInPicture();
      else if (video.webkitPresentationMode==='picture-in-picture')video.webkitSetPresentationMode('inline');
      else if (document.pictureInPictureEnabled&&video.requestPictureInPicture)await video.requestPictureInPicture();
      else if (video.webkitSupportsPresentationMode?.('picture-in-picture'))video.webkitSetPresentationMode('picture-in-picture');
    } catch {notice('Picture in picture is unavailable for this recording.');}
    finally {updateOutput();}
  }
  function favorite() {
    const favorites=new Set(get('media-favorites',[]));
    const saved=!favorites.delete(active.id);
    if (saved) favorites.add(active.id);
    if (!put('media-favorites',[...favorites])) return notice('This browser could not save your favorite.');
    document.querySelector('[data-player=favorite]')?.setAttribute('aria-pressed',String(saved));
    onUpdate();
  }
  function bookmarkRows(id) {
    const list=(get('media-bookmarks',{})[id]||[]).filter(position=>Number.isFinite(position)&&position>=0);
    return list.length?'<ul>'+list.map(position=>
      '<li><button class="button outline" type="button" data-player="jump-bookmark" data-position="'+position+'">'+icon('play')+time(position)+'</button>'+
      playerButton('remove-bookmark','Remove bookmark at '+time(position),'trash','data-position="'+position+'"')+'</li>').join('')+'</ul>'
      :'<p class="muted">No bookmarks yet.</p>';
  }
  function changeBookmark(pos,remove=false) {
    if (!Number.isFinite(pos)) return;
    const bookmarks=get('media-bookmarks',{});
    const list=new Set(bookmarks[active.id]||[]);
    if (remove) list.delete(pos); else list.add(pos);
    bookmarks[active.id]=[...list].sort((a,b)=>a-b);
    if (!put('media-bookmarks',bookmarks)) return notice('This browser could not save your bookmarks.');
    const target=document.querySelector('[data-player-bookmarks]');
    if (target) {
      target.innerHTML=bookmarkRows(active.id);
      if (remove) (target.querySelector('button')||target.closest('details').querySelector('summary')).focus();
    }
    notice(remove?'Bookmark removed.':'Bookmark saved at '+time(pos)+'.');
  }
  function changeMode(next) {
    if(next==='youtube')next='video';
    if(!active[next]||mode===next)return;
    load(active,next,position(),!element.paused);
    const records=history();
    if (records[active.id]) {
      records[active.id].mode=mode;
      put('playback',records);
    }
    for (const kind of ['video','audio','youtube']) {
      document.querySelector('[data-player='+kind+']')?.setAttribute('aria-pressed',String(mode===kind));
    }
  }
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-player]');
    if (!button||!active) return;
    switch (button.dataset.player) {
      case 'stop-autoplay':queue=null;updateTransport();break;
      case 'toggle': toggle();break;
      case 'back': seekTo(position()-10);break;
      case 'back-short': seekTo(position()-3);break;
      case 'forward-short': seekTo(position()+10);break;
      case 'forward': seekTo(position()+30);break;
      case 'mute': toggleMute();break;
      case 'fullscreen': toggleFullscreen();break;
      case 'pip': togglePip();break;
      case 'minimize': location.hash='media';break;
      case 'expand': location.hash='play/'+active.id;break;
      case 'collapse': stop();break;
      case 'retry': reload(true);break;
      case 'close': stop();break;
      case 'restart': seekTo(0);start();break;
      case 'favorite': favorite();break;
      case 'bookmark': if (element.readyState>=1) changeBookmark(Math.floor(position()));break;
      case 'jump-bookmark': seekTo(Number(button.dataset.position));break;
      case 'remove-bookmark': changeBookmark(Number(button.dataset.position),true);break;
      case 'youtube': case 'audio': case 'video': changeMode(button.dataset.player);break;
    }
  });

  stage.inert=true;
  stage.setAttribute('aria-hidden','true');
  return {
    ordered,label,history,show,open,startQueue,
    openBookmark(item,seconds){
      if(!publicRecording(item)||!Number.isFinite(seconds)||seconds<0)return;
      queue=null;
      const record=history()[item.id];
      const nextMode=item[record?.mode]?record.mode:item.video?'video':'audio';
      if(active?.id===item.id&&!active.localRecord&&mode===nextMode&&duration()){
        seekTo(seconds);start();
      }else load(item,nextMode,seconds,true);
    },
    openDownload(record){
      queue=null;
      const saved=history()[record.id];
      show(true);
      if(active?.localRecord?.key===record.key){start();return;}
      load({id:record.id,title:record.title,collection:record.collection,localRecord:record},record.mode,saved?.complete?0:saved?.position,true);
    },
    stopDownload(){if(active?.localRecord){stop();show(false);}},
    stopGlimmer(){if(glimmer&&visible)stop();},
    pause() {if (!element.paused) element.pause();},
    storyStatus() {return feedbackText;},
    controls(item) {
      const both=item.audio&&item.video;
      const saved=get('media-favorites',[]).includes(item.id);
      return '<div data-autoplay-status class="form-actions" '+(queue?'':'hidden')+'><span role="status">'+(queue?'Autoplay · '+esc(queue.title)+' · '+(queue.index+1)+' / '+queue.items.length:'')+'</span><button type="button" class="button outline" data-player="stop-autoplay">Stop autoplay</button></div><div class="recording-tools">'+
        (both?'<div class="playback-modes" role="group" aria-label="Playback format">'+
          playerButton('video','Video','video','aria-pressed="'+(mode==='video')+'"')+
          playerButton('audio','Audio','headphones','aria-pressed="'+(mode==='audio')+'"')+'</div>':'')+
        playerButton('restart','Start over','history')+
        playerButton('favorite','Favorite recording','heart','aria-pressed="'+saved+'"')+
        playerButton('bookmark','Save bookmark','bookmark')+
        '<details class="playback-bookmarks"><summary>Bookmarks</summary><div data-player-bookmarks>'+bookmarkRows(item.id)+'</div></details>'+
        '<label class="playback-sleep">Sleep timer <select data-sleep-timer>'+[0,15,30,45,60].map(n=>
          '<option '+(sleepMinutes===n?'selected':'')+' value="'+n+'">'+(n?n+' min':'Off')+'</option>').join('')+'</select></label></div>';
    }
  };
}
