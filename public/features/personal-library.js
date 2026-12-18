import {esc,get,put,heading,icon,iconButton,linkButton,notice,row,shareLinkButton,time,showDialog,localDateKey,initialProfile} from '../ui.js';
import {resourcePage,resourcePages,resourceKey} from './resource-pages.js';
import {bibleTranslations} from '../bible-translations.js';
import {itemRoute} from '../item-links.js';
import {readingPlans,selectedReadingPlan,readingProgress} from './reading-storage.js';
import {expandGetRootedReading} from '../bible-references.js';
import {api} from '../api.js';
import {syncEnabled,syncStatus} from '../preference-sync.js';

// Temporarily suspend personal layout and shortcut customization without
// deleting saved choices or changing the administrator's shared resources.
export const personalPageCustomizationEnabled=false;
const pinKey='ux-pinned-pages',eventKey='ux-saved-events';
const eventChanged='acs-library-change';
const emit=()=>window.dispatchEvent(new Event(eventChanged));
const array=value=>Array.isArray(value)?value:[];
export function haptic(){
  if(globalThis.navigator?.vibrate&&globalThis.matchMedia?.('(pointer:coarse)').matches&&!matchMedia('(prefers-reduced-motion:reduce)').matches)navigator.vibrate(8);
}
export function connectionStatus(root){
  const el=root.querySelector('[data-connection-status]');
  if(!el)return;
  const lifetime=new AbortController();
  const render=()=>{
    const offline=navigator.onLine===false, sync=syncEnabled()?syncStatus():'';
    el.hidden=!offline&&!sync;
    el.textContent=offline?'Offline · saved content remains available':sync;
  };
  for(const event of ['online','offline','acs-sync-status'])window.addEventListener(event,render,{signal:lifetime.signal});
  root.addEventListener('panelhide',()=>lifetime.abort(),{once:true});
  render();
}
const record=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
export function pinnedPages(){return array(get(pinKey,[])).map(resourcePage).filter(Boolean);}
export function pinButton(href,title){
  if(!personalPageCustomizationEnabled)return '';
  const page=resourcePage(href);
  if(!page)return '';
  const active=pinnedPages().some(([,route])=>route===page[1]);
  return iconButton(active?'unpin':'pin',(active?'Unpin ':'Pin ')+title,{attributes:'data-pin-page="'+esc(page[1])+'" aria-pressed="'+active+'"'});
}
function updatePins(hrefs){
  if(!personalPageCustomizationEnabled)return false;
  if(!put(pinKey,[...new Set(hrefs)].filter(href=>resourcePage(href)).slice(0,10))){notice('Could not save shortcuts on this device.');return false;}
  emit();return true;
}
export function pinEditor(opener){
  if(!personalPageCustomizationEnabled)return;
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog';
  dialog.setAttribute('aria-label','Choose pinned shortcuts');
  const selected=new Set(pinnedPages().map(([,href])=>href));
  dialog.innerHTML='<div class="dialog-head"><h2>Pinned shortcuts</h2></div><p class="muted">Choose up to 10 pages to show on Home and More on this device.</p><form method="dialog" class="stack"><div class="ux-pin-options">'+resourcePages.map(([title,href])=>'<label class="check-label"><input type="checkbox" value="'+esc(href)+'" '+(selected.has(href)?'checked':'')+'>'+esc(title)+'</label>').join('')+'</div><p data-pin-count role="status"></p><div class="form-actions"><button class="button outline" value="cancel">Cancel</button><button class="button primary" value="save">Save shortcuts</button></div></form>';
  const inputs=[...dialog.querySelectorAll('input')];
  const picked=()=>inputs.filter(input=>input.checked).map(input=>input.value);
  function update(){
    const n=picked().length;
    dialog.querySelector('[data-pin-count]').textContent=n+' of 10 selected';
    for(const input of inputs)input.disabled=!input.checked&&n>=10;
  }
  dialog.addEventListener('change',update);
  dialog.querySelector('form').addEventListener('submit',event=>{
    if(event.submitter?.value!=='save')return;
    event.preventDefault();
    if(updatePins(picked()))dialog.close();
  });
  dialog.addEventListener('close',()=>{dialog.remove();if(opener?.isConnected)opener.focus();},{once:true});
  update();document.body.append(dialog);showDialog(dialog);
}
export function bindPersonalActions(){
  document.addEventListener('click',event=>{
    const choose=event.target.closest('[data-edit-pins]');
    if(choose){pinEditor(choose);return;}
    const pin=event.target.closest('[data-pin-page]');
    if(pin){
      if(!personalPageCustomizationEnabled)return;
      const href=resourceKey(pin.dataset.pinPage);
      if(!resourcePage(href))return;
      const pages=pinnedPages().map(([,route])=>route),index=pages.indexOf(href);
      if(index<0&&pages.length>=10){notice('You can pin up to 10 pages.');return;}
      if(index<0)pages.push(href);else pages.splice(index,1);
      if(updatePins(pages)){
        haptic();
        notice(index<0?'Shortcut pinned.':'Shortcut unpinned.',{undo:()=>{
          const now=pinnedPages().map(([,route])=>route);
          if(index<0)updatePins(now.filter(route=>route!==href));else if(!now.includes(href)&&now.length<10)updatePins([...now.slice(0,index),href,...now.slice(index)]);
        }});
      }
      return;
    }
    const save=event.target.closest('[data-save-event]');
    if(save){
      const href=itemRoute(save.dataset.saveEvent);
      if(!href?.startsWith('#events/'))return;
      const saved=record(get(eventKey,{}));
      const active=Object.hasOwn(saved,href);
      const previous=saved[href];
      if(active)delete saved[href];else saved[href]={title:save.dataset.eventTitle,copy:save.dataset.eventDate};
      if(!put(eventKey,saved)){notice('Could not save this event.');return;}
      for(const button of document.querySelectorAll('[data-save-event]'))if(button.dataset.saveEvent===href){
        button.setAttribute('aria-pressed',String(!active));button.setAttribute('aria-label',active?'Save event':'Remove saved event');
        button.title=active?'Save event':'Remove saved event';
      }
      haptic();emit();notice(active?'Event removed from My Library.':'Event saved to My Library.',{undo:()=>{
        const current=record(get(eventKey,{}));
        if(active&&!Object.hasOwn(current,href))current[href]=previous;
        else if(!active)delete current[href];
        if(put(eventKey,current)){
          for(const button of document.querySelectorAll('[data-save-event]'))if(button.dataset.saveEvent===href){
            button.setAttribute('aria-pressed',String(active));button.setAttribute('aria-label',active?'Remove saved event':'Save event');button.title=active?'Remove saved event':'Save event';
          }
          emit();
        }
      }});
      return;
    }
    const remove=event.target.closest('[data-library-remove]');
    if(remove){
      const key=remove.dataset.libraryRemove,id=remove.dataset.item;
      if(!['song-favorites','media-favorites'].includes(key))return;
      const before=array(get(key,[])).map(String);
      if(!before.includes(id))return;
      if(put(key,before.filter(value=>value!==id))){
        haptic();emit();notice('Removed from favorites.',{undo:()=>{
          const current=array(get(key,[]));
          if(!current.includes(id)&&put(key,[...current,id]))emit();
        }});
      }
    }
  });
}
function libraryMenu({title,href,key,id}){
  return '<details class="ux-item-menu"><summary class="icon-button compact-action" aria-label="More actions for '+esc(title)+'">'+icon('ellipsis')+'</summary><div>'+
    (itemRoute(href)?shareLinkButton(href,title,{label:'Share '+title}):'')+
    iconButton('heart','Remove favorite',{attributes:'data-library-remove="'+key+'" data-item="'+esc(id)+'" aria-pressed="true"'})+'</div></details>';
}
export function saveEventButton(event){
  const href='#events/'+event.id;
  const active=Object.hasOwn(record(get(eventKey,{})),href);
  return iconButton('bookmark',active?'Remove saved event':'Save event',{attributes:'data-save-event="'+esc(href)+'" data-event-title="'+esc(event.title)+'" data-event-date="'+esc(new Date(event.starts).toLocaleDateString())+'" aria-pressed="'+active+'"'});
}
export function pinSection(){
  if(!personalPageCustomizationEnabled)return '';
  return '<section class="ux-pinned block"><div class="section-head"><h2>My shortcuts</h2><button type="button" class="button text-button" data-edit-pins>Edit shortcuts</button></div><div data-pinned-links></div></section>';
}
export function wirePins(root,afterUpdate=()=>{}){
  if(!personalPageCustomizationEnabled)return;
  const target=root.querySelector('[data-pinned-links]');
  if(!target||!globalThis.window)return;
  const lifetime=new AbortController();
  function render(){
    const active=document.activeElement?.closest?.('[data-pin-page]');
    const focusHref=active&&target.contains(active)?active.dataset.pinPage:null;
    const pages=pinnedPages();
    target.innerHTML=pages.length?'<div class="ux-shortcuts">'+pages.map(([title,href,glyph])=>row({title,href,glyph,action:pinButton(href,title)})).join('')+'</div>':'<p class="muted">Pin your favorite pages for quick access.</p>';
    afterUpdate();
    if(focusHref)([...target.querySelectorAll('[data-pin-page]')].find(b=>b.dataset.pinPage===focusHref)??root.querySelector('[data-edit-pins]'))?.focus({preventScroll:true});
  }
  window.addEventListener(eventChanged,render,{signal:lifetime.signal});
  root.addEventListener('panelhide',()=>lifetime.abort(),{once:true});
  render();
}
const homeSections=[['shortcuts','My shortcuts'],['continue','Continue reading & singing'],['registered','My events & messages'],['events','Upcoming events'],['scripture','Scripture for today'],['playback','Watch & listen']];
export const homeSettings=()=>record(get('ux-home-sections',{}));
export function homeCustomize(root){
  if(!personalPageCustomizationEnabled)return;
  const settings=root.querySelector('[data-home-customize]');
  const apply=()=>{const selected=homeSettings();for(const el of root.querySelectorAll('[data-home-section]'))el.hidden=selected[el.dataset.homeSection]===false;};
  if(!settings)return;
  settings.innerHTML='<summary>Customize Home</summary><div class="ux-home-settings">'+homeSections.map(([id,title])=>'<label class="check-label"><input type="checkbox" value="'+id+'" '+(homeSettings()[id]!==false?'checked':'')+'>'+esc(title)+'</label>').join('')+'</div>';
  settings.onchange=()=>{
    const value=Object.fromEntries([...settings.querySelectorAll('input')].map(input=>[input.value,input.checked]));
    if(!put('ux-home-sections',value))notice('Could not save Home preferences.');
    apply();
  };
  apply();
}
export function rememberSong(id,title){
  if(/^\d+$|^custom-[a-f0-9-]+$|^community\/[a-f0-9]{32}$/.test(id)){
    put('ux-last-song',{id,title});
    const favorites=record(get('ux-song-titles',{}));
    if(array(get('song-favorites',[])).includes(id)){favorites[id]=title;put('ux-song-titles',favorites);}
  }
}
export async function wireHomePersonal(root){
  const resume=root.querySelector('[data-home-resume]'),registered=root.querySelector('[data-home-registered]');
  const lifetime=new AbortController();
  root.addEventListener('panelhide',()=>lifetime.abort(),{once:true});
  const active=()=>!lifetime.signal.aborted&&root.isConnected;
  const books=await import('./data.js').then(m=>m.fetchJSON('assets/rcv/books.json')).catch(()=>[]);
  if(!active())return;
  const render=async()=>{
    const lines=[];
    const bible=get('bible',null);
    if(books[bible?.book]&&Number.isInteger(bible.chapter)&&bible.chapter>0){
      const translation=get('bible-translation','rcv'),verse=bible.verse||1;
      const href='#bible/'+translation+'/'+bible.book+'/'+bible.chapter+'/'+verse;
      if(itemRoute(href))lines.push(row({title:books[bible.book][0]+' '+bible.chapter+':'+verse,copy:'Continue reading',href,glyph:'book'}));
    }
    const last=get('ux-last-song',null);
    if(last&&typeof last.id==='string'&&/^\d+$|^custom-[a-f0-9-]+$|^community\/[a-f0-9]{32}$/.test(last.id))lines.push(row({title:last.title,copy:'Continue singing',href:'#songs/'+last.id,glyph:'music'}));
    const plan=selectedReadingPlan()||'get-rooted',date=localDateKey();
    let label,name;
    if(plan==='get-rooted'){
      label=new Map(array(get('get-rooted-schedule',[]))).get(date)??(await import('./bible.js')).getRootedScheduleEntry()?.reading;
      name='Get Rooted';
    }else{
      const choice=readingPlans().find(p=>p.id===plan)??array(get('preset-reading-plans',[])).find(p=>'preset:'+p.id===plan);
      label=new Map(array(choice?.entries)).get(date);name=choice?.name;
    }
    const chapters=label?expandGetRootedReading(label,books):[];
    if(chapters.length){
      const unique=[...new Set(chapters.map(c=>c.book+':'+c.chapter))],progress=readingProgress(plan);
      const done=unique.filter(key=>progress[date+':'+key]).length;
      lines.unshift(row({title:name+' · Today',copy:label+' · '+done+' of '+unique.length+' marked',href:'#bible/plan/'+encodeURIComponent(plan)+'/'+date,glyph:'book'}));
    }
    if(active())resume.innerHTML=lines.join('')||row({title:'Open the Bible',href:'#bible',glyph:'book'});
  };
  void render();
  window.addEventListener('acs-account-content',()=>void render(),{signal:lifetime.signal});
  if(!initialProfile?.email){registered.closest('[data-home-section]').hidden=true;return;}
  function messages(){
    const badge=document.querySelector('.header-messages .header-unread');
    return row({title:'Messages',href:'#messages',copy:badge&&!badge.hidden?badge.textContent+' unread':'Open conversations',glyph:'message'});
  }
  let events=[];
  const update=()=>{if(active())registered.innerHTML=messages()+events.map(e=>row({title:e.title,copy:'Going · '+new Date(e.starts).toLocaleDateString(),href:'#events/'+e.id,glyph:'calendar'})).join('');};
  update();
  const badge=document.querySelector('.header-messages .header-unread');
  const observer=new MutationObserver(update);
  if(badge)observer.observe(badge,{attributes:true,childList:true,subtree:true});
  lifetime.signal.addEventListener('abort',()=>observer.disconnect());
  try{
    const data=await api('events?view=upcoming&mine=1',{signal:lifetime.signal});
    events=data.events.slice(0,5);update();
  }catch{}
}
export async function renderLibrary(view,{store,player,loadMedia}){
  view.innerHTML=heading('My Library',personalPageCustomizationEnabled?'Favorites, bookmarks, marked verses and pinned pages.':'Favorites, bookmarks, marked verses and downloads.')+'<p class="muted ux-connection-status" data-connection-status hidden></p>'+
    '<div class="ux-library-tabs" role="group" aria-label="Library filter">'+[['all','All'],['songs','Songs'],['verses','Verses'],['recordings','Recordings'],['events','Events'],...(personalPageCustomizationEnabled?[['pages','Pages']]:[]),['downloads','Downloads']].map(([id,title])=>'<button class="button outline" type="button" data-library-filter="'+id+'" aria-pressed="'+(id==='all')+'">'+title+'</button>').join('')+'</div><div class="stack" data-library-content role="status">Loading library…</div>';
  const area=view.querySelector('[data-library-content]');
  area.removeAttribute('role');
  connectionStatus(view);
  let filter='all',songs=[],books=[],active=true,downloads;
  const lifetime=new AbortController();
  view.addEventListener('panelhide',()=>{active=false;lifetime.abort();downloads?.dispatchEvent(new Event('panelhide'));},{once:true});
  const section=(name,items,fallback)=>'<section class="block"><div class="section-head"><h2>'+name+'</h2></div><div class="stack">'+(items.join('')||'<p class="muted">'+fallback+'</p>')+'</div></section>';
  function render(){
    if(!active)return;
    downloads?.dispatchEvent(new Event('panelhide'));downloads=null;
    if(filter==='downloads'){
      area.innerHTML='';downloads=document.createElement('div');area.append(downloads);
      const target=downloads;
      void import('../offline-media.js').then(m=>{if(active&&target===downloads&&target.isConnected)m.downloadsView(target,player);});return;
    }
    const clips=new Map(store.catalog.filter(item=>!item.community).map(item=>[item.id,item]));
    const savedSongs=new Map(songs.map(song=>[String(song.id),song]));
    const titles=record(get('ux-song-titles',{}));
    const songRows=array(get('song-favorites',[])).map(String).filter(id=>/^\d+$|^custom-[a-f0-9-]+$|^community\/[a-f0-9]{32}$/.test(id)).map(id=>{
      const title=savedSongs.get(id)?.title??titles[id]??'Saved song '+id,href='#songs/'+id;
      return row({title,href,glyph:'music',action:libraryMenu({title,href,key:'song-favorites',id})});
    });
    const verses=Object.entries(record(get('verse-tools',{}))).flatMap(([id,value])=>{
      if(!value||typeof value!=='object')return [];
      const parts=id.replace(/^passage:/,'').split(':');
      const translation=parts.length===4?parts.shift():'rcv';
      const [book,chapter,verse]=parts.map(Number),legacy=!id.startsWith('passage:');
      if(!Object.hasOwn(bibleTranslations,translation)||!books[book]||chapter<1||verse<1||!(value.saved??legacy)&&!(value.highlight??legacy)&&!value.note)return [];
      const href=itemRoute('#bible/'+translation+'/'+book+'/'+chapter+'/'+verse);
      return href?[row({title:value.ref||books[book][0]+' '+chapter+':'+verse,copy:value.note||value.text,href,glyph:'book'})]:[];
    });
    const recordingRows=[...new Set([...array(get('media-favorites',[])),...Object.keys(record(get('media-bookmarks',{})))])].flatMap(id=>{
      const item=clips.get(id);
      if(!item)return [];
      const positions=array(get('media-bookmarks',{})[id]).filter(Number.isFinite);
      const info=positions.length?'Bookmarks: '+positions.map(time).join(', '):'Favorite recording';
      const href='#play/'+id, favorite=array(get('media-favorites',[])).includes(id);
      return [row({title:item.title,copy:info,href,glyph:'headphones',action:favorite?libraryMenu({title:item.title,href,key:'media-favorites',id}):shareLinkButton(href,item.title)}),
        ...positions.filter(pos=>pos>=0).map(pos=>'<button type="button" class="button outline ux-bookmark-jump" data-library-bookmark="'+esc(id)+'" data-bookmark-position="'+pos+'">'+icon('play')+esc(item.title+' · '+time(pos))+'</button>')];
    });
    const eventRows=Object.entries(record(get(eventKey,{}))).flatMap(([href,event])=>itemRoute(href)?.startsWith('#events/')&&event?.title?[row({title:event.title,copy:event.copy,href,glyph:'calendar',action:iconButton('bookmark','Remove saved event',{attributes:'data-save-event="'+esc(href)+'" aria-pressed="true"'})})]:[]);
    const sections=[
      ['songs','Favorite songs',songRows,'Favorite songs appear here.'],
      ['verses','Marked verses',verses,'Mark, highlight or add a note to a Bible verse.'],
      ['recordings','Saved recordings',recordingRows,'Favorite recordings and playback bookmarks appear here.'],
      ['events','Saved events',eventRows,'Save an event with its bookmark button.'],
      ...(personalPageCustomizationEnabled?[['pages','Pinned pages',pinnedPages().map(([title,href,glyph])=>row({title,href,glyph,action:pinButton(href,title)})),'Pin pages from More or Home.']]:[])
    ];
    area.innerHTML=sections.filter(([id])=>filter==='all'||filter===id).map(([,name,items,fallback])=>section(name,items,fallback)).join('')+(filter==='all'?section('Downloads',[row({title:'Downloaded recordings',href:'#downloads',glyph:'folder'})],''):'')+(personalPageCustomizationEnabled&&filter==='pages'?'<button type="button" class="button outline" data-edit-pins>Edit shortcuts</button>':'');
  }
  view.querySelector('.ux-library-tabs').onclick=event=>{
    const button=event.target.closest('[data-library-filter]');if(!button)return;
    filter=button.dataset.libraryFilter;
    for(const sibling of view.querySelectorAll('[data-library-filter]'))sibling.setAttribute('aria-pressed',String(sibling===button));
    render();
  };
  window.addEventListener(eventChanged,render,{signal:lifetime.signal});
  window.addEventListener('acs-preference-change',()=>{if(filter!=='downloads')render();},{signal:lifetime.signal});
  render();
  const [catalog,bookList]=await Promise.all([
    import('./offline-library.js').then(m=>m.songCatalog()).catch(()=>[]),
    import('./data.js').then(m=>m.fetchJSON('assets/rcv/books.json')).catch(()=>[]),
    loadMedia()
  ]);
  if(!active)return;
  songs=[...catalog,...(await import('./custom-songs.js')).customSongs()];books=bookList;
  if(filter!=='downloads')render();
}
