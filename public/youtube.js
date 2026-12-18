// Only recognized YouTube video URLs may become embeds; never embed arbitrary URLs.
export function youtubeId(value){
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password||url.port)return null;
    const host=url.hostname.toLowerCase(),parts=url.pathname.split('/').filter(Boolean);
    let id;
    if(host==='youtu.be'&&parts.length===1)id=parts[0];
    else if(['youtube.com','www.youtube.com','m.youtube.com','www.youtube-nocookie.com','youtube-nocookie.com'].includes(host)){
      if(url.pathname==='/watch')id=url.searchParams.get('v');
      else if(parts.length===2&&['embed','shorts','live'].includes(parts[0]))id=parts[1];
    }
    return /^[\w-]{11}$/.test(id||'')?id:null;
  }catch{return null;}
}
export function youtubeFormat(value){
  if(!youtubeId(value))return null;
  return new URL(value).pathname.split('/').filter(Boolean)[0]==='shorts'?'short':'video';
}
export function youtubeVideoUrl(id,format){
  return 'https://www.youtube.com/'+(format==='short'?'shorts/':'watch?v=')+id;
}
// Playlist context is distinct from the video ID (including watch links with list=).
export function youtubePlaylistId(value){
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password||url.port)return null;
    if(!['youtu.be','youtube.com','www.youtube.com','m.youtube.com','www.youtube-nocookie.com','youtube-nocookie.com'].includes(url.hostname))return null;
    if(!youtubeId(value)&&!['/playlist','/embed/videoseries'].includes(url.pathname))return null;
    const id=url.searchParams.get('list');
    return /^[A-Za-z0-9_-]{2,150}$/.test(id||'')?id:null;
  }catch{return null;}
}
export function youtubeChannelLookup(value){
  if(typeof value!=='string')return null;
  value=value.trim();
  const handle=/^@[\p{L}\p{M}\p{N}_.·-]{1,100}$/u;
  const channelId=/^UC[A-Za-z0-9_-]{22}$/;
  if(handle.test(value))return {forHandle:value};
  if(channelId.test(value))return {id:value};
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password||url.port||
      !['youtube.com','www.youtube.com','m.youtube.com'].includes(url.hostname))return null;
    const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if(['featured','videos','shorts','streams','playlists','community','posts','live','about','releases','podcasts'].includes(parts.at(-1)))parts.pop();
    if(parts.length===1&&handle.test(parts[0]))return {forHandle:parts[0]};
    if(parts.length===2&&parts[0]==='channel'&&channelId.test(parts[1]))return {id:parts[1]};
    if(parts.length===2&&parts[0]==='user'&&/^[A-Za-z0-9_-]{1,100}$/.test(parts[1]))return {forUsername:parts[1]};
  }catch{}
  return null;
}
let apiPromise;
function loadAPI(){
  if(globalThis.YT?.Player)return Promise.resolve(globalThis.YT);
  return apiPromise??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const previous=globalThis.onYouTubeIframeAPIReady;
    const timeout=setTimeout(()=>fail(),15000);
    function fail(){clearTimeout(timeout);script.remove();apiPromise=null;reject(new Error('YouTube player could not load.'));}
    globalThis.onYouTubeIframeAPIReady=()=>{clearTimeout(timeout);try{previous?.();}finally{resolve(globalThis.YT);}};
    script.src='https://www.youtube.com/iframe_api';script.onerror=fail;document.head.append(script);
  });
}
// A small media-element-compatible adapter lets ACS reuse its existing history,
// bookmarks, transport controls and preference sync without capturing YouTube media.
export class YouTubeMedia extends EventTarget{
  constructor(host){super();this.host=host;this.volumeValue=1;this.muteValue=false;this.rateValue=1;this.reset();}
  reset(){this.player=null;this.readyState=0;this.paused=true;this.wantPlay=false;this.ended=false;this.error=null;this.src='';this.seeking=false;this.generation=(this.generation||0)+1;}
  emit(name){this.dispatchEvent(new Event(name));}
  get duration(){return this.player?.getDuration?.()||0;}
  get currentTime(){return this.player?.getCurrentTime?.()||0;}
  set currentTime(value){if(this.readyState){this.ended=false;this.player.seekTo(value,true);this.emit('seeked');}}
  get buffered(){return {length:0};}
  get playbackRate(){return this.player?.getPlaybackRate?.()||this.rateValue;}
  set playbackRate(value){this.rateValue=value;this.player?.setPlaybackRate?.(value);}
  get volume(){return this.volumeValue;}
  set volume(value){this.volumeValue=value;this.player?.setVolume?.(value*100);this.emit('volumechange');}
  get muted(){return this.muteValue;}
  set muted(value){this.muteValue=value;if(value)this.player?.mute?.();else this.player?.unMute?.();this.emit('volumechange');}
  getAttribute(name){return name==='src'?this.src:null;}
  removeAttribute(name){if(name==='src')this.destroy();}
  load(){}
  destroy(){clearInterval(this.timer);clearTimeout(this.readyTimer);const player=this.player;this.reset();player?.destroy?.();this.host.replaceChildren();}
  pause(){
    const playing=!this.paused,requested=this.wantPlay;
    this.wantPlay=false;
    this.paused=true;
    if(playing||requested)this.player?.pauseVideo?.();
    if(playing)this.emit('pause');
    return playing||requested;
  }
  async play(){this.wantPlay=true;if(this.readyState)this.player.playVideo();}
  async connect(id,initial=0){
    this.destroy();this.src='https://www.youtube.com/watch?v='+id;
    const generation=this.generation;
    const fail=()=>{if(generation!==this.generation)return;this.error=true;this.paused=true;this.wantPlay=false;clearTimeout(this.readyTimer);clearInterval(this.timer);this.emit('error');};
    try{
      const YT=await loadAPI();if(generation!==this.generation)return;
      const iframe=document.createElement('iframe');
      const params=new URLSearchParams({enablejsapi:'1',origin:location.origin,playsinline:'1',controls:'1',start:String(Math.max(0,Math.floor(initial||0)))});
      iframe.src='https://www.youtube.com/embed/'+id+'?'+params;iframe.title='YouTube video player';iframe.allow='autoplay; encrypted-media; fullscreen; picture-in-picture';iframe.allowFullscreen=true;iframe.referrerPolicy='strict-origin-when-cross-origin';this.host.replaceChildren(iframe);
      this.readyTimer=setTimeout(fail,20000);
      this.player=new YT.Player(iframe,{events:{
        onReady:()=>{if(generation!==this.generation)return;clearTimeout(this.readyTimer);this.readyState=1;this.player.setVolume(this.volumeValue*100);if(this.muteValue)this.player.mute();this.player.setPlaybackRate(this.rateValue);this.emit('loadedmetadata');if(this.wantPlay)this.player.playVideo();this.timer=setInterval(()=>{if(generation===this.generation)this.emit('timeupdate');},1000);},
        onStateChange:({data})=>{
          if(generation!==this.generation)return;
          const wasPaused=this.paused;
          this.readyState=Math.max(1,this.readyState);
          this.paused=data!==1&&data!==3;
          this.ended=data===0;
          if(data===0||data===2)this.wantPlay=false;
          if(data===1){this.readyState=2;this.emit('play');this.emit('playing');}
          else if(data===2){if(!wasPaused)this.emit('pause');}
          else if(data===0)this.emit('ended');
          else if(data===3)this.emit('waiting');
          else this.emit('durationchange');
        },
        onPlaybackRateChange:()=>{if(generation===this.generation)this.emit('ratechange');},onError:fail,onAutoplayBlocked:()=>{if(generation===this.generation){this.wantPlay=false;this.paused=true;this.emit('pause');}}
      }});
    }catch{fail();}
  }
}
