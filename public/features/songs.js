import {lookupItemRoute} from '../item-links.js';
import {rememberSong,haptic} from './personal-library.js';
import {bindPhotoPreviews} from './photo-viewer.js';
import {customSongs,editCustomSong,syncCustomSongs} from './custom-songs.js';
import {keyboardShortcutsEnabled,openKeyboardHelp,showDialog,bindSearchEnter,deviceAccountId,initialProfile,get,put,esc,heading,empty,linkButton,icon,notice,searchField,bindSearchClear,iconButton,shareLinkButton} from '../ui.js';
import {chordShape,chordDiagram,guitaleleGuitarShape,pianoDiagram,pianoVoicingLabels} from '../chord-charts.js';
import {arrangeSong,transpose} from './transpose.js';
import {songLyrics,songVersions} from '../song-lyrics.js';
import {songLanguageLabel,hymnalBooks,hymnalDestination} from '../songbase-data.js';
import {songCatalog,offlineSong,songTranslations,offlineLibraryStatus,hymnSongId,hymnQuery,searchSongs,syncSongbase} from './offline-library.js';
import {contentRows} from '../account-content.js';
import {communitySongPath,songMediaURL} from '../song-media.js';
import {api} from '../api.js';
import {clearSearchMarks,consumeSearchPhrase,markSearchPhrase,phraseRanges,transientSearchMarks} from './search-phrase.js';

// Keep the display awake only while an open song presentation is foregrounded.
// A browser/OS may release or deny the lock (e.g. backgrounding or low power).
export function keepSongScreenAwake(doc=document,win=window,wakeLock=navigator.wakeLock){
  if(!wakeLock?.request)return ()=>{};
  let active=true,suspended=false,pending=false,lock=null,retryTimer=null;
  const visible=()=>active&&!suspended&&doc.visibilityState==='visible';
  function cancelRetry(){if(retryTimer!==null){win.clearTimeout(retryTimer);retryTimer=null;}}
  function retry(){
    if(!visible()||retryTimer!==null)return;
    retryTimer=win.setTimeout(()=>{retryTimer=null;void acquire();},5000);
  }
  function release(){
    cancelRetry();
    const previous=lock;
    lock=null;
    if(previous&&!previous.released)void previous.release().catch(()=>{});
  }
  async function acquire(){
    if(!visible()||pending||lock)return;
    cancelRetry();
    pending=true;
    try{
      const sentinel=await wakeLock.request('screen');
      if(!visible()){
        if(!sentinel.released)void sentinel.release().catch(()=>{});
      }else if(sentinel.released)retry();
      else{
        lock=sentinel;
        sentinel.addEventListener('release',()=>{
          if(lock!==sentinel)return;
          lock=null;
          retry();
        },{once:true});
      }
    }catch{} // Unsupported or temporarily denied: presentation stays usable.
    finally{pending=false;}
  }
  function visibility(){if(visible())void acquire();else release();}
  function pagehide(){suspended=true;release();}
  function pageshow(){suspended=false;void acquire();}
  doc.addEventListener('visibilitychange',visibility);
  win.addEventListener('focus',acquire);
  win.addEventListener('pageshow',pageshow);
  win.addEventListener('pagehide',pagehide);
  void acquire();
  return ()=>{
    active=false;
    doc.removeEventListener('visibilitychange',visibility);
    win.removeEventListener('focus',acquire);
    win.removeEventListener('pageshow',pageshow);
    win.removeEventListener('pagehide',pagehide);
    release();
  };
}

const defaultLanguage='english';
const defaultLanguageOptions='<option value="english">English</option><option value="all">All Languages</option>';
const chordModes=[
  {mode:'off',glyph:'chordsOff',label:'No chords. Show written chords'},
  {mode:'written',glyph:'chords',label:'Written chords. Show all chords'},
  {mode:'all',glyph:'chordsAll',label:'All chords. Hide chords'}
];
export {hymnQuery};
export function matchesSong(song,term){
  return !term.trim()||searchSongs([song],term).length>0;
}
const retryButton='<button type="button" class="button outline" data-song-retry>Try again</button>';
const canBrowseCommunity=()=>initialProfile?.communityApproved||initialProfile?.admin;
const communitySongRoute=id=>'#songs/community/'+id;
const communityRequest=signal=>({signal,headers:deviceAccountId?{'X-ACS-Device-Account':deviceAccountId}:undefined});

let presentationDestination=null;
const categories=[['all','All'],['hymnal','Hymnal'],['acs','ACS'],['personal','Personal']];
const catalogCategory=category=>category==='all'||category==='hymnal';
const communityCategory=category=>category==='all'||category==='acs';
const songHref=song=>song.community?communitySongRoute(song.id.slice('community/'.length)):'#songs/'+encodeURIComponent(song.id);
const searchPhraseAttribute=term=>term&&hymnQuery(term)===null&&!lookupItemRoute(term)?' data-search-phrase="'+esc(term)+'"':'';
const lyricLines=root=>[...root.querySelectorAll('.song-line:not(.chord-only)')].filter(line=>!/^\s*capo(?:\s*:|\s+\d|\s*$)/i.test(line.textContent));

