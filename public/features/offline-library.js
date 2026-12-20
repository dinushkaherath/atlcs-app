import {lookupItemRoute} from '../item-links.js';
import {holdWork,requestJSON} from '../api.js';
import {songVersions} from '../song-lyrics.js';
import {mergeSongbase,hymnalBooks,hymnalDestination} from '../songbase-data.js';
export {mergeSongbase};
const key='/assets/songbase-offline-library-v1.json';
const cacheName='acs-songbase-library-v1';
const hymnalKey='/assets/english-hymnal-current.json';
const bundledHymnal='/assets/english-hymnal-index.json';
const checkInterval=60*60*1000;
const printedHymns=1348;
const {english:englishBook,...translatedBooks}=hymnalBooks;
const checkedIndexes=new WeakMap();
let snapshotPromise,hymnalPromise,translatedPromise,catalogPromise,pending,lastAttempt=0;
let syncState='idle',syncError='';

function hymnalSongs(data) {
  if (!data || typeof data!=='object' || Array.isArray(data)) return null;
  if(checkedIndexes.has(data))return checkedIndexes.get(data);
  const numbers=new Set();
  let valid=true;
  for(const [id,number] of Object.entries(data)){
    if(!/^[1-9]\d*$/.test(id)||!/^[1-9]\d*$/.test(String(number))){valid=false;break;}
    numbers.add(Number(number));
  }
  for(let number=1;valid&&number<=printedHymns;number++)if(!numbers.has(number))valid=false;
  const index=valid?data:null;
  checkedIndexes.set(data,index);
  return index;
}

function indexFrom(snapshot){
  return Array.isArray(snapshot?.books)?hymnalSongs(snapshot.books.find(book=>book.slug==='english_hymnal')?.songs):null;
}

async function hymnalIndex() {
  hymnalPromise??=(async()=>{
    if(globalThis.caches){
      try{
        const cache=await caches.open(cacheName);
        const current=hymnalSongs((await (await cache.match(hymnalKey))?.json())?.songs);
        if(current)return current;
      }catch{/* The bundled index is independent of the library cache. */}
    }
    return hymnalSongs((await requestJSON(bundledHymnal)).songs);
  })().catch(()=>{hymnalPromise=null;return null;});
  return hymnalPromise;
}

function bookSongs(books,slug){
  return Array.isArray(books)?books.find(book=>book.slug===slug)?.songs:null;
}

async function translatedHymnals(snapshot){
  const books=snapshot?.books;
  const missing=Object.values(translatedBooks).filter(slug=>!bookSongs(books,slug));
  if(!missing.length)return books;
  translatedPromise??=requestJSON('/assets/translated-hymnal-index.json').then(data=>data.books)
    .catch(()=>{translatedPromise=null;return null;});
  const bundled=await translatedPromise;
  return [...(books??[]),...(Array.isArray(bundled)?bundled.filter(book=>missing.includes(book.slug)):[])];
}

function hymnNumber(id,lang,index,books){
  const number=lang==='english'?index?.[id]:bookSongs(books,translatedBooks[lang])?.[id];
  return /^[1-9]\d*$/.test(number??'')&&(lang!=='english'||Number(number)<=printedHymns)?String(number):null;
}

function announceSync(state,error='') {
  syncState=state;
  syncError=error;
  globalThis.window?.dispatchEvent(new Event('acs-songbase-status'));
}

