import {requestJSON,whileHolding} from '../api.js';
import {bibleBookPath,bibleTranslations} from '../bible-translations.js';

const translationCache='atlcs-bible-versions-v1';
const inFlight=new Map();

async function loadTranslationBook(code,book,requireCurrent){
  const {default:revisions}=await import('../bible-book-revisions.js');
  const revision=revisions[code]?.[book];
  if(!revision)throw new Error('Unknown Bible book.');
  const path='/'+bibleBookPath(code,book);
  const cache=await globalThis.caches?.open(translationCache).catch(()=>null);
  const saved=await cache?.match(path).catch(()=>null);
  if(saved?.headers.get('X-ACS-Book-Revision')===revision)return saved.json();
  try{
    if(navigator.onLine===false)throw new Error('Connect to download this book.');
    const response=await fetch(path+'?revision='+revision,{cache:'no-cache',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error('This book could not be downloaded.');
    const bytes=await response.arrayBuffer();
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    const actual=Array.from(digest.slice(0,8),byte=>byte.toString(16).padStart(2,'0')).join('');
    if(actual!==revision)throw new Error('This translation has changed. Check for an app update.');
    const data=JSON.parse(new TextDecoder().decode(bytes));
    if(cache){
      const write=cache.put(path,new Response(bytes,{headers:{'Content-Type':'application/json','X-ACS-Book-Revision':revision}}));
      if(requireCurrent)await write;
      else await write.catch(()=>{});
    }else if(requireCurrent)throw new Error('Offline storage is unavailable.');
    return data;
  }catch(error){
    if(saved&&!requireCurrent)return saved.json();
    throw error;
  }
}

function translationBook(code,book,requireCurrent=false){
  const key=code+'/'+book+'/'+requireCurrent;
  if(!inFlight.has(key))inFlight.set(key,loadTranslationBook(code,book,requireCurrent).finally(()=>inFlight.delete(key)));
  return inFlight.get(key);
}

export async function downloadTranslation(code,progress){
  if(code==='rcv'||!Object.hasOwn(bibleTranslations,code))return;
  let done=0;
  await whileHolding('Bible translation download',async()=>{
    for(let start=0;start<66;start+=3){
      await Promise.all(Array.from({length:Math.min(3,66-start)},async (_,offset)=>{
        await translationBook(code,start+offset,true);
        progress(++done);
      }));
    }
  });
}

async function cachedBible(url){
  try{
    const script=navigator.serviceWorker?.controller?.scriptURL;
    const version=script&&new URL(script).searchParams.get('v');
    let response=version&&await caches.match(url,{cacheName:'atlcs-static-'+version});
    response||=await caches.match(url);
    return response?.ok?await response.json():null;
  }catch{return null;}
}

export async function fetchJSON(url) {
  const alternate=/^\/?assets\/bible\/([a-z]+)\/(\d{1,2})\.json$/.exec(url);
  if(alternate)return translationBook(alternate[1],Number(alternate[2]));
  const bible=/^\/?assets\/rcv\/(?:books|[0-9]{1,2})\.json$/.test(url);
  if(bible&&globalThis.navigator?.onLine===false){
    const saved=await cachedBible(url);
    if(saved)return saved;
  }
  try{return await requestJSON(url);}
  catch(error){
    if(bible){
      const saved=await cachedBible(url);
      if(saved)return saved;
    }
    throw error;
  }
}
