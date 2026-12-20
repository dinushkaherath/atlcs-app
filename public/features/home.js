import {canonicalGlimmerRoute} from '../item-links.js';
import {adminEditLink,esc,heading,initialProfile,linkButton,row} from '../ui.js';
import {stack,section,block} from './components.js';
import {dashboard,homeEvents,homeScripture,wireDashboard} from './dashboard.js';
import {api} from '../api.js';
import {YouTubeMedia,youtubeVideoUrl} from '../youtube.js';
import {bindSevenMinutes} from './seven-minutes.js';
import {groupResources,resourcePage} from './resource-pages.js';
import {pinSection,pinButton,wirePins,connectionStatus} from './personal-library.js';
const legalLinks='<p class="muted section-note"><a href="/privacy-policy.html" style="text-decoration:underline">Privacy Policy</a> · <a href="/terms-of-service.html" style="text-decoration:underline">Terms of Service</a></p>';
function home(homePlayback) {
  return '<div class="home-compact">'+dashboard()+'<section class="panel home-live" data-home-live aria-labelledby="home-live-label" hidden>'+
    '<h2 class="home-live-label" id="home-live-label"><span aria-hidden="true">● </span>Live now on YouTube</h2></section>'+
    homeEvents()+homeScripture()+
    '<section class="block home-playback" data-home-section="playback">'+section('Watch & listen',linkButton('History','#history','text-button','history'))+'<div data-home-playback>'+homePlayback()+'</div></section>'+legalLinks+'</div>';
}
export function renderHome(view,homePlayback,player){
  view.innerHTML=home(homePlayback);
  wireDashboard(view);
  wireHomeLive(view,player);
  bindSevenMinutes(view,()=>player?.pause());
}
// Live information is deliberately never served from the offline data cache.
function wireHomeLive(view,player){
  const card=view.querySelector('[data-home-live]');
  const lifetime=new AbortController();
  const options={signal:lifetime.signal};
  const articles=new Map();
  let timer,request=0,playback,refreshMs=60000;
  function stopPlayback(){
    if(!playback)return;
    const {article,media}=playback;
    playback=null;
    media.destroy();
    article.querySelector('.home-live-video').hidden=true;
    article.querySelector('[data-watch-live]').hidden=false;
    article.querySelector('[role=status]').textContent='';
  }
  function render(streams){
    const available=new Map(streams.map(stream=>[stream.id,stream]));
    for(const [id,article] of articles){
      const stream=available.get(id);
      if(stream&&Boolean(stream.embeddable)===Boolean(article.querySelector('[data-watch-live]')))continue;
      if(playback?.article===article)stopPlayback();
      article.remove();
      articles.delete(id);
    }
    for(const [id,stream] of available){
      let article=articles.get(id);
      if(!article){
        article=document.createElement('article');
        article.className='home-live-stream';
        article.dataset.streamId=id;
        article.innerHTML='<div class="home-live-box">'+
          '<img src="https://i.ytimg.com/vi/'+id+'/hqdefault.jpg" alt="" decoding="async">'+
          (stream.embeddable?'<button class="primary button" type="button" data-watch-live>Watch live</button>'+
            '<div class="home-live-video" role="group" aria-label="Live video player" tabindex="-1" hidden></div>':'')+
          '</div><h3></h3><p role="status"></p><div class="form-actions">'+
          '<a class="button outline" href="'+youtubeVideoUrl(id)+'" target="_blank" rel="noopener noreferrer">Watch on YouTube</a></div>';
        articles.set(id,article);
        card.append(article);
      }
      const title=article.querySelector('h3');
      if(title.textContent!==stream.title)title.textContent=stream.title;
    }
    card.hidden=!streams.length;
  }
  card.addEventListener('click',event=>{
    const button=event.target.closest('[data-watch-live]');
    if(!button)return;
    stopPlayback();
    const article=button.closest('.home-live-stream');
    const host=article.querySelector('.home-live-video');
    const status=article.querySelector('[role=status]');
    const media=new YouTubeMedia(host);
    playback={article,media};
    host.hidden=false;
    host.focus({preventScroll:true});
    button.hidden=true;
    status.textContent='Loading live stream…';
    player?.pause();
    media.addEventListener('play',()=>player?.pause());
    media.addEventListener('loadedmetadata',()=>{status.textContent='';});
    media.addEventListener('error',()=>{
      const restoreFocus=document.activeElement===host||host.contains(document.activeElement);
      stopPlayback();
      status.textContent='In-app playback is unavailable. Select Watch on YouTube to continue.';
      if(restoreFocus)button.focus({preventScroll:true});
    });
    media.connect(article.dataset.streamId);
    media.play();
  },options);
  async function refresh(){
    clearTimeout(timer);
    const current=++request;
    if(document.hidden){playback?.media.pause();return;}
    try{
      const data=await api('home-live',{signal:lifetime.signal});
      if(current!==request||lifetime.signal.aborted)return;
      refreshMs=data.refreshMs===5000?5000:60000;
      render((data.streams||[]).filter(stream=>/^[A-Za-z0-9_-]{11}$/.test(stream.id)));
    }catch{if(current===request&&!lifetime.signal.aborted)render([]);}
    if(current===request&&!lifetime.signal.aborted)timer=setTimeout(refresh,refreshMs);
  }
  document.addEventListener('visibilitychange',refresh,options);
  window.addEventListener('online',refresh,options);
  window.addEventListener('offline',()=>{request++;clearTimeout(timer);render([]);},options);
  view.addEventListener('panelhide',()=>{lifetime.abort();clearTimeout(timer);stopPlayback();},{once:true});
  refresh();
}
// Shop and Giving availability rarely changes; check it once every ten minutes instead of on every More visit.
const sessionLookups=new Map();
function sessionLookup(path){
  const cached=sessionLookups.get(path);
  if(cached&&Date.now()-cached.at<600000)return cached.request;
  const request=api(path);
  sessionLookups.set(path,{at:Date.now(),request});
  request.catch(()=>{if(sessionLookups.get(path)?.request===request)sessionLookups.delete(path);});
  return request;
}