async function savedLibrary(){
  if(!globalThis.caches)return null;
  snapshotPromise??=(async()=>{try{return await (await (await caches.open(cacheName)).match(key))?.json()||null;}catch{return null;}})();
  return snapshotPromise;
}
export async function syncSongbase({force=false}={}){
  if(!globalThis.caches){announceSync('failed','Offline storage is unavailable in this browser.');return false;}
  if(globalThis.navigator?.onLine===false){announceSync('offline');return false;}
  if(pending)return pending;
  if(!force&&Date.now()-lastAttempt<60000)return false;
  lastAttempt=Date.now();
  // Quiet: the sync runs on its own and resumes from its cursor, so it only holds back automatic updates.
  const release=holdWork('Songbase download',{quiet:true});
  pending=(async()=>{
    const previous=await savedLibrary();
    const bookIndex=indexFrom(previous);
    if(!force&&bookIndex&&Number.isSafeInteger(previous.cursor)&&previous.cursor<=Date.now()+60000&&Date.now()-previous.cursor<checkInterval){
      announceSync('current');
      return true;
    }
    announceSync('checking');
    let useBackend=true;
    const download=(cursor,revision)=>{
      const query=new URLSearchParams();
      if(useBackend)query.set('backend','1');
      if(cursor)query.set('updated_at',String(cursor));
      if(revision)query.set('revision',revision);
      const search=query.toString();
      return requestJSON('/api/songbase-library'+(search?'?'+search:''),{cache:'no-store'},90000);
    };
    // A small overlap catches writes made while Songbase produces the previous response.
    const base=bookIndex&&Array.isArray(previous?.songs)&&Number.isSafeInteger(previous.cursor)&&previous.cursor>0?previous:null;
    // A backend revision identifies the actual content, not just the last check.
    const savedRevision=previous?.backendRevision;
    const revision=typeof savedRevision==='string'&&/^[a-f0-9-]{36}$/.test(savedRevision)&&previous?.songs?.length?savedRevision:null;
    const stale=data=>Number.isSafeInteger(data?.backendSyncedAt)&&Date.now()-data.backendSyncedAt>2*checkInterval;
    const finish=data=>{
      if(stale(data)){announceSync('failed','The server catalog has not synchronized with Songbase recently.');return false;}
      announceSync('current');return true;
    };
    const apply=(snapshot,data)=>{
      const updated=mergeSongbase(data?.fullSnapshot?null:snapshot,data);
      if(previous?.cursor>updated.cursor)throw Error('The server catalog is older than the saved library.');
      if(data?.fullSnapshot&&typeof data.backendRevision==='string')updated.backendRevision=data.backendRevision;
      return updated;
    };
    let next,data;
    try{
      const cursor=base?Math.max(1,base.cursor-1000):null;
      data=await download(cursor,revision);
      if(data?.fullSnapshot&&Date.parse(data.data_updated_between?.[1])<previous?.cursor){
        // The device may have checked the live upstream while R2 was unavailable.
        useBackend=false;
        data=await download(cursor);
      }
      if(data?.unchanged===true){
        if(!revision||data.backendRevision!==revision||data.songCount!==previous.songs.length)throw Error('Invalid Songbase revision');
        return finish(data);
      }
      next=apply(base,data);
    }catch(error){
      if(!base||!(error instanceof Error)||!/^Invalid Songbase|^Incomplete Songbase|^Missing Songbase/.test(error.message))throw error;
      data=await download();next=apply(null,data);
    }
    const nextIndex=indexFrom(next);
    // Each cache entry is replaced atomically. The hymnal remains usable independently.
    const cache=await caches.open(cacheName);
    await cache.put(key,Response.json(next));
    snapshotPromise=Promise.resolve(next);
    catalogPromise=null;
    try{
      if(nextIndex){
        await cache.put(hymnalKey,Response.json({songs:nextIndex}));
        hymnalPromise=Promise.resolve(nextIndex);
      }
    }catch{/* Lyrics are already saved; the bundled hymnal remains available. */}
    finally{
      globalThis.window?.dispatchEvent(new Event('acs-songbase-updated'));
    }
    return finish(data);
  })().catch(error=>{announceSync('failed',error?.message||'Unknown download error.');return false;}).finally(()=>{pending=null;release();});
  return pending;
}
export function startOfflineLibrary(){
  // Opening or returning to the app is an explicit opportunity to check the
  // upstream cursor, even if the local snapshot was updated moments ago.
  // Coalesce pageshow/visibilitychange for the same foreground transition.
  let foreground=false;
  const check=()=>{
    if(document.hidden){foreground=false;return;}
    if(foreground)return;
    foreground=true;
    void syncSongbase({force:true});
  };
  check();
  window.addEventListener('online',()=>{if(!document.hidden)void syncSongbase({force:true});});
  window.addEventListener('offline',()=>announceSync('offline'));
  window.addEventListener('pagehide',()=>{foreground=false;});
  window.addEventListener('pageshow',check);
  document.addEventListener('visibilitychange',check);
}

export function normalizeSongText(text) {
  return text.normalize('NFKC').replace(/[‘’]/g,"'").replace(/\s+/g,' ').trim().toLocaleLowerCase();
}