export function songsView(view,id,{presentation=false,searchPhrase}={}) {
  if(id==='community'){
    put('song-category','acs');
    location.replace('#songs');
    return;
  }
  const hymn=hymnalDestination(id);
  if(hymn){
    view.innerHTML=heading('Hymnal')+'<p role="status">Looking up hymn…</p>';
    const status=view.querySelector('[role="status"]');
    const resolve=async()=>{
      try{
        const songId=await hymnSongId(hymn);
        if(!status.isConnected||view.hidden||location.hash!=='#songs/'+id)return;
        if(songId){
          if(presentationDestination===location.hash)presentationDestination='#songs/'+songId;
          location.replace('#songs/'+songId);
        }else status.textContent='This hymn number could not be found in the selected hymnal.';
      }catch(error){if(status.isConnected)status.textContent=error.message;}
    };
    view.addEventListener('panelshow',resolve);
    void resolve();
    return;
  }
  if(id)return showSong(view,id,searchPhrase);
  const prefix=presentation?'presentation-':'';
  view.innerHTML=heading('Songs','Search titles, lyrics, hymnal numbers, or song links.')+
    `<section class="panel">
      <div class="song-filters">
        <div class="song-search-tools">${searchField(prefix+'song-search','Title, lyrics, hymn number, or link',{placeholder:'Try a lyric or paste a song link'})}<button type="button" class="icon-button song-sync" data-library-sync aria-label="Refresh Songbase library" title="Refresh Songbase library">${icon('refresh')}</button></div>
        <div class="song-browse-controls">
          <div class="field song-language"><select id="${prefix}song-language" aria-label="Language">${defaultLanguageOptions}</select></div>
          <div class="field song-category"><select id="${prefix}song-category" aria-label="Category">${categories.map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('')}</select></div>
          <div class="song-list-actions">
            ${iconButton('heart','Favorites only',{attributes:'data-favorites-only aria-pressed="false"'})}
            ${deviceAccountId?iconButton('plus','Add custom song',{attributes:'data-custom-song aria-haspopup="dialog"'}):''}
          </div>
        </div>
      </div>
      <p class="muted" data-library-status role="status"></p>
      <div id="${prefix}song-list" class="song-list" aria-live="polite"></div>
      <p class="muted" data-acs-song-status role="status"></p>
      <button type="button" class="button outline" data-more-acs-songs hidden>Show more ACS songs</button>
    </section>`;
  const field=view.querySelector('#'+prefix+'song-search');
  const language=view.querySelector('#'+prefix+'song-language');
  const category=view.querySelector('#'+prefix+'song-category');
  const favoritesOnly=view.querySelector('[data-favorites-only]');
  const list=view.querySelector('#'+prefix+'song-list');
  const acsStatus=view.querySelector('[data-acs-song-status]');
  const moreAcs=view.querySelector('[data-more-acs-songs]');
  const add=view.querySelector('[data-custom-song]');
  const favorites=()=>new Set(get('song-favorites',[]));
  const favoriteFilter=()=>favoritesOnly.getAttribute('aria-pressed')==='true';
  let upstream=null,catalogRevision=0,catalogFailed=false,limit=40;
  let personal=customSongs(),community=[],communityLanguages=[],communityRequestPending,communityTimer;
  let catalogWork,communityWork;
  let communityPage=1,communityHasMore=false,communityFailed=false,haveCommunityLanguages=false;
  if(add)add.onclick=()=>editCustomSong(add,null,id=>{location.hash='songs/'+id;});
  field.value=get('song-query','');

  function loadCategory(){
    const saved=get('song-category','all');
    category.value=categories.some(([key])=>key===saved)?saved:'all';
  }

  function updateLanguages(){
    const saved=get('song-language',defaultLanguage);
    const languages=new Set([...(upstream??[]).map(song=>song.lang),...personal.map(song=>song.lang),...communityLanguages]);
    languages.add(saved);
    languages.delete(defaultLanguage);
    languages.delete('all');
    language.innerHTML=defaultLanguageOptions+[...languages]
      .filter(Boolean).sort((a,b)=>a.localeCompare(b)).map(lang=>
        '<option value="'+esc(lang)+'">'+esc(songLanguageLabel(lang))+'</option>').join('');
    language.value=saved;
  }

  function show(){
    const term=field.value.trim(),kind=category.value,lang=language.value;
    const route=lookupItemRoute(term);
    if(route?.startsWith('#songs/')){
      const song=searchSongs([...personal,...(upstream??[]),...community],term,1)[0];
      list.innerHTML='<a class="song-row" href="'+esc(route)+'"><span>'+esc(song?.title??'Open linked song')+'</span><small>'+esc(song?.hymnNumber?'Hymn #'+song.hymnNumber:'Song link')+'</small></a>';
      moreAcs.hidden=true;return;
    }
    const selectedFavorites=favoriteFilter()?favorites():null;
    const match=song=>(lang==='all'||song.lang===lang)&&(!selectedFavorites||selectedFavorites.has(String(song.id)));
    const sources=kind==='all'?[...personal,...(upstream??[])]:kind==='personal'?personal:
      kind==='hymnal'?(upstream??[]).filter(song=>song.hymnNumber):[];
    const candidates=sources.filter(match);
    const results=term?searchSongs(candidates,term):candidates.sort((a,b)=>
      kind==='hymnal'?Number(a.hymnNumber)-Number(b.hymnNumber)||a.title.localeCompare(b.title):
        Number(Boolean(b.custom))-Number(Boolean(a.custom))||a.title.localeCompare(b.title));
    const ownShared=new Set(kind==='all'?results.map(song=>song.sharedId).filter(Boolean):[]);
    const acs=communityCategory(kind)?community.filter(match).filter(song=>!ownShared.has(song.id.slice('community/'.length))):[];
    const state=catalogCategory(kind)&&!upstream?(catalogFailed?empty('The song catalog could not load.',retryButton):'<p class="muted">Loading song titles…</p>'):'';
    const count=results.length+acs.length;
    const showCount=count||!state&&kind!=='acs';
    const label=count.toLocaleString()+(communityHasMore?'+':'')+(count===1&&!communityHasMore?' song':' songs');
    const visible=results.slice(0,limit);
    const ordered=kind==='all'?
      [...visible.filter(song=>song.custom),...acs,...visible.filter(song=>!song.custom)]:[...visible,...acs];
    list.innerHTML=(showCount?'<p class="count">'+label+'</p>':'')+ordered.map(song=>{
      const langLabel=songLanguageLabel(song.lang);
      const caption=song.community?['ACS',song.author,langLabel].filter(Boolean).join(' · '):
        song.custom?'Personal · '+langLabel:song.hymnNumber?'Hymn #'+song.hymnNumber:langLabel;
      return '<a class="song-row" href="'+esc(songHref(song))+'"'+searchPhraseAttribute(term)+'><span>'+esc(song.title)+'</span><small>'+esc(caption)+'</small></a>';
    }).join('')+state+(results.length>limit?'<button class="button outline" data-more-songs id="'+prefix+'more-songs" type="button">Show more</button>':'');
    const retry=list.querySelector('[data-song-retry]');
    if(retry)retry.onclick=loadCatalog;
    list.querySelector('[data-more-songs]')?.addEventListener('click',()=>{
      const firstNew=songHref(results[limit]);
      limit+=40;show();
      [...list.querySelectorAll('.song-row')].find(link=>link.getAttribute('href')===firstNew)?.focus();
    });
    moreAcs.hidden=!communityHasMore&&!communityFailed;
    moreAcs.textContent=communityFailed?'Retry ACS songs':'Show more ACS songs';
  }

  async function loadCommunity(){
    if(lookupItemRoute(field.value)||communityRequestPending||!communityCategory(category.value)||!canBrowseCommunity())return;
    const term=field.value.trim(),kind=category.value;
    const request=communityRequestPending=new AbortController();
    const params=new URLSearchParams({q:term,page:communityPage});
    if(language.value!=='all')params.set('language',language.value);
    if(!haveCommunityLanguages)params.set('languages','1');
    const ids=favoriteFilter()?[...favorites()].map(id=>/^community\/([a-f0-9]{32})$/.exec(id)?.[1]).filter(Boolean):null;
    const load=query=>api('community-songs?'+query,communityRequest(request.signal));
    moreAcs.disabled=true;
    if(kind==='acs'&&!community.length)acsStatus.textContent='Loading ACS songs…';
    const matches=[];
    try{
      if(ids){
        for(let i=0;i<ids.length;i+=30){
          const selection=new URLSearchParams(params);
          for(const id of ids.slice(i,i+30))selection.append('id',id);
          matches.push(await load(selection));
          params.delete('languages');
        }
      }else matches.push(await load(params));
      if(request.signal.aborted||view.hidden||!view.isConnected)return;
      const languages=matches.find(result=>Array.isArray(result.languages))?.languages;
      if(languages){
        haveCommunityLanguages=true;
        communityLanguages=languages;
        updateLanguages();
      }
      const known=new Set(community.map(song=>song.id));
      for(const {songs} of matches){
        for(const song of songs){
          const key='community/'+song.id;
          if(!known.has(key))community.push({...song,id:key,lang:song.language,community:true});
          known.add(key);
        }
      }
      communityHasMore=!ids&&Boolean(matches[0]?.hasMore);
      communityFailed=false;
      communityPage++;
      acsStatus.textContent=kind==='acs'&&!community.length?'No ACS songs match.':'';
      show();
    }catch(error){
      if(!request.signal.aborted){
        communityFailed=true;
        acsStatus.textContent=kind==='acs'?'ACS songs could not load. '+error.message:'';
        show();
      }
    }finally{
      if(communityRequestPending===request){
        communityRequestPending=null;
        moreAcs.disabled=false;
      }
    }
  }

  function stopCommunity(){
    clearTimeout(communityTimer);
    communityRequestPending?.abort();
    communityRequestPending=null;
    moreAcs.disabled=false;
  }

  function reset(delay=0){
    stopCommunity();
    limit=40;
    community=[];
    communityPage=1;
    communityHasMore=communityFailed=false;
    acsStatus.textContent=category.value==='acs'&&!canBrowseCommunity()?'Sign in with an approved ACS account to browse ACS songs.':'';
    show();
    if(delay)communityTimer=setTimeout(()=>{communityWork=loadCommunity();},delay);
    else communityWork=loadCommunity();
  }

  bindSearchClear(field,view.querySelector('[data-search-clear]'),()=>{put('song-query',field.value);reset(220);});
  bindSearchEnter(field,()=>list.querySelector('.song-row'),async()=>{
    if(list.querySelector('.song-row'))return;
    clearTimeout(communityTimer);
    await Promise.all([communityRequestPending?communityWork:loadCommunity(),catalogWork]);
  });
  language.onchange=()=>{put('song-language',language.value);reset();};
  category.onchange=()=>{put('song-category',category.value);reset();};
  favoritesOnly.onclick=()=>{
    favoritesOnly.setAttribute('aria-pressed',String(!favoriteFilter()));
    reset();
  };
  moreAcs.onclick=()=>void loadCommunity();
  function loadCatalog(){
    const revision=++catalogRevision;
    catalogFailed=false;
    if(!upstream)show();
    catalogWork=songCatalog().then(catalog=>{
      if(!list.isConnected||revision!==catalogRevision)return;
      const focused=list.ownerDocument?.activeElement;
      const activeSong=focused?.matches('.song-row')&&list.contains(focused)?focused.getAttribute('href'):null;
      const moreFocused=focused===list.querySelector('[data-more-songs]');
      upstream=catalog;
      updateLanguages();
      show();
      const restored=activeSong?[...list.querySelectorAll('.song-row')].find(link=>link.getAttribute('href')===activeSong):moreFocused?list.querySelector('[data-more-songs]'):null;
      if(activeSong||moreFocused)(restored??field).focus({preventScroll:true});
    }).catch(()=>{
      if(!list.isConnected||revision!==catalogRevision||upstream)return;
      catalogFailed=true;
      show();
    });
  }
  loadCategory();
  updateLanguages();
  reset();
  loadCatalog();
  void syncCustomSongs();
  if(globalThis.window){
    const status=view.querySelector('[data-library-status]');
    const syncButton=view.querySelector('[data-library-sync]');
    const report=async()=>{
      const {count,complete,state,error}=await offlineLibraryStatus();
      if(!status?.isConnected)return;
      const checking=state==='checking';
      syncButton.disabled=checking;
      syncButton.setAttribute('aria-busy',String(checking));
      status.textContent=[
        count?count+' '+(count===1?'song':'songs')+(complete?'':' · Repair pending.'):
          checking?'Downloading lyrics for song search…':state==='failed'?'Lyrics have not been downloaded.':state==='offline'?'Connect to download lyrics for song search.':'Lyrics are not downloaded yet.',
        checking?'Checking Songbase…':state==='failed'?(count?'Update unavailable. Saved songs are retained. ':'Download failed. ')+(error||'Try refresh again.'):''
      ].filter(Boolean).join(' ');
    };
    void report();
    syncButton.onclick=async()=>{
      syncButton.disabled=true;syncButton.setAttribute('aria-busy','true');
      try{await syncSongbase({force:true});}finally{await report();}
    };
    const refresh=()=>{loadCatalog();void report();};
    const refreshPersonal=event=>{
      if(event.detail!=='song')return;
      personal=customSongs();
      updateLanguages();
      show();
    };
    const online=()=>{if(communityFailed)reset();};
    const subscribe=()=>{
      window.addEventListener('acs-account-content',refreshPersonal);
      window.addEventListener('acs-songbase-updated',refresh);
      window.addEventListener('acs-songbase-status',report);
      window.addEventListener('online',online);
    };
    subscribe();
    view.addEventListener('panelhide',()=>{
      stopCommunity();
      window.removeEventListener('acs-songbase-updated',refresh);
      window.removeEventListener('acs-account-content',refreshPersonal);
      window.removeEventListener('acs-songbase-status',report);
      window.removeEventListener('online',online);
    });
    view.addEventListener('panelshow',()=>{
      subscribe();
      personal=customSongs();
      updateLanguages();
      loadCategory();
      reset();
      refresh();
      void syncCustomSongs();
      void syncSongbase();
    });
    void syncSongbase();
  }
}
function showSong(view,id,searchPhrase) {
  const sharedId=/^community\/([0-9a-f]{32})$/.exec(id)?.[1];
  view.classList?.add('ux-song-detail');
  view.innerHTML='<div class="back">'+linkButton('Songbase','#songs','outline','back')+'</div><section class="panel verses" data-song></section>'+
    '<aside class="panel ux-song-sidebar" aria-label="Browse songs"><h2>Browse songs</h2><label class="field">Find a song<input type="search" data-side-song-search placeholder="Title, hymn number, or link"></label><div class="stack" data-side-song-list></div></aside>';
  if(typeof matchMedia==='function'&&globalThis.window){
  const wide=matchMedia('(min-width:820px)');
  let sideCatalog,sideLoading;
  const sidebar=view.querySelector('.ux-song-sidebar'),sideField=sidebar.querySelector('input'),sideList=sidebar.querySelector('[data-side-song-list]');
  const sideRender=()=>{
    if(!wide.matches||!sidebar.isConnected||view.hidden)return;
    const query=sideField.value.trim();
    const items=[...(sideCatalog??[]),...customSongs()];
    const route=lookupItemRoute(query);
    const matches=query?searchSongs(items,query,30):items.slice(0,30);
    if(route?.startsWith('#songs/')&&!matches.length){
      sideList.innerHTML='<a class="song-row" href="'+esc(route)+'"><span>Open linked song</span><small>Song link</small></a>';
      return;
    }
    sideList.innerHTML=matches.map(song=>'<a class="song-row" href="'+esc('#songs/'+song.id)+'"'+searchPhraseAttribute(query)+(String(song.id)===id?' aria-current="page"':'')+'><span>'+esc(song.title)+'</span><small>'+esc(song.hymnNumber?'Hymn #'+song.hymnNumber:song.custom?'Personal':'Songbase')+'</small></a>').join('')||'<p class="muted">'+(sideLoading?'Loading songs…':'No matching songs.')+'</p>';
  };
  async function loadSide(){
    if(!wide.matches||view.hidden||!view.isConnected)return;
    if(sideCatalog||sideLoading){sideRender();return sideLoading;}
    sideLoading=songCatalog().then(catalog=>{sideCatalog=catalog;},()=>{sideCatalog=[];}).finally(()=>{
      sideLoading=null;sideRender();
    });
    sideRender();
    return sideLoading;
  }
  sideField.oninput=sideRender;
  bindSearchEnter(sideField,()=>wide.matches&&!view.hidden?sideList.querySelector('.song-row'):null,()=>{
    if(!sideList.querySelector('.song-row'))return loadSide();
  });
  const watchSide=()=>{wide.addEventListener('change',loadSide);void loadSide();};
  const unwatchSide=()=>wide.removeEventListener('change',loadSide);
  view.addEventListener('panelshow',watchSide);
  view.addEventListener('panelhide',unwatchSide);
  watchSide();
  }
  const area=view.querySelector('[data-song]');
  const custom=/^custom-[a-f0-9-]{36}$/.test(id);
  if (!sharedId&&!custom&&!/^[1-9][0-9]{0,7}$/.test(id)) {area.textContent='This song could not be found.';return;}
  if(custom||sharedId)bindPhotoPreviews(area,view);
  let personalSnapshot,mediaPending=false;
  let closeFullscreen=()=>{};
  let refreshPhrase=()=>{};
  let searchFrame=0;
  const searchMark='mark.search-phrase';
  const searchHighlights=transientSearchMarks(view,stopSearchReveal);
  function stopSearchReveal(){
    searchPhrase=undefined;
    if(searchFrame)cancelAnimationFrame(searchFrame);
    searchFrame=0;
  }
  function dismissSearchPhrase(){
    stopSearchReveal();
    searchHighlights.clear();
  }
  function revealSearchPhrase(scope=view,scrollport){
    if(!searchPhrase||view.hidden||!view.isConnected)return;
    consumeSearchPhrase(searchPhrase);
    const match=scope.querySelector(searchMark);
    if(!match)return;
    searchHighlights.arm();
    if(scrollport){
      if(scrollport.contains(match)){
        const bounds=match.getBoundingClientRect(),viewport=scrollport.getBoundingClientRect();
        const top=scrollport.scrollTop+bounds.top-viewport.top-(scrollport.clientHeight-bounds.height)/2;
        scrollport.scrollTo({top,behavior:'instant'});
      }
      return;
    }
    if(searchFrame)cancelAnimationFrame(searchFrame);
    searchFrame=requestAnimationFrame(()=>{
      searchFrame=0;
      if(searchPhrase&&!view.hidden&&match.isConnected)match.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    });
  }
  view.addEventListener('searchphrase',event=>{
    dismissSearchPhrase();
    searchPhrase=event.detail;
    refreshPhrase();
  });
  function cancelPendingPresentation(){
    if(presentationDestination!=='#songs/'+id)return;
    presentationDestination=null;
    if(document.fullscreenElement===document.documentElement)document.exitFullscreen().catch(()=>{});
  }
  view.addEventListener('panelhide',()=>{dismissSearchPhrase();closeFullscreen();cancelPendingPresentation();});
  function renderPracticeFiles(song){
    const target=area.querySelector('[data-song-practice]');
    if(!target||!song?.photo&&!song?.recording)return;
    if(mediaPending){
      target.innerHTML='<p role="status">Song files will be available when the song syncs.</p>';
      return;
    }
    const source=attachment=>esc(sharedId?'/api/'+communitySongPath(sharedId)+'/'+encodeURIComponent(attachment.id):
      songMediaURL(id.slice(7),attachment.id));
    const recording=song.recording;
    const player=recording?(recording.mime.startsWith('audio/')?'audio':'video'):null;
    target.innerHTML=(player?`<${player} controls ${player==='video'?'playsinline':''} preload="metadata" aria-label="Practice recording" src="${source(recording)}"></${player}>`:'')+
      (song.photo?`<button class="photo-preview" type="button" data-view-photo aria-haspopup="dialog" aria-label="Open lyrics photo">
        <img src="${source(song.photo)}" alt="Lyrics photo for ${esc(song.title)}" loading="lazy"></button>`:'');
  }
  function loadSong() {
    if(custom){
      const song=customSongs().find(song=>song.id===id);
      const snapshot=JSON.stringify(song??null);
      const pending=Boolean(contentRows('song')[id.slice(7)]?.pending);
      if(snapshot===personalSnapshot){
        if(pending!==mediaPending){mediaPending=pending;renderPracticeFiles(song);}
        return;
      }
      personalSnapshot=snapshot;
      mediaPending=pending;
      if(song)renderSong({...song,language:song.lang});
      else {area.textContent='This personal song is unavailable.';cancelPendingPresentation();}
      return;
    }
    area.innerHTML='<p role="status">Loading song…</p>';
    offlineSong(id).then(renderSong).catch(error=>{
      if (!area.isConnected) return;
      cancelPendingPresentation();
      area.innerHTML=empty(error.message,retryButton);
      area.querySelector('[data-song-retry]').onclick=loadSong;
    });
  }
  // Songs Songbase links as the same song in other languages open from a
  // language menu in place of the plain language name.
  function showTranslations(song){
    const slot=area.querySelector('[data-song-language]');
    songTranslations(id,song.links).then(others=>{
      if(!others.length||!slot.isConnected)return;
      const counts=new Map();
      for(const other of [{lang:song.language},...others])counts.set(other.lang,(counts.get(other.lang)||0)+1);
      const label=other=>songLanguageLabel(other.lang)+(counts.get(other.lang)>1?' · '+other.title:'');
      const select=document.createElement('select');
      select.className='song-language';
      select.setAttribute('aria-label','Language: open this song in another language');
      select.innerHTML='<option value="'+esc(id)+'" selected>'+esc(label({lang:song.language,title:song.title}))+'</option>'+
        others.map(other=>'<option value="'+esc(other.id)+'">'+esc(label(other))+'</option>').join('');
      select.onchange=()=>{location.hash='#songs/'+select.value;};
      slot.replaceChildren(select);
    }).catch(()=>{});
  }
  function renderSong(song) {
    if (!area.isConnected) return;
    rememberSong(id,song.title);
    closeFullscreen();
    const hymnRoute=!custom&&!sharedId&&song.hymnNumber&&hymnalBooks[song.language]
      ?'#songs/hymnal/'+hymnalBooks[song.language]+'/'+song.hymnNumber:null;
    const shareRoute=custom?(song.sharedId&&canBrowseCommunity()?communitySongRoute(song.sharedId):null):hymnRoute??'#songs/'+id;
    const hasLyrics=Boolean(song.lyrics.trim());
    const versions=songVersions(song.lyrics);
    if(!versions.length) versions.push({label:'Version 1',lyrics:''});
    const langLabel=songLanguageLabel(song.language);
    const versionPicker=versions.length>1?`<label class="field">Version<select data-song-version>${versions.map((v,i)=>`<option value="${i}">${esc(v.label)}</option>`).join('')}</select></label>`:'';
    const editButton=custom?iconButton('edit','Edit',{attributes:'data-song-edit aria-haspopup="dialog"'}):'';
    area.innerHTML=`<div class="page-heading song-heading"><h1>${esc(song.title)}</h1><p class="muted">${esc(song.hymnNumber?'Hymn #'+song.hymnNumber+' · ':'')}<span data-song-language>${esc(langLabel)}</span></p></div>
      ${song.cached?'<p role="status" class="muted">Songbase is having trouble responding. Showing a recently saved copy.</p>':''}
      <div class="song-tools" role="group" aria-label="Song controls">
        <div class="song-item-actions">
          ${hasLyrics?`<span class="song-barre-slot">${iconButton('barreChord','Prefer barre chord shapes',{attributes:'data-song-barre aria-pressed="false"'})}</span>
          ${iconButton(chordModes[0].glyph,chordModes[0].label,{attributes:'data-song-chords aria-keyshortcuts="c"'})}
          ${iconButton('guitar','Switch to ukulele',{attributes:'data-song-instrument aria-keyshortcuts="i"'})}
          `:''}
          ${hasLyrics?iconButton('fullscreen','Full screen song',{attributes:'data-song-fullscreen aria-haspopup="dialog" aria-keyshortcuts="Space"'}):''}
          ${iconButton('heart','Favorite song',{attributes:'data-favorite aria-keyshortcuts="f"'})}
          ${shareRoute?shareLinkButton(shareRoute,song.title,{label:'Share song link'}):''}
          ${editButton}
        </div>

        ${hasLyrics||versionPicker?`<div class="song-options">
          ${versionPicker}
          ${hasLyrics?`<div class="song-key-controls">
            <p class="song-key-status" data-song-key role="status" hidden></p>
            <div class="song-transpose" role="group" aria-label="Transpose">
              ${iconButton('minus','Transpose down one semitone',{attributes:'data-transpose-down aria-keyshortcuts="-"'})}
              <button type="button" class="icon-button compact-action" data-transpose-reset title="Reset transposition" aria-live="polite">0</button>
              ${iconButton('plus','Transpose up one semitone',{attributes:'data-transpose-up aria-keyshortcuts="+ ="'})}
            </div>
          </div>`:''}
        </div>`:''}
      </div>
      ${custom||sharedId?`${song.author?'<p class="muted">'+esc(song.author)+'</p>':''}<div class="song-practice" data-song-practice></div>`:''}
      ${hasLyrics?'<section class="song-chord-charts" aria-label="Song chord charts" hidden></section><div class="song-lyrics"></div>':''}`;
    function markTitle(){
      const titles=[area.querySelector('.song-heading h1'),view.querySelector('.song-fullscreen-header h2')].filter(Boolean);
      for(const title of titles){clearSearchMarks(title);markSearchPhrase([title],searchPhrase);}
    }
    markTitle();
    refreshPhrase=()=>{markTitle();revealSearchPhrase();};
    if(custom){
      const edit=area.querySelector('[data-song-edit]');
      edit.onclick=()=>editCustomSong(edit,id,loadSong,()=>{location.hash='songs';});
    }
    if(custom||sharedId)renderPracticeFiles(song);
    else showTranslations(song);
    area.querySelector('[data-share-route]')?.setAttribute('aria-keyshortcuts','s');
    const favorite=area.querySelector('[data-favorite]');
    if(favorite){
      const refreshFavorite=()=>favorite.setAttribute('aria-pressed',String(get('song-favorites',[]).includes(id)));
      refreshFavorite();
      view.addEventListener('panelshow',refreshFavorite,{once:true});
      favorite.onclick=()=>{
        const saved=new Set(get('song-favorites',[]));
        if (saved.has(id)) saved.delete(id);
        else saved.add(id);
        if(!put('song-favorites',[...saved]))return notice('Could not save favorite.');
        rememberSong(id,song.title);
        haptic();refreshFavorite();
      };
    }
    if(hasLyrics){
      const lyrics=area.querySelector('.song-lyrics');
      const chords=area.querySelector('[data-song-chords]');
      const chartRow=area.querySelector('.song-chord-charts');
      const instrumentButton=area.querySelector('[data-song-instrument]');
      const barreButton=area.querySelector('[data-song-barre]');
      const version=area.querySelector('[data-song-version]');
      function selectMatchingVersion(){
        if(!version||!searchPhrase)return;
        const template=document.createElement('template');
        const matches=i=>{
          template.innerHTML=songLyrics(versions[i].lyrics,false);
          return phraseRanges(lyricLines(template.content).map(line=>line.textContent).join(' '),searchPhrase).length>0;
        };
        if(matches(Number(version.value)))return;
        const index=versions.findIndex((_,i)=>matches(i));
        if(index>=0)version.value=String(index);
      }
      const transposeDown=area.querySelector('[data-transpose-down]');
      const transposeReset=area.querySelector('[data-transpose-reset]');
      const transposeUp=area.querySelector('[data-transpose-up]');
      const keyStatus=area.querySelector('[data-song-key]');
      const transposeLimit=6;
      const fullscreen=area.querySelector('[data-song-fullscreen]');
      let refit=()=>{};
      let lyricRevision='';
      const renderedLyrics=new Map();
      fullscreen.onclick=async()=>{
        if(area.querySelector(".song-lyrics")!==lyrics||view.querySelector(".song-fullscreen"))return;
        const dialog=document.createElement('dialog');
        dialog.className='song-fullscreen';
        dialog.setAttribute('aria-label',song.title+' — Full screen');
        dialog.innerHTML=`<header class="song-fullscreen-header">
          <div class="song-presentation-main">
            <h2 title="${esc(song.title)}">${esc(song.title)}</h2>
            <div class="song-fullscreen-controls song-tools" role="group" aria-label="Song controls"></div>
            ${iconButton('book','Stanza / chorus',{attributes:'data-song-mode aria-keyshortcuts="Enter" aria-pressed="false"'})}
            ${iconButton('search','Search songs',{attributes:'data-presentation-search aria-keyshortcuts="/"'})}
            ${iconButton('x','Exit full screen',{attributes:'data-song-exit'})}
          </div>
          <div class="song-presentation-nav" role="group" aria-label="Presentation navigation">
            ${iconButton('back','Previous section',{attributes:'data-song-prev hidden'})}
            <span data-song-position role="status" hidden></span>
            ${iconButton('next','Next section',{attributes:'data-song-next hidden'})}
          </div>
        </header>
        <div class="song-fullscreen-stage" tabindex="-1"></div>`;
        const controls=dialog.querySelector('.song-fullscreen-controls');
        const stage=dialog.querySelector('.song-fullscreen-stage');
        markSearchPhrase([dialog.querySelector('h2')],searchPhrase);
        dialog.querySelector('.song-fullscreen-header').addEventListener('click',event=>{
          if(event.detail>0&&event.target.closest('.song-fullscreen-controls button,.song-transpose button'))stage.focus({preventScroll:true});
        });
        const moved=[];
        function move(element,target){
          if(!element)return;
          const marker=document.createComment('song full screen');
          element.before(marker);
          target.append(element);
          moved.push([element,marker]);
        }
        move(chords,controls);
        chords.setAttribute('aria-keyshortcuts','g');
        move(instrumentButton,controls);
        move(version?.closest('label'),controls);
        move(keyStatus.parentElement,dialog.querySelector('.song-presentation-nav'));
        move(lyrics,stage);
        view.append(dialog);
        let frame=0, sectional=false, section=0, native=document.fullscreenElement===document.documentElement, searchDialog, searchEscapeAt=0;
        const fitted=new Map();
        const adjustedChords=new Set();
        function resetChordAlignment(){
          for(const chord of adjustedChords){
            chord.style.removeProperty('translate');
            chord.style.removeProperty('inset-inline-start');
          }
          adjustedChords.clear();
        }
        function alignGuitaleleChords(chords){
          const rowsByLine=new Map();
          for(const chord of chords){
            if(!chord.parentElement.classList.contains('chord-anchor'))continue;
            const line=chord.closest('p');
            if(!rowsByLine.has(line))rowsByLine.set(line,{bounds:line.getBoundingClientRect(),rows:new Map()});
            const {rows}=rowsByLine.get(line);
            const rect=chord.getBoundingClientRect();
            const baseline=Math.round(rect.bottom);
            if(!rows.has(baseline))rows.set(baseline,[]);
            rows.get(baseline).push({chord,rect});
          }
          const gap=3;
          let fits=true;
          for(const {bounds,rows} of rowsByLine.values()){
            for(const row of rows.values()){
              let left=bounds.left;
              for(const item of row){
                item.left=Math.max(left,item.rect.left);
                left=item.left+item.rect.width+gap;
              }
              // Pack back from the right edge when the last chord is near the margin.
              let right=bounds.right;
              for(let i=row.length-1;i>=0;i--){
                const item=row[i];
                item.left=Math.min(item.left,right-item.rect.width);
                right=item.left-gap;
              }
              if(row[0].left<bounds.left-.5){
                fits=false;
                continue;
              }
              for(const {chord,rect,left} of row){
                if(Math.abs(left-rect.left)<=.5)continue;
                chord.style.insetInlineStart=(left-rect.left)+'px';
                adjustedChords.add(chord);
              }
            }
          }
          return fits;
        }
        function alignSectionChords(){
          if(!sectional)return;
          const moves=[];
          const lines=new Map();
          for(const chord of lyrics.querySelectorAll('.song-stanza:not([hidden]) .chord-anchor .chord')){
            const paragraph=chord.closest('p');
            if(!lines.has(paragraph))lines.set(paragraph,paragraph.getBoundingClientRect());
            const line=lines.get(paragraph);
            const bounds=chord.getBoundingClientRect();
            // A chord attached to the final syllable can extend beyond the line.
            // Keep its label on the slide instead of drastically shrinking the lyrics.
            const left=Math.max(line.left,Math.min(bounds.left,line.right-bounds.width));
            if(Math.abs(left-bounds.left)>.5)moves.push([chord,left-bounds.left]);
          }
          for(const [chord,offset] of moves){
            chord.style.translate=offset+'px 0';
            adjustedChords.add(chord);
          }
        }
        const root=document.documentElement;
        const mode=dialog.querySelector('[data-song-mode]');
        const prev=dialog.querySelector('[data-song-prev]');
        const next=dialog.querySelector('[data-song-next]');
        const position=dialog.querySelector('[data-song-position]');
        const isChorus=stanza=>stanza?.classList.contains('song-stanza-chorus');
        let chorusNumbers=new Map(), chorusCount=0;
        let sectionRoot, sectionSlides=[];
        function sections(){
          if(sectionRoot===lyrics.firstElementChild)return sectionSlides;
          sectionRoot=lyrics.firstElementChild;
          const authored=[...lyrics.children].filter(stanza=>[...stanza.querySelectorAll('.song-line:not(.chord-only)')].some(line=>
            !/^\s*capo(?:\s*:|\s+\d|\s*$)/i.test(line.textContent)));
          // Identify identical refrains by their sung text, not their chord
          // arrangement or heading, so authored repeats retain the same label.
          const identities=new Map();
          chorusNumbers=new Map();
          for(const chorus of authored.filter(isChorus)){
            const copy=chorus.cloneNode(true);
            copy.querySelectorAll('.chord,.chord-only,.song-comment,.song-presentation-chorus-label').forEach(node=>node.remove());
            const identity=[...copy.querySelectorAll('.song-line')].map(line=>line.textContent.trim())
              .filter(line=>!/^\(?(?:chorus|refrain)(?:\s+\d+)?\)?\s*:?$/i.test(line))
              .join(' ').replace(/\s+/g,' ');
            if(!identities.has(identity))identities.set(identity,identities.size+1);
            chorusNumbers.set(chorus,identities.get(identity));
          }
          chorusCount=identities.size;
          const chorusRun=start=>{
            const run=[];
            while(isChorus(authored[start]))run.push(authored[start++]);
            return run;
          };
          let choruses=chorusRun(authored.findIndex(isChorus));
          const slides=[];
          for(let index=0;index<authored.length;index++){
            const stanza=authored[index];
            if(isChorus(stanza)){
              // Consecutive authored choruses form a refrain sequence.
              choruses=chorusRun(index);
              slides.push(...choruses);
              index+=choruses.length-1;
            }else{
              slides.push(stanza);
              if(!isChorus(authored[index+1]))slides.push(...choruses);
            }
          }
          sectionSlides=slides;
          return slides;
        }
        function applySection(){
          const slides=sections();
          section=Math.max(0,Math.min(section,slides.length-1));
          for(const stanza of lyrics.children)stanza.hidden=sectional&&stanza!==slides[section];
          dialog.classList.toggle('song-sectional',sectional);
          for(const chorus of lyrics.querySelectorAll('.song-stanza-chorus')){
            let label=chorus.querySelector('.song-presentation-chorus-label');
            if(!label){
              label=document.createElement('span');
              label.className='song-presentation-chorus-label';
              chorus.prepend(label);
            }
            const number=chorusNumbers.get(chorus);
            label.textContent=chorusCount>1&&number?'C'+number:'C';
            label.setAttribute('aria-label',chorusCount>1&&number?'Chorus '+number:'Chorus');
            label.toggleAttribute('data-numbered',chorusCount>1&&Boolean(number));
            label.hidden=!sectional;
          }
          const modeLabel=sectional?'Full song':'Stanza / chorus';
          mode.setAttribute('aria-label',modeLabel);
          mode.title=modeLabel;
          mode.setAttribute('aria-pressed',String(sectional));
          mode.disabled=!sectional&&!slides.length;
          prev.hidden=next.hidden=position.hidden=!sectional;
          prev.disabled=section===0;
          next.disabled=section>=slides.length-1;
          position.textContent=slides.length? (section+1)+' / '+slides.length:'';
        }
        function toggle(){
          if(!sectional&&!sections().length)return;
          sectional=!sectional;
          refit();
          stage.focus({preventScroll:true});
        }
        function advance(delta){
          section=Math.max(0,Math.min(section+delta,sections().length-1));
          refit();
          stage.focus({preventScroll:true});
        }
        function jumpToSection(key){
          const slides=sections();
          let target=-1;
          if(key==='s'){
            // Cycle verses in presentation order, skipping choruses.
            const start=sectional?section:-1;
            for(let offset=1;offset<=slides.length;offset++){
              const index=(start+offset)%slides.length;
              if(!slides[index].classList.contains('song-stanza-chorus')){
                target=index;
                break;
              }
            }
          }else if(key==='c'){
            const current=sectional?chorusNumbers.get(slides[section]):undefined;
            if(chorusCount===1){
              target=slides.findIndex(isChorus);
            }else if(current){
              const nextNumber=current%chorusCount+1;
              // Prefer the next occurrence of that chorus in the performance.
              for(let offset=1;offset<=slides.length;offset++){
                const index=(section+offset)%slides.length;
                if(chorusNumbers.get(slides[index])===nextNumber){
                  target=index;
                  break;
                }
              }
            }else{
              const start=sectional?section+1:0;
              target=slides.findIndex((slide,index)=>index>=start&&isChorus(slide));
              if(target<0)target=slides.findIndex(isChorus);
            }
          }else{
            const number=key==='0'?10:Number(key);
            target=slides.findIndex(slide=>{
              const label=slide.querySelector('.song-stanza-label');
              return label&&parseInt(label.textContent,10)===number;
            });
          }
          if(target<0)return;
          section=target;
          sectional=true;
          refit();
          stage.focus({preventScroll:true});
        }
        function dismissSearch(){
          if(!searchDialog)return;
          const overlay=searchDialog;
          searchDialog=null;
          overlay.querySelector('[data-presentation-song-list]').dispatchEvent(new Event('panelhide'));
          if(overlay.open)overlay.close();
          overlay.remove();
          if(dialog.open)stage.focus({preventScroll:true});
        }
        function openSearch(){
          if(searchDialog)return;
          const overlay=searchDialog=document.createElement('dialog');
          overlay.className='song-presentation-search';
          overlay.setAttribute('aria-label','Search songs');
          overlay.innerHTML=`<header class="dialog-head"><h2>Search songs</h2>${iconButton('x','Close song search',{attributes:'data-close-song-search'})}</header>
            <div class="dialog-content" data-presentation-song-list></div>`;
          dialog.append(overlay);
          const list=overlay.querySelector('[data-presentation-song-list]');
          songsView(list,undefined,{presentation:true});
          list.querySelector('.page-heading')?.remove();
          overlay.querySelector('[data-close-song-search]').onclick=dismissSearch;
          overlay.addEventListener('close',dismissSearch,{once:true});
          overlay.addEventListener('cancel',event=>{
            event.preventDefault();
            searchEscapeAt=performance.now();
            dismissSearch();
          });
          list.addEventListener('click',event=>{
            const row=event.target.closest('.song-row');
            if(!row||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
            event.preventDefault();
            event.stopPropagation();
            const destination=row.getAttribute('href');
            const phrase=row.dataset.searchPhrase;
            dismissSearch();
            if(destination===location.hash){
              view.dispatchEvent(new CustomEvent('searchphrase',{detail:phrase}));
              return;
            }
            presentationDestination=destination;
            location.hash=destination;
            if(phrase)window.history.replaceState({searchPhrase:phrase},'',destination);
          });
          showDialog(overlay);
          const field=list.querySelector('#presentation-song-search');
          field.addEventListener('keydown',event=>{
            if(event.key!=='Enter'||field.value.trim()||event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
            event.preventDefault();
            event.stopPropagation();
            if(!event.repeat)dismissSearch();
          },{capture:true});
          overlay.addEventListener('keydown',event=>{
            if(event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey)return;
            if(event.key==='Escape'){
              event.preventDefault();
              event.stopPropagation();
              searchEscapeAt=performance.now();
              dismissSearch();
              return;
            }
            const rows=[...list.querySelectorAll('.song-row')];
            const index=rows.indexOf(document.activeElement);
            if(event.key.length===1&&!keyboardShortcutsEnabled())return;
            if((event.key==='ArrowDown'&&(event.target===field||index>=0))||(index>=0&&['ArrowUp','j','k','h','l'].includes(event.key))){
              event.preventDefault();
              const next=event.key==='h'?0:event.key==='l'?rows.length-1:index+(['ArrowDown','j'].includes(event.key)?1:-1);
              if(next<0)field.focus();
              else rows[Math.min(rows.length-1,next)]?.focus();
            }
          });
          field.focus();
        }
        dialog.querySelector('[data-presentation-search]').onclick=openSearch;
        mode.onclick=toggle;
        prev.onclick=()=>advance(-1);
        next.onclick=()=>advance(1);
        dialog.addEventListener('keydown',event=>{
          if(!keyboardShortcutsEnabled()||searchDialog||event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.target.closest('select,input,textarea,[contenteditable]'))return;
          const shortcuts={g:chords,i:instrumentButton,'+':transposeUp,'=':transposeUp,'-':transposeDown};
          const control=shortcuts[event.key];
          if(control){
            event.preventDefault();
            if(!control.disabled&&(!event.repeat||['+','=','-'].includes(event.key)))control.click();
          }else if(/^[0-9sc]$/.test(event.key)){
            event.preventDefault();
            if(!event.repeat)jumpToSection(event.key);
          }else if(event.key==='?'){
            event.preventDefault();
            if(!event.repeat)openKeyboardHelp('songs');
          }else if(event.key==='/'){
            event.preventDefault();
            if(!event.repeat)openSearch();
          }else if(event.key===' '&&!event.target.closest('button,a')){
            event.preventDefault();
            if(!event.repeat)close();
          }else if(event.key==='Enter'&&!event.target.closest('button,a')){
            event.preventDefault();
            if(!event.repeat)toggle();
          }else if(sectional&&['ArrowRight','ArrowDown','PageDown','ArrowLeft','ArrowUp','PageUp','j','k','h','l'].includes(event.key)){
            event.preventDefault();
            advance(['ArrowRight','ArrowDown','PageDown','j','l'].includes(event.key)?1:-1);
          }
        });
        function fullscreenChanged(){
          if(native&&!document.fullscreenElement){
            if(searchDialog||(searchEscapeAt&&performance.now()-searchEscapeAt<500)||[...document.querySelectorAll('dialog[open]')].some(other=>other!==dialog)){
              // Some browsers reserve Escape for native fullscreen. Keep the
              // viewport presentation when Escape was meant to dismiss a secondary dialog.
              native=false;
              dismissSearch();
              refit();
            }else close();
          }
        }
        function fit(){
          frame=0;
          if(!dialog.open||!stage.clientWidth||!stage.clientHeight)return;
          resetChordAlignment();
          if(sectional&&searchPhrase&&!dialog.querySelector('h2 '+searchMark)){
            const target=lyrics.querySelector(searchMark)?.closest('.song-stanza');
            const matchSection=sections().indexOf(target);
            if(matchSection>=0)section=matchSection;
          }
          applySection();
          const width=stage.clientWidth,height=stage.clientHeight;
          const guitalele=lyrics.dataset.instrument==='guitalele';
          // Query visible chord labels once, rather than traversing all hidden stanzas per measurement.
          const visibleChords=[...lyrics.querySelectorAll('.song-stanza:not([hidden]) .chord')];
          const splitStanza=guitalele&&visibleChords.length&&!sectional&&width>=740&&lyrics.children.length===1&&
            !lyrics.firstElementChild.matches('.song-stanza-numbered,.song-stanza-chorus');
          function alignChords(){
            if(guitalele)return alignGuitaleleChords(visibleChords);
            alignSectionChords();
            return true;
          }
          const key=[lyricRevision,width,height,sectional?section:'all'].join(':');
          const cached=fitted.get(key);
          if(cached){
            lyrics.style.fontSize=cached[0];
            lyrics.style.setProperty('--song-presentation-size',cached[0]);
            lyrics.style.columnCount=cached[1];
            const aligned=alignChords();
            stage.scrollTop=0;
            if(cached[2]||(aligned&&stage.scrollHeight<=height+1&&stage.scrollWidth<=width+1)){
              revealSearchPhrase(dialog,stage);
              return;
            }
            resetChordAlignment();
            fitted.delete(key);
          }
          // Reset columns before measuring after an orientation change (WebKit can retain old column geometry).
          lyrics.style.columnCount=sectional?'auto':'1';
          lyrics.getBoundingClientRect();
          const chordLines=sectional?visibleChords.map(chord=>[chord,chord.closest('p')]):[];
          const maxColumns=Math.max(1,Math.min(4,sectional?1:splitStanza?2:lyrics.children.length,Math.floor(width/160)));
          let best=0,bestColumns=1;
          const set=(size,columns)=>{
            lyrics.style.fontSize=size+'px';
            lyrics.style.setProperty('--song-presentation-size',size+'px');
            lyrics.style.columnCount=sectional?'auto':columns;
          };
          function fits(){
            if(guitalele){
              resetChordAlignment();
              if(!alignGuitaleleChords(visibleChords))return false;
            }
            const bounds=lyrics.getBoundingClientRect();
            if(bounds.height>height+1||stage.scrollHeight>height+1)return false;
            if(guitalele)return stage.scrollWidth<=width+1;
            if(sectional){
              // Absolute chord labels can protrude at some font sizes but not at
              // larger ones when a word wraps. Fit the flowing lyrics and ensure
              // each label itself fits its line; align labels after fitting.
              return chordLines.every(([chord,line])=>chord.getBoundingClientRect().width<=line.clientWidth+1);
            }
            if(lyrics.scrollWidth>width+1||stage.scrollWidth>width+1)return false;
            return visibleChords.every(chord=>{
              const r=chord.getBoundingClientRect();
              return r.left>=bounds.left-1&&r.right<=bounds.right+1;
            });
          }
          // Try balanced columns, preserving stanza order and the largest
          // font that fits, including chord labels.
          for(let columns=1;columns<=maxColumns;columns++){
            let low=Math.max(10,best),high=sectional?Math.max(10,Math.min(width*2,height)):80,found=0;
            set(low,columns);
            if(!fits())continue;
            found=low;
            for(let i=0;i<(sectional?12:9)&&high-low>.25;i++){
              const mid=(low+high)/2;
              set(mid,columns);
              if(fits()){found=mid;low=mid;}else high=mid;
            }
            if(found>best+.1){best=found;bestColumns=columns;}
          }
          // Keep exceptionally long songs scrollable instead of microscopic.
          let size=best?Math.max(10,best-.2):16;
          set(size,best?bestColumns:1);
          // A column balance can change at a wrapping boundary. Verify the
          // actual final layout rather than trusting the last search probe.
          if(best){
            while(size>10&&!fits()){
              size=Math.max(10,size*.97);
              set(size,bestColumns);
            }
            if(!fits()){best=0;set(16,1);}
          }
          if(fitted.size>=64)fitted.clear();
          fitted.set(key,[lyrics.style.fontSize,lyrics.style.columnCount,!best]);
          resetChordAlignment();
          alignChords();
          stage.scrollTop=0;
          revealSearchPhrase(dialog,stage);
        }
        refit=()=>{if(!frame)frame=requestAnimationFrame(fit);};
        const observer=new ResizeObserver(refit);
        const fontSet=document.fonts;
        // Moving lyrics into the dialog can trigger a later webfont load,
        // after the initially acquired FontFaceSet.ready promise has resolved.
        // Refit against the actual glyph widths instead of keeping stale sizes.
        function fontsChanged(){if(dialog.open){fitted.clear();refit();}}
        let stopWakeLock=()=>{};
        function close(){
          if(!dialog.isConnected)return;
          stopWakeLock();
          fontSet?.removeEventListener('loadingdone',fontsChanged);
          fontSet?.removeEventListener('loadingerror',fontsChanged);
          dismissSearch();
          window.removeEventListener('resize',refit);
          document.removeEventListener('fullscreenchange',fullscreenChanged);
          if(native&&document.fullscreenElement===root&&presentationDestination!==location.hash)document.exitFullscreen().catch(()=>{});
          observer.disconnect();
          resetChordAlignment();
          for(const stanza of lyrics.children)stanza.hidden=false;
          lyrics.querySelectorAll('.song-presentation-chorus-label').forEach(label=>label.remove());
          cancelAnimationFrame(frame);
          refit=()=>{};
          lyrics.style.removeProperty('font-size');
          lyrics.style.removeProperty('--song-presentation-size');
          lyrics.style.removeProperty('column-count');
          chords.setAttribute('aria-keyshortcuts','c');
          for(const [element,marker] of moved)marker.replaceWith(element);
          if(dialog.open)dialog.close();
          dialog.remove();
          closeFullscreen=()=>{};
          if(fullscreen.isConnected&&!view.hidden)fullscreen.focus({preventScroll:true});
        }
        closeFullscreen=close;
        dialog.querySelector('[data-song-exit]').onclick=close;
        dialog.addEventListener('close',close,{once:true});
        // Dialogs cannot themselves enter the Fullscreen API. Enter on the
        // document root first, then place the modal above it in the top layer.
        if(!document.fullscreenElement&&root.requestFullscreen){
          try{
            await root.requestFullscreen();
            native=true;
          }catch{} // iOS and restricted contexts retain viewport presentation.
        }
        if(!dialog.isConnected){
          if(native&&document.fullscreenElement===root)document.exitFullscreen().catch(()=>{});
          return;
        }
        document.addEventListener('fullscreenchange',fullscreenChanged);
        fontSet?.addEventListener('loadingdone',fontsChanged);
        fontSet?.addEventListener('loadingerror',fontsChanged);
        showDialog(dialog);
        stopWakeLock=keepSongScreenAwake();
        stage.focus({preventScroll:true});
        observer.observe(stage);
        window.addEventListener('resize',refit);
        refit();
        fontSet?.ready.then(fontsChanged);
      };
      let shift=0;
      let chordModeIndex=get('song-chords',false)?1:0;
      const diagrams=new Map();
      const arrangements=new Map();
      const instrumentName={guitar:'Guitar',ukulele:'Ukulele',guitalele:'Guitalele',piano:'Piano'};
      const instruments=Object.keys(instrumentName);
      const instrumentPreference=()=>{
        const saved=get('chord-chart-instrument','guitar');
        return instruments.includes(saved)?saved:'guitar';
      };
      const nextInstrument=instrument=>instruments[(instruments.indexOf(instrument)+1)%instruments.length];
      function arrangementFor(instrument=instrumentPreference()){
        const versionIndex=Number(version?.value)||0;
        const arrangementKey=[versionIndex,shift,instrument].join(':');
        if(!arrangements.has(arrangementKey))arrangements.set(arrangementKey,arrangeSong(versions[versionIndex].lyrics,shift,instrument));
        return {arrangementKey,arrangement:arrangements.get(arrangementKey)};
      }
      const preferBarre=()=>Boolean(get('chord-chart-barre',false));
      function diagram(name,instrument,compact=false){
        const barre=preferBarre();
        const key=instrument+':'+name+':'+compact+':'+barre;
        if(!diagrams.has(key)){
          const barreShape=barre?chordShape(name,instrument,{barre:true}):null;
          const shape=barreShape||chordShape(name,instrument);
          diagrams.set(key,shape?chordDiagram(shape,instrument,{compact,barre:Boolean(barreShape)}):'');
        }
        return diagrams.get(key);
      }
      function refreshCharts(){
        const instrument=instrumentPreference();
        const label=instrumentName[instrument];
        const next=instrumentName[nextInstrument(instrument)];
        barreButton.hidden=instrument==='piano';
        barreButton.setAttribute('aria-pressed',String(preferBarre()));
        instrumentButton.innerHTML=icon(instrument==='guitalele'?'guitar':instrument);
        instrumentButton.title=label+' — switch to '+next;
        instrumentButton.setAttribute('aria-label',instrumentButton.title);
        const names=[...new Set([...lyrics.querySelectorAll('[data-chord-chart]')].map(element=>element.dataset.chordChart))];
        chartRow.setAttribute('data-chart-instrument',instrument);
        chartRow.hidden=!names.length;
        const cards=names.map(name=>{
          const shape=instrument==='guitalele'?guitaleleGuitarShape(name):'';
          const chartType=instrument==='piano'?'left-hand piano chart':instrument+' diagram';
          const description=shape?`${name} ${chartType}, ${shape} guitar shape`:`${name} ${chartType}`;
          return `<button type="button" class="song-chart-card" data-chord-chart="${esc(name)}" aria-haspopup="dialog" aria-label="View ${esc(description)}"><strong>${esc(name)}</strong>${shape?`<span class="song-chart-shape">${esc(shape)} guitar shape</span>`:''}${instrument==='piano'?'':diagram(name,instrument,true)||'<span class="muted">Unavailable</span>'}</button>`;
        }).join('');
        chartRow.innerHTML=cards?`<h2 class="song-chart-heading">${label} chords${instrument!=='piano'&&preferBarre()?' · Barre preferred':''}</h2><div class="song-chart-list">${cards}</div>`:'';
      }
      instrumentButton.onclick=()=>{
        put('chord-chart-instrument',nextInstrument(instrumentPreference()));
        show();
      };
      barreButton.onclick=()=>{
        put('chord-chart-barre',!preferBarre());
        refreshCharts();
      };
      function openChordChart(event){
        const opener=event.target.closest('[data-chord-chart]');
        if(!opener)return;
        const name=opener.dataset.chordChart;
        const sourceCapo=arrangementFor().arrangement.capo;
        let selectedName=name;
        const dialog=document.createElement('dialog');
        dialog.className='chord-chart-dialog';
        dialog.setAttribute('aria-label',name+' chord chart');
        dialog.innerHTML=`<header class="dialog-head"><h2>${esc(name)} chord</h2><form method="dialog"><button class="icon-button" aria-label="Close chord chart">${icon('x')}</button></form></header>
          <div class="dialog-content">
            <div class="chord-chart-toggle" role="group" aria-label="Instrument">
              ${instruments.map(instrument=>`<button type="button" class="button outline" data-instrument="${instrument}">${instrumentName[instrument]}</button>`).join('')}
            </div>
            <button type="button" class="button outline chord-barre-toggle" data-dialog-barre aria-pressed="false">Prefer barre chords</button>
            <div data-chart-output aria-live="polite"></div>
          </div>`;
        function select(instrument){
          put('chord-chart-instrument',instrument);
          dialog.querySelectorAll('[data-instrument]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.instrument===instrument)));
          const {capo,writtenKey}=arrangementFor(instrument).arrangement;
          selectedName=transpose('['+name+']',sourceCapo-capo,writtenKey).slice(1,-1);
          dialog.querySelector('.dialog-head h2').textContent=selectedName+' chord';
          dialog.setAttribute('aria-label',selectedName+' chord chart');
          dialog.querySelector('[data-dialog-barre]').hidden=instrument==='piano';
          dialog.querySelector('[data-dialog-barre]').setAttribute('aria-pressed',String(preferBarre()));
          if(instrument==='piano'){
            const keyboard=pianoDiagram(selectedName);
            const notes=pianoVoicingLabels(selectedName);
            dialog.querySelector('[data-chart-output]').innerHTML=keyboard
              ?keyboard+'<p class="piano-voicing-label">'+notes.map(esc).join(' · ')+'</p><p class="muted">Left hand · Play the highlighted keys.'+(notes.length>4?'<br>Roll or split extended chords as needed.':'')+'</p>'
              :'<p role="status">No piano key chart available for this chord.</p>';
            return;
          }
          const svg=diagram(selectedName,instrument);
          const shape=instrument==='guitalele'?guitaleleGuitarShape(selectedName):'';
          const shapeLabel=shape?`<p class="guitalele-shape-label">${esc(shape)} guitar shape</p>`:'';
          dialog.querySelector('[data-chart-output]').innerHTML=shapeLabel+(svg
            ?svg+'<p class="muted">O = open string · × = do not play<br>Dots show where to press.'+(preferBarre()?(svg.includes('data-barre-mark')?'<br>Solid bar = press across strings.':'<br>No barre shape adds playable strings; showing the regular voicing.'):'')+'</p>'
            :'<p role="status">No chord diagram available for this instrument and chord.</p>');
        }
        dialog.querySelectorAll('[data-instrument]').forEach(button=>button.onclick=()=>select(button.dataset.instrument));
        dialog.querySelector('[data-dialog-barre]').onclick=()=>{
          put('chord-chart-barre',!preferBarre());
          select(instrumentPreference());
        };
        dialog.addEventListener('close',()=>{
          dialog.remove();
          if(opener.isConnected)opener.focus({preventScroll:true});
          show();
          if(!opener.isConnected){
            const replacement=[...chartRow.querySelectorAll('[data-chord-chart]'),...lyrics.querySelectorAll('[data-chord-chart]')]
              .find(button=>button.dataset.chordChart===selectedName&&button.getClientRects().length);
            (replacement||transposeReset).focus({preventScroll:true});
          }
        },{once:true});
        document.body.append(dialog);
        select(instrumentPreference());
        showDialog(dialog);
      }
      lyrics.onclick=openChordChart;
      chartRow.onclick=openChordChart;
      function updateChordButton(){
        const {mode,glyph,label}=chordModes[chordModeIndex];
        chords.setAttribute('data-chord-mode',mode);
        chords.setAttribute('aria-label',label);
        chords.setAttribute('title',label);
        chords.innerHTML=icon(glyph);
      }
      function show() {
        const {mode}=chordModes[chordModeIndex];
        const instrument=instrumentPreference();
        const {arrangementKey,arrangement}=arrangementFor(instrument);
        lyrics.setAttribute('data-instrument',instrument);
        keyStatus.hidden=!arrangement.key;
        const capoLabel=arrangement.capo?'Capo '+arrangement.capo:'No capo';
        keyStatus.innerHTML=arrangement.key?'<strong>'+esc(arrangement.key)+'</strong> <span>'+capoLabel+'</span>':'';
        keyStatus.title=arrangement.key?'Estimated key: '+arrangement.key+(arrangement.uncertain?' (tentative)':'')+' · '+capoLabel:'';
        const key=[arrangementKey,mode].join(':');
        if(!renderedLyrics.has(key)){
          const transposed=arrangement.lyrics;
          if(renderedLyrics.size>=24)renderedLyrics.clear();
          renderedLyrics.set(key,songLyrics(transposed,mode!=='off',{
            fillChords:mode==='all',language:song.language,
            guitarShape:instrument==='guitalele'?guitaleleGuitarShape:undefined
          }));
        }
        if(lyricRevision!==key){
          lyrics.innerHTML=renderedLyrics.get(key);
          if(searchPhrase)markSearchPhrase(lyricLines(lyrics),searchPhrase,{skipSelector:'.chord'});
        }
        lyricRevision=key;
        refreshCharts();
        refit();
      }
      function setShift(value){
        shift=value;
        const label=shift>0?'+'+shift:shift<0?'−'+Math.abs(shift):'0';
        transposeReset.textContent=label;
        transposeReset.setAttribute('aria-label',`Reset transposition, current shift ${label} semitone${Math.abs(shift)===1?'':'s'}`);
        transposeDown.disabled=shift===-transposeLimit;
        transposeUp.disabled=shift===transposeLimit;
        show();
      }
      transposeDown.onclick=()=>setShift(shift-1);
      transposeUp.onclick=()=>setShift(shift+1);
      transposeReset.onclick=()=>setShift(0);
      if(version)version.onchange=()=>setShift(0);
      chords.onclick=()=>{
        chordModeIndex=(chordModeIndex+1)%chordModes.length;
        const {mode}=chordModes[chordModeIndex];
        if(mode!=='all')put('song-chords',mode==='written');
        updateChordButton();
        show();
      };
      updateChordButton();
      selectMatchingVersion();
      refreshPhrase=()=>{
        markTitle();
        selectMatchingVersion();
        lyricRevision='';
        show();
        if(!view.querySelector('.song-fullscreen'))revealSearchPhrase();
      };
      setShift(0);
      if(presentationDestination==='#songs/'+id&&presentationDestination===location.hash){
        presentationDestination=null;
        void fullscreen.onclick();
      }else revealSearchPhrase();
    }else{
      cancelPendingPresentation();
      revealSearchPhrase();
    }
  }
  if(custom){
    const changed=event=>{if(event.detail==='song')loadSong();};
    function refreshPersonal(){
      window.addEventListener('acs-account-content',changed);
      loadSong();
      void syncCustomSongs().then(()=>{if(area.isConnected&&!view.hidden)loadSong();});
    }
    view.addEventListener('panelhide',()=>{
      window.removeEventListener('acs-account-content',changed);
      area.querySelector('audio,video')?.pause();
    });
    view.addEventListener('panelshow',refreshPersonal);
    refreshPersonal();
  }else if(sharedId){
    let pending, snapshot;
    async function loadSharedSong(){
      pending?.abort();
      const request=pending=new AbortController();
      area.hidden=Boolean(snapshot);
      if(!snapshot)area.innerHTML='<p role="status">Loading community song…</p>';
      try{
        const {song}=await api(communitySongPath(sharedId),communityRequest(request.signal));
        if(request.signal.aborted||view.hidden||!area.isConnected)return;
        const next=JSON.stringify(song);
        if(snapshot!==next)renderSong(song);
        snapshot=next;
        area.hidden=false;
      }catch(error){
        if(request.signal.aborted||view.hidden||!area.isConnected)return;
        snapshot=null;
        area.hidden=false;
        cancelPendingPresentation();
        area.innerHTML=empty(error.message,retryButton);
        area.querySelector('[data-song-retry]').onclick=loadSharedSong;
      }finally{if(pending===request)pending=null;}
    }
    view.addEventListener('panelhide',()=>{
      pending?.abort();
      area.querySelector('audio,video')?.pause();
    });
    view.addEventListener('panelshow',loadSharedSong);
    void loadSharedSong();
  }else loadSong();
}
