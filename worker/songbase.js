import { RequestError } from './common.js';
import { json } from './http.js';
import {mergeSongbase,songLinks} from '../public/songbase-data.js';

const freshFor=15*60*1000;
const retainFor=60*60*1000;
const previewCache=new Map();
const entities={quot:'"',amp:'&',apos:"'",lt:'<',gt:'>'};

class SongbaseError extends RequestError {
  constructor(message,status,{temporary=false,retry=temporary}={}) {
    super(message,status);
    this.temporary=temporary;
    this.retry=retry;
  }
}

export function readSongbasePage(page) {
  // Songbase embeds the detail payload on its public song page.
  for (const [tag] of page.matchAll(/<div\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    if (!/\sdata-react-class\s*=\s*(["'])SongApp\1/.test(tag)) continue;
    const props=tag.match(/\sdata-react-props\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    if (!props) break;
    try {
      const decoded=(props[1]??props[2]).replace(/&(quot|amp|apos|lt|gt|#\d+|#x[\da-f]+);/gi,(entity,key)=>{
        if (!key.startsWith('#')) return entities[key.toLowerCase()];
        const code=Number(key.replace(/^#x/i,'0x').replace(/^#/,''));
        return code<=0x10ffff?String.fromCodePoint(code):entity;
      });
      return JSON.parse(decoded);
    } catch {/* Treat invalid song data as an upstream format error. */}
    break;
  }
  return null;
}

function readSong(page,id) {
  const song=readSongbasePage(page)?.preloaded_song;
  if(String(song?.id)===id&&typeof song.title==='string'&&typeof song.lang==='string'&&typeof song.lyrics==='string'){
    const links=songLinks(song.language_links).filter(link=>String(link)!==id);
    return {title:song.title,language:song.lang,lyrics:song.lyrics,...(links.length?{links}:{})};
  }
  throw new SongbaseError('Songbase returned an unreadable song.',502);
}

async function fetchSong(id) {
  const signal=AbortSignal.timeout(4000);
  try {
    const response=await fetch('https://songbase.life/'+id,{redirect:'manual',signal});
    if (response.ok) return readSong(await response.text(),id);
    await response.body?.cancel().catch(()=>{});
    const {status}=response;
    if (status===404||status===410) throw new SongbaseError('This song is no longer available on Songbase.',404);
    if (status>=300&&status<400) throw new SongbaseError('Songbase redirected this song unexpectedly.',502);
    if (status===429) throw new SongbaseError('Songbase is limiting requests. Try again later.',503,{temporary:true,retry:false});
    if (status===408||status>=500) {
      throw new SongbaseError('Songbase is having trouble loading this song. Try again shortly.',503,{temporary:true,retry:!response.headers.has('Retry-After')});
    }
    throw new SongbaseError('Songbase declined the request for this song.',502);
  } catch (error) {
    if (error instanceof SongbaseError) throw error;
    if (signal.aborted) throw new SongbaseError('Songbase took too long to respond. Try again shortly.',504,{temporary:true});
    throw new SongbaseError('The app could not reach Songbase. Try again shortly.',502,{temporary:true});
  }
}

async function cachedSong(cache,key) {
  try {
    const entry=cache?await (await cache.match(key))?.json():previewCache.get(key);
    if (entry?.song&&entry.savedAt+retainFor>Date.now()) return entry;
  } catch {/* A cache failure should leave live song requests available. */}
}

async function saveSong(cache,key,song) {
  const entry={song,savedAt:Date.now()};
  if (cache) {
    await cache.put(key,Response.json(entry,{headers:{'Cache-Control':'public, max-age='+retainFor/1000}}));
    return;
  }
  previewCache.delete(key);
  previewCache.set(key,entry);
  if (previewCache.size>128) previewCache.delete(previewCache.keys().next().value);
}

export async function songDetail(origin,id,ctx) {
  const cache=globalThis.caches?.default;
  // Canonical cache key excludes incoming cookies, query strings, and range headers.
  const key=origin+'/api/songbase-cache/v1/'+id;
  const saved=await cachedSong(cache,key);
  if (saved&&saved.savedAt+freshFor>Date.now()) return json(saved.song);

  for (let attempt=0;;attempt++) {
    try {
      const song=await fetchSong(id);
      ctx.waitUntil(saveSong(cache,key,song).catch(()=>{}));
      return json(song);
    } catch (error) {
      if (error.retry&&attempt===0) {
        await new Promise(resolve=>setTimeout(resolve,250));
        continue;
      }
      if (error.temporary&&saved&&saved.savedAt+retainFor>Date.now()) return json({...saved.song,cached:true});
      if (saved&&!error.temporary) {
        if (cache) await cache.delete(key).catch(()=>{});
        else previewCache.delete(key);
      }
      throw error;
    }
  }
}

// A private, derived R2 catalog is separate from user media and backups.
export const SONGBASE_KEY='catalog-v1.json';
const syncInterval=60*60*1000;
const maxLibraryBytes=32*1024*1024;
const revisionPattern=/^[a-f0-9-]{36}$/;
function metadata(object){
  const m=object?.customMetadata;
  if(!m||!revisionPattern.test(m.revision||''))return null;
  const checkedAt=Number(m.checkedAt),cursor=Number(m.cursor),count=Number(m.count);
  if(!Number.isSafeInteger(checkedAt)||checkedAt<=0||!Number.isSafeInteger(cursor)||cursor<=0||!Number.isSafeInteger(count)||count<1)return null;
  return {revision:m.revision,checkedAt,cursor,count};
}
async function fetchLibrary(cursor,{scheduled=false}={}){
  const upstream='https://songbase.life/api/v2/app_data'+(cursor?'?updated_at='+cursor:'');
  let response;
  const signal=AbortSignal.timeout(90000);
  try{
    response=await fetch(upstream,{redirect:'manual',signal,
      ...(!cursor&&!scheduled?{cf:{cacheEverything:true,cacheTtlByStatus:{'200':300,'201-599':-1}}}:{}),
      ...(scheduled?{cache:'no-store'}:{})});
  }catch{throw new RequestError(signal.aborted?'Songbase library request timed out.':'The ATLCS server could not reach Songbase.',503);}
  if(!response.ok||!response.headers.get('content-type')?.toLowerCase().includes('application/json')){
    await response.body?.cancel().catch(()=>{});
    if(response.status>=300&&response.status<400)throw new RequestError('Songbase redirected the library request unexpectedly.',503);
    throw new RequestError(!response.ok?'Songbase returned HTTP '+response.status+'.':'Songbase returned a non-JSON library response.',503);
  }
  return response;
}
async function boundedLibrary(response){
  const reader=response.body?.getReader();
  if(!reader)throw Error('Songbase returned an empty library.');
  let size=0;const chunks=[];
  try{
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
      if(size>maxLibraryBytes){await reader.cancel().catch(()=>{});throw Error('Songbase library exceeds the configured size limit.');}chunks.push(value);}
  }finally{reader.releaseLock();}
  return JSON.parse(await new Blob(chunks).text());
}
function fullPayload(next,m){
  return {fullSnapshot:true,backendRevision:m.revision,backendSyncedAt:m.checkedAt,
    songs:next.songs,books:next.books||[],...(next.linked?{linked:true}:{}),destroyed:{songs:[],books:[]},songCount:next.songs.length,
    data_updated_between:[null,new Date(next.cursor).toISOString()]};
}
// The existing five-minute Cron trigger initializes the catalog, retries failures,
// and checks Songbase hourly after a successful update. No public request writes R2.
export async function syncSongbaseBackend(env,now=Date.now()){
  const bucket=env.SONGBASE_BUCKET;if(!bucket)return;
  const head=await bucket.head(SONGBASE_KEY),m=metadata(head);
  if(m&&now>=m.checkedAt&&now-m.checkedAt<syncInterval)return;
  let previous=null;
  if(m){
    try{const stored=await bucket.get(SONGBASE_KEY);if(stored&&stored.etag===head.etag){previous=mergeSongbase(null,await boundedLibrary(stored));if(previous.cursor!==m.cursor||previous.songs.length!==m.count||!previous.linked)previous=null;}}
    catch{/* An invalid cache is repaired from a full snapshot. */}
  }
  let next;
  if(previous){
    const response=await fetchLibrary(Math.max(1,previous.cursor-1000),{scheduled:true});
    try{next=mergeSongbase(previous,await boundedLibrary(response));}catch{/* An unreadable or mismatched delta requires a full snapshot. */}
  }
  if(!next)next=mergeSongbase(null,await boundedLibrary(await fetchLibrary(null,{scheduled:true})));
  if(m&&next.cursor<m.cursor)throw Error('Songbase returned an older library.');
  if(next.cursor>now+5*60*1000)throw Error('Songbase returned a future update cursor.');
  // Compare normalized content, not the moving upstream timestamp. Unchanged
  // catalogs keep their revision so devices need not redownload all lyrics.
  const unchanged=previous&&JSON.stringify(previous.songs)===JSON.stringify(next.songs)&&JSON.stringify(previous.books||[])===JSON.stringify(next.books||[]);
  const info={revision:unchanged?m.revision:crypto.randomUUID(),checkedAt:now,cursor:next.cursor,count:next.songs.length};
  const body=JSON.stringify(fullPayload(next,info));
  if(new Blob([body]).size>maxLibraryBytes)throw Error('Songbase catalog exceeds the configured size limit.');
  // Compare-and-swap prevents a slow overlapping job from rolling back newer data.
  await bucket.put(SONGBASE_KEY,body,{onlyIf:head?{etagMatches:head.etag}:new Headers({'If-None-Match':'*'}),
    httpMetadata:{contentType:'application/json'},customMetadata:Object.fromEntries(Object.entries(info).map(([k,v])=>[k,String(v)]))});
}
export async function songLibrary(url,env={}){
  const cursor=url.searchParams.get('updated_at');
  if(cursor!==null&&(!/^\d{1,13}$/.test(cursor)||Number(cursor)>Date.now()+60000))throw new RequestError('Invalid Songbase update cursor.',400);
  const revision=url.searchParams.get('revision');
  if(revision!==null&&!revisionPattern.test(revision))throw new RequestError('Invalid catalog revision.',400);
  if(url.searchParams.get('backend')==='1'&&env.SONGBASE_BUCKET){
    try{
      // One read: an unchanged catalog drops the body unread.
      const stored=await env.SONGBASE_BUCKET.get(SONGBASE_KEY),m=metadata(stored);
      if(m){
        if(revision===m.revision){
          await stored.body?.cancel?.();
          return json({unchanged:true,backendRevision:m.revision,backendSyncedAt:m.checkedAt,cursor:m.cursor,songCount:m.count});
        }
        if(stored.body)return new Response(stored.body,{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
      }else await stored?.body?.cancel?.();
    }catch{/* Live upstream remains a fallback if R2 cannot be read. */}
  }
  // Legacy devices and initial bootstrap retain the upstream incremental API.
  const response=await fetchLibrary(cursor);
  return new Response(response.body,{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
}