export async function renderMore(view){
  view.innerHTML=heading('More')+'<p class="muted ux-connection-status" data-connection-status hidden></p>'+row({title:'My Library',href:'#library',copy:'Favorites, bookmarks and downloads',glyph:'heart'})+'<div data-shared-files></div>'+pinSection()+stack('<div class="stack" data-more-links></div><p class="muted" role="status">Loading resources…</p>')+legalLinks;
  const links=view.querySelector('[data-more-links]'),status=view.querySelector('[role=status]');
  let data;
  function render(){
    if(!data)return;
    links.innerHTML=groupResources(data.links).map(([name,items])=>'<section class="ux-resource-section"><h2>'+esc(name)+'</h2><div class="stack">'+items.map(({title,href,description,savedIndex})=>{
      const route=canonicalGlimmerRoute(href);
      const action=pinButton(route,title)+(data.revision?adminEditLink('resources','more-resources/'+data.revision+'/'+savedIndex,'Edit '+title):'');
      return row({title,href:route,copy:description,glyph:resourcePage(route)?.[2]??'link',action:action?'<div class="ux-row-actions">'+action+'</div>':''});
    }).join('')+'</div></section>').join('');
  }
  if(globalThis.window)connectionStatus(view);
  // Accounts outside staff reach Team Library files shared with them (by name, or through a link opened here) from More.
  if(initialProfile?.email&&!initialProfile.staff)api('staff/library?any=1').then(({any})=>{
    const slot=view.querySelector('[data-shared-files]');
    if(any&&slot&&!view.hidden)slot.outerHTML=row({title:'Shared files',href:'#files',copy:'Files and folders people shared with you',glyph:'folder'});
  }).catch(()=>{});
  wirePins(view,()=>{
    if(data){
      // Keep app-managed and sandbox links mounted; refresh just pin controls.
      for(const button of links.querySelectorAll('[data-pin-page]')){
        const page=resourcePage(button.dataset.pinPage);
        const template=document.createElement('template');
        template.innerHTML=pinButton(page[1],button.closest('.row-with-action').querySelector('h3').textContent);
        const focused=document.activeElement===button;
        button.replaceWith(template.content.firstElementChild);
        if(focused)links.querySelector('[data-pin-page="'+page[1]+'"]')?.focus({preventScroll:true});
      }
    }
  });
  try{
    data=await api('more-resources');
    if(!view.isConnected||view.hidden)return;
    render();
    status.hidden=true;
    void import('./payment-sandbox.js').then(({mountPaymentSandbox})=>{if(view.isConnected&&!view.hidden)mountPaymentSandbox(view,links);});
    sessionLookup('shop/availability').then(info=>{if(info.enabled&&links.isConnected&&!view.hidden)links.insertAdjacentHTML('beforeend',row({title:'Shop',href:'#shop',copy:'Merchandise and local pickup · Sandbox only',glyph:'folder'}));}).catch(()=>{});
    sessionLookup('giving').then(info=>{if(info.enabled&&links.isConnected&&!view.hidden)links.insertAdjacentHTML('beforeend',row({title:'Giving',href:'#giving',copy:'Support campus work · Sandbox only',glyph:'heart'}));}).catch(()=>{});
  }catch{if(view.isConnected)status.textContent='Resources could not load.';}
}
