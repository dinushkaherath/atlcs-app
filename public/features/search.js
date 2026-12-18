import {lookupItemRoute} from '../item-links.js';
import {customSongs} from './custom-songs.js';
import {keyboardShortcutsEnabled,showDialog,row,empty,esc,get,put} from '../ui.js';
import {resourcePages} from './resource-pages.js';
import {api} from '../api.js';
import {hymnQuery,offlineLibraryStatus,searchSongs,songCatalog,syncSongbase} from './offline-library.js';

// Bounded typo fallback on title words only; preserve exact Bible references.
function oneEdit(a,b){
  if(a===b)return true;
  if(Math.abs(a.length-b.length)>1)return false;
  let i=0,j=0,edits=0;
  while(i<a.length&&j<b.length){
    if(a[i]===b[j]){i++;j++;continue;}
    if(++edits>1)return false;
    if(a.length===b.length){if(a[i+1]===b[j]&&a[i]===b[j+1]){i+=2;j+=2;}else{i++;j++;}}
    else if(a.length>b.length)i++;
    else j++;
  }
  return edits+(i<a.length||j<b.length?1:0)<=1;
}
export function rankLocalItems(items,query,limit=12){
  const normal=value=>String(value??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().trim();
  const term=normal(query),words=term.split(/\s+/);
  if(!term)return [];
  const ranked=[];
  for(const item of items){
    const title=normal(item.title),details=normal(item.copy),titleWords=title.split(/[^\p{L}\p{N}]+/u);
    const rank=title===term?0:title.startsWith(term)?1:title.includes(term)?2:(title+' '+details).includes(term)?3:term.length>=4&&oneEdit(term,title)?4:
      words.every(word=>titleWords.some(candidate=>candidate===word||word.length>=4&&oneEdit(word,candidate)))?5:Infinity;
    if(Number.isFinite(rank))ranked.push({item,rank});
  }
  const seen=new Set();
  return ranked.sort((a,b)=>a.rank-b.rank||a.item.title.localeCompare(b.item.title)).map(({item})=>item).filter(item=>{
    if(!item.href)return true;
    if(seen.has(item.href))return false;
    seen.add(item.href);return true;
  }).slice(0,limit);
}
function category(item){
  const route=item.href?.split('/')[0];
  if(route==='#bible'&&item.href.includes('/'))return 'Bible';
  if(route==='#songs'&&item.href.includes('/'))return 'Songs';
  if(route==='#events'&&item.href.includes('/')&&item.href!=='#events/calendar')return 'Events';
  if(route==='#group'||['#groups','#messages'].includes(route)&&item.href.includes('/'))return 'Groups';
  if(['#play','#series','#collection','#collections'].includes(route))return 'Recordings & media';
  return 'App pages';
}
const recentKey='ux-recent-searches';
const recent=()=>{const value=get(recentKey,[]);return Array.isArray(value)?value.filter(term=>typeof term==='string').slice(0,6):[];};
function remember(query){
  const term=query.trim().slice(0,120);
  if(term)put(recentKey,[term,...recent().filter(value=>value!==term)].slice(0,6));
}

export function createSearch({dialog,input,target,localItems,refreshLocalItems,bibleSearch=(query,options)=>import('./bible.js').then(m=>m.searchBible(query,options))}) {
  let generation=0,timer,controller;
  let refreshSongResults,focusFirst=false,searchWork,activation=0,localWork,lastLocalRefresh=0;
  const stack=html=>'<div class="stack">'+html+'</div>';
  const shortcuts=[{title:'Bible',href:'#bible',glyph:'book'},{title:'Media',href:'#media',glyph:'play'},{title:'Small Groups',href:'#groups',glyph:'users'},{title:'My Library',href:'#library',glyph:'heart'}];
  const pageItems=resourcePages.map(([title,href,glyph])=>({title,href,glyph}));
  function invalidate(){clearTimeout(timer);timer=null;controller?.abort();controller=null;refreshSongResults=null;return ++generation;}
  const links=()=>[...target.querySelectorAll('a[href]')];
  function focusResult(link){
    link.focus({preventScroll:true});
    link.scrollIntoView({block:'nearest'});
  }
  function focusRequestedResult(){
    if(!focusFirst)return;
    if(globalThis.document?.activeElement!==input){focusFirst=false;return;}
    const first=links()[0];
    if(first){focusFirst=false;focusResult(first);}
  }
  function render(items,status=''){
    const focused=globalThis.document?.activeElement;
    const href=focused?.matches('a')&&target.contains(focused)?focused.getAttribute('href'):null;
    const groups=new Map(),seen=new Set();
    for(const item of items){
      if(seen.has(item.href))continue;
      seen.add(item.href);
      const name=category(item);if(!groups.has(name))groups.set(name,[]);
      groups.get(name).push(item);
    }
    const history=!input.value.trim()&&recent().length?'<div class="ux-recent-searches"><strong>Recent searches</strong>'+recent().map(term=>'<button class="button outline" type="button" data-recent-query="'+esc(term)+'">'+esc(term)+'</button>').join('')+'<button class="button text-button" type="button" data-clear-recent>Clear</button></div>':'';
    target.innerHTML=history+(items.length?[...groups].map(([name,items])=>'<section class="ux-search-group"><h3>'+esc(name)+'</h3>'+stack(items.map(row).join(''))+'</section>').join(''):status?'':empty('No matches found.'))+(status?'<p class="muted" role="status">'+status+'</p>':'');
    if(href){
      const restored=links().find(link=>link.getAttribute('href')===href);
      if(restored)focusResult(restored);
      else input.focus({preventScroll:true});
    }
    focusRequestedResult();
  }
  async function search(){
    const token=invalidate();
    const raw=input.value.trim(),linked=lookupItemRoute(raw);
    if(linked){
      const known=localItems().find(item=>item.href===linked);
      const songLink=linked.startsWith('#songs/');
      const fallback={title:songLink?'Open linked song':'Open linked item',copy:'Direct link',href:linked,glyph:songLink?'music':'link'};
      render([known??fallback]);
      if(linked.startsWith('#bible/')){
        try{
          const {items,unavailable}=await bibleSearch(raw,{isCurrent:()=>token===generation&&dialog.open});
          if(token===generation&&dialog.open)render(items.length?items:unavailable?[fallback]:[],unavailable?'Bible passage unavailable offline.':'');
        }catch{/* Keep the direct link if the preview cannot load. */}
      }else if(songLink&&!known){
        try{
          const song=searchSongs([...await songCatalog(),...customSongs()],raw,1)[0];
          if(song&&token===generation&&dialog.open)render([{...fallback,title:song.title,copy:song.hymnNumber?'Hymn #'+song.hymnNumber:'Song link'}]);
        }catch{/* The direct link remains usable without the catalog. */}
      }
      return;
    }
    const query=raw.toLowerCase();
    if(!query){render(shortcuts);return;}
    let results=rankLocalItems([...localItems(),...pageItems],query);
    const request=new AbortController();controller=request;
    let bible=[],bibleStatus='Searching Bible…',songs=[],remote=[],remoteStatus='Searching groups, events, and transcripts…',lyricStatus='',songRevision=0;
    const update=()=>{if(token===generation&&dialog.open)render([...bible,...songs,...results,...remote],[bibleStatus,lyricStatus,remoteStatus].filter(Boolean).join(' '));};
    update();
    const localSongs=async()=>{
      const revision=++songRevision;
      const apply=catalog=>{
        const available=[...catalog,...customSongs()];
        const exact=searchSongs(available,query,6);
        const matched=exact.length?exact:rankLocalItems(available,query,6);
        return matched.map(song=>({
        title:song.title,copy:song.hymnNumber?'Hymn #'+song.hymnNumber:song.custom?'Personal song':'Songbase',
        href:'#songs/'+song.id,glyph:'music',searchPhrase:hymnQuery(raw)===null?raw:''
      }));};
      const personal=apply([]);
      if(personal.length){songs=personal;update();}
      try {
        const [catalog,{count,state}]=await Promise.all([songCatalog(),offlineLibraryStatus()]);
        if(revision!==songRevision)return;
        songs=apply(catalog);
        lyricStatus=!count&&!songs.length?(state==='checking'?'Song lyrics are syncing.':'Connect to download lyrics for song search.') : '';
      } catch {if(revision!==songRevision)return;lyricStatus='Songbase search is unavailable.';}
      update();
    };
    const online=async()=>{
      if(globalThis.navigator?.onLine===false){remoteStatus='Online results are unavailable while offline.';update();return;}
      const term=encodeURIComponent(query),options={signal:request.signal};
      const [groups,events,transcripts]=await Promise.allSettled([
        import('../groups.js').then(({groupSearch})=>groupSearch(query,request.signal)),
        api('events?view=search&q='+term,options),api('transcripts?q='+term,options)
      ]);
      const remoteGroups=groups.status==='fulfilled'?groups.value:[];
      const eventMatches=events.status==='fulfilled'?events.value.events.map(event=>({
        title:event.title,copy:[new Date(event.starts).toLocaleDateString(),event.category,event.audience,event.details.replace(/\s+/g,' ').slice(0,140)].filter(Boolean).join(' · '),
        href:'#events/'+event.id,glyph:'calendar'
      })):[];
      const matches=transcripts.status==='fulfilled'?transcripts.value.items.map(i=>({title:i.title,copy:i.snippet,href:'#play/'+i.id,glyph:'book'})):[];
      remote=[...remoteGroups,...eventMatches,...matches];
      remoteStatus=(groups.status==='rejected'&&![401,403].includes(groups.reason?.status))||events.status==='rejected'||transcripts.status==='rejected'?'Some online search results are unavailable. Try again when connected.':'';
      update();
    };
    refreshSongResults=localSongs;
    void syncSongbase().then(updated=>{
      if(!updated&&token===generation&&lyricStatus==='Song lyrics are syncing.'){
        lyricStatus='Connect to download lyrics for song search.';
        update();
      }
    });
    const scripture=async()=>{
      try{
        const {items,unavailable}=await bibleSearch(query,{isCurrent:()=>token===generation&&dialog.open});
        bible=items;
        bibleStatus=unavailable?'Some Bible books are unavailable.':'';
      }catch{bibleStatus='Bible search is unavailable.';}
      update();
    };
    const refreshLocal=async()=>{
      await localWork;
      if(token!==generation||!dialog.open)return;
      results=rankLocalItems([...localItems(),...pageItems],query);update();
    };
    await Promise.all([localSongs(),online(),scripture(),refreshLocal()]);
    if(controller===request)controller=null;
  }
  target.addEventListener?.('click',event=>{
    const recentButton=event.target.closest('[data-recent-query]');
    if(recentButton){input.value=recentButton.dataset.recentQuery;searchWork=search();input.focus();return;}
    if(event.target.closest('[data-clear-recent]')){put(recentKey,[]);searchWork=search();input.focus();return;}
    if(event.target.closest('a[href]'))remember(input.value);
  });
  input.addEventListener('input',()=>{focusFirst=false;invalidate();const query=input.value.trim();render(query?rankLocalItems([...localItems(),...pageItems],query):shortcuts,query?'Searching…':'');timer=setTimeout(()=>{searchWork=search();},200);});
  input.addEventListener('blur',()=>{activation++;});
  dialog.addEventListener('keydown',event=>{
    if(event.isComposing||event.defaultPrevented)return;
    if(event.key==='Escape'){
      event.preventDefault();
      dialog.close();
      return;
    }
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    if(event.target===input&&event.key==='Enter'){
      event.preventDefault();
      if(event.repeat)return;
      focusFirst=false;
      if(timer!==null&&timer!==undefined)searchWork=search();
      const token=generation,selection=++activation;
      void Promise.resolve(searchWork).then(()=>{
        if(selection===activation&&token===generation&&dialog.open&&globalThis.document?.activeElement===input){
          const first=links()[0];
          if(first)focusResult(first);
        }
      });
      return;
    }
    if(event.target===input&&event.key==='ArrowDown'){
      event.preventDefault();
      if(!input.value.trim()){
        focusFirst=true;focusRequestedResult();
      }else{
        focusFirst=false;
        if(timer!==null&&timer!==undefined)searchWork=search();
        const token=generation,selection=++activation;
        void Promise.resolve(searchWork).then(()=>{
          if(selection===activation&&token===generation&&dialog.open&&globalThis.document?.activeElement===input){
            const first=links()[0];if(first)focusResult(first);
          }
        });
      }
      return;
    }
    if(!keyboardShortcutsEnabled()&&event.key.length===1)return;
    if(!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft','h','j','k','l'].includes(event.key))return;
    const items=links(),index=items.indexOf(event.target);
    if(index<0)return;
    event.preventDefault();
    if(event.key==='h'||event.key==='l'){focusResult(event.key==='h'?items[0]:items.at(-1));return;}
    const forward=['ArrowDown','ArrowRight','j'].includes(event.key);
    if(index===0&&!forward){input.focus();return;}
    const next=items[index+(forward?1:-1)];
    if(next)focusResult(next);
  });
  dialog.addEventListener('close',()=>{focusFirst=false;invalidate();});
  globalThis.window?.addEventListener('acs-songbase-updated',()=>{if(dialog.open)void refreshSongResults?.();});
  globalThis.window?.addEventListener('acs-account-content',event=>{
    if(event.detail==='song'&&dialog.open)void refreshSongResults?.();
  });
  return {open(){focusFirst=false;if(!dialog.open)showDialog(dialog);searchWork=search();input.focus({preventScroll:true});}};
}