const searchableText=text=>normalizeSongText(text).replace(/'/g,'').replace(/[^\p{L}\p{N}\p{M}]+/gu,' ').trim();
const withoutAnnotations=text=>text.replace(/^[ \t]*#[^\r\n]*/gm,'').replace(/\[[^\]\n]*\]/g,'');

export function hymnQuery(term){
  const match=term.trim().match(/^(?:(?:hymn(?:al)?|hymns)\s*)?#?\s*(\d+)\s*$/i);
  return match?String(Number(match[1])):null;
}

export async function hymnSongId({book,number}){
  const saved=await savedLibrary();
  const index=book===englishBook?indexFrom(saved)||await hymnalIndex():bookSongs(await translatedHymnals(saved),book);
  if(!index)throw Error('The hymnal index is unavailable. Try again when connected.');
  return Object.keys(index).find(id=>String(index[id])===number)??null;
}

export function searchSongs(songs,term,limit=Infinity){
  const route=lookupItemRoute(term);
  if(route){
    if(!route.startsWith('#songs/'))return [];
    const part=route.slice(7),hymn=hymnalDestination(part);
    return songs.filter(song=>hymn?String(song.hymnNumber)===hymn.number&&hymnalBooks[song.lang]===hymn.book:String(song.id)===part).slice(0,limit);
  }
  const number=hymnQuery(term);
  const query=searchableText(term);
  if(number===null&&!query)return [];
  const matches=[];
  for(const song of songs){
    const title=song.searchTitle??searchableText(song.title);
    let rank;
    if(number!==null){
      if(String(song.hymnNumber)!==number)continue;
      rank=0;
    }else if(title===query)rank=0;
    else if(title.startsWith(query))rank=1;
    else if(title.includes(query))rank=2;
    else if(song.lyricVersions?.some(lyrics=>lyrics.includes(query))||
      song.custom&&searchableText(withoutAnnotations(song.lyrics)+' '+song.author).includes(query))rank=3;
    else continue;
    matches.push({song,rank});
  }
  return matches.sort((a,b)=>a.rank-b.rank||a.song.title.localeCompare(b.song.title)).slice(0,limit).map(({song})=>song);
}

export function songCatalog(){
  if(catalogPromise)return catalogPromise;
  const loading=Promise.all([savedLibrary(),hymnalIndex()]).then(async ([saved,hymnal])=>{
    const songs=Array.isArray(saved?.songs)?saved.songs:await requestJSON('/assets/song-index.json');
    const index=indexFrom(saved)||hymnal;
    const books=songs.some(song=>Object.hasOwn(translatedBooks,song.lang))?await translatedHymnals(saved):null;
    const catalog=[];
    let sliceStart=performance.now();
    for(const {id,title,lang,lyrics} of songs){
      const number=hymnNumber(id,lang,index,books);
      const song={id,title,lang,searchTitle:searchableText(title),...(number?{hymnNumber:number}:{})};
      if(typeof lyrics==='string'){
        const lines=withoutAnnotations(lyrics).split(/\r?\n/);
        song.firstLine=normalizeSongText(lines.find(line=>line.trim())||'');
        song.lyricVersions=songVersions(lyrics).map(version=>searchableText(withoutAnnotations(version.lyrics)));
      }
      catalog.push(song);
      if(globalThis.window&&performance.now()-sliceStart>8){
        // Give rendering and input a turn while indexing the offline lyrics.
        if(globalThis.scheduler?.yield)await globalThis.scheduler.yield();
        else await new Promise(resolve=>setTimeout(resolve,0));
        sliceStart=performance.now();
      }
    }
    return catalog;
  }).catch(error=>{if(catalogPromise===loading)catalogPromise=null;throw error;});
  return catalogPromise=loading;
}
export async function offlineSong(id){
  const saved=await savedLibrary();
  const song=Array.isArray(saved?.songs)?saved.songs.find(s=>String(s.id)===id):null;
  if(!song&&globalThis.navigator?.onLine===false)throw Error('Open ACS with internet to download the full Songbase library first.');
  const detail=song?{title:song.title,language:song.lang,lyrics:song.lyrics,...(song.links?{links:song.links}:{})}:await requestJSON('/api/songs/'+id,{cache:'no-store'});
  const lang=detail.language;
  const index=lang==='english'?indexFrom(saved)||await hymnalIndex():null;
  const books=Object.hasOwn(translatedBooks,lang)?await translatedHymnals(saved):null;
  const number=hymnNumber(id,lang,index,books);
  return number?{...detail,hymnNumber:number}:detail;
}
// The same song in other languages: Songbase's links in either direction,
// and the songs those link to, named from the saved library or the bundled index.
export async function songTranslations(id,links=[]){
  const saved=await savedLibrary();
  // A library saved before links were kept has none: ask Songbase through the
  // server for this song's links until the device downloads a linked copy.
  if(!links?.length&&Array.isArray(saved?.songs)&&saved.linked!==true&&globalThis.navigator?.onLine!==false){
    links=await requestJSON('/api/songs/'+id,{},8000).then(detail=>Array.isArray(detail?.links)?detail.links:[],()=>[]);
  }
  links=Array.isArray(links)?links:[];
  const songs=Array.isArray(saved?.songs)?saved.songs:await requestJSON('/assets/song-index.json').catch(()=>[]);
  const byId=new Map(songs.map(song=>[song.id,song]));
  const own=Number(id),related=new Set(links);
  for(const link of links)for(const next of byId.get(link)?.links||[])related.add(next);
  for(const song of songs)if(song.links?.includes(own))related.add(song.id);
  related.delete(own);
  return [...related].map(link=>byId.get(link)).filter(Boolean).map(({id,title,lang})=>({id,title,lang}))
    .sort((a,b)=>a.lang.localeCompare(b.lang)||a.title.localeCompare(b.title));
}
export async function offlineLibraryStatus(){
  const saved=await savedLibrary();
  return {count:saved?.songs?.length||0,complete:Boolean(saved?.songs?.length&&Number.isSafeInteger(saved.cursor)),state:syncState,error:syncError};
}
