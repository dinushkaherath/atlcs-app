import {recordDownload} from './media-analytics.js';
import {youtubeId} from './youtube.js';
import {holdWork} from './api.js';
import {confirmAction,esc,heading,empty,notice,linkButton,iconButton} from './ui.js';

const cacheName='atlcs-recorded-media';
const activeDownloads=new Set();
let opening;
function db(){
  return opening??=new Promise((resolve,reject)=>{
    const req=indexedDB.open('atlcs-offline-media',2);
    req.onupgradeneeded=()=>{
      if(!req.result.objectStoreNames.contains('recordings'))req.result.createObjectStore('recordings',{keyPath:'key'});
      req.result.createObjectStore('partials',{keyPath:'key'});
    };
    req.onsuccess=()=>{
      const database=req.result;
      database.onversionchange=()=>{database.close();opening=null;};
      resolve(database);
    };
    req.onerror=()=>{opening=null;reject(req.error);};
  });
}
async function operation(mode,fn,storeName='recordings'){
  const database=await db();
  return new Promise((resolve,reject)=>{
    const transaction=database.transaction(storeName,mode),request=fn(transaction.objectStore(storeName));
    transaction.oncomplete=()=>resolve(request.result);
    transaction.onabort=transaction.onerror=()=>reject(transaction.error||request.error);
  });
}
async function offlineDirectory(){
  return (await navigator.storage.getDirectory()).getDirectoryHandle('atlcs-recordings',{create:true});
}
async function storedFile(record){
  return (await (await offlineDirectory()).getFileHandle(record.fileName)).getFile();
}
async function deleteRecordingData(record){
  if(record?.fileName){
    try{await (await offlineDirectory()).removeEntry(record.fileName);}
    catch(error){if(error.name!=='NotFoundError')throw error;}
  }else if(record?.cacheKey)await (await caches.open(cacheName)).delete(record.cacheKey);
}
async function replaceRecording(record){
  const previous=await operation('readwrite',store=>{
    const read=store.get(record.key);
    read.onsuccess=()=>store.put(record);
    return read;
  });
  await deleteRecordingData(previous).catch(()=>{});
}
async function removeRecording(record){
  await operation('readwrite',store=>{
    const read=store.get(record.key);
    read.onsuccess=()=>{
      if(read.result?.fileName===record.fileName&&read.result?.cacheKey===record.cacheKey)store.delete(record.key);
    };
    return read;
  });
  await deleteRecordingData(record);
}
const megabytes=size=>(size/1048576).toFixed(size<10485760?1:0)+' MB';
export const publicRecording=item=>!item.community&&!item.restricted&&(!item.visibility||item.visibility==='public');
const sizeValue=value=>Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):0;
const strongTag=value=>typeof value==='string'&&/^"[^"]+"$/.test(value);
const identityBody=response=>!response.headers.get('content-encoding')||response.headers.get('content-encoding')==='identity';
export const recordingSource=(item,mode)=>mode==='video'&&youtubeId(item.video)&&item.companionVideo?item.companionVideo:item[mode];

export function downloadSource(item,mode,base=location.href){
  const source=recordingSource(item,mode);
  if(!publicRecording(item)||!['audio','video'].includes(mode)||!source)throw new Error('Only public library recordings can be downloaded.');
  if(youtubeId(source))throw new Error('A hosted video or audio file is required for downloads.');
  const url=new URL(source,base),origin=new URL(base).origin;
  if(url.username||url.password||url.protocol!=='https:'&&!(url.origin===origin&&isSecureContext))throw new Error('Downloads require a secure media source.');
  return url;
}
export function resumeMatches(response,partial){
  if(!strongTag(partial.etag)||response.status!==206||!identityBody(response)||response.headers.get('etag')!==partial.etag)return false;
  const expected='bytes '+partial.size+'-'+(partial.total-1)+'/'+partial.total;
  return response.headers.get('content-range')===expected&&sizeValue(response.headers.get('content-length'))===partial.total-partial.size;
}
async function fetchRecording(url,signal,headers){
  try{return await fetch(url,{credentials:'same-origin',cache:'no-store',signal,headers});}
  catch(error){
    if(signal?.aborted)throw error;
    throw new Error(url.origin===location.origin?'The recording could not be reached.':'The media host could not be reached. Check your connection and the host’s download permissions.');
  }
}
async function getRecording(item,mode,source){
  const record=await operation('readonly',store=>store.get(item.id+':'+mode));
  return record&&(!record.source||record.source===source)?record:null;
}
async function exists(record){
  try{
    if(record.blob)return record.blob.size>0&&(!record.size||record.blob.size===record.size);
    if(record.fileName)return (await storedFile(record)).size===record.size;
    return Boolean(record.cacheKey&&await (await caches.open(cacheName)).match(record.cacheKey));
  }catch(error){
    if(error.name==='NotFoundError')return false;
    throw error;
  }
}
async function transfer(item,mode,source,progress,signal){
  const existing=await getRecording(item,mode,source.href);
  if(existing&&await exists(existing)){
    progress(existing.size??existing.blob.size,existing.size??existing.blob.size);
    return 'Already downloaded';
  }
  const key=item.id+':'+mode;
  const hasFiles=typeof navigator.storage?.getDirectory==='function'&&
    typeof globalThis.FileSystemFileHandle?.prototype.createWritable==='function';
  const directory=hasFiles?await offlineDirectory().catch(()=>null):null;
  let partial=await operation('readonly',store=>store.get(key),'partials');
  async function clearPartial(record){
    await operation('readwrite',store=>store.delete(key),'partials');
    if(record)await deleteRecordingData(record).catch(()=>{});
  }
  if(partial&&(!directory||partial.source!==source.href||!await exists(partial))){
    await clearPartial(partial);
    partial=null;
  }
  let response;
  if(partial){
    response=await fetchRecording(source,signal,{Range:'bytes='+partial.size+'-','If-Range':partial.etag}).catch(error=>{
      if(signal?.aborted)throw error;
      return null;
    });
    if(!response||!resumeMatches(response,partial)){
      if(response?.status!==200){await response?.body?.cancel();response=null;}
      await clearPartial(partial);
      partial=null;
    }
  }
  response??=await fetchRecording(source,signal);
  if(!response.ok||response.status!==(partial?206:200)||!response.body){
    await response.body?.cancel();
    throw new Error('The media host does not offer a complete download.');
  }
  const type=(response.headers.get('content-type')||'').split(';')[0].toLowerCase();
  if(!type.startsWith(mode+'/')&&!(mode==='audio'&&type==='video/mp4')){
    await response.body.cancel();
    throw new Error('The host did not return a supported '+mode+' file.');
  }
  const length=partial?.total??(identityBody(response)?sizeValue(response.headers.get('content-length')):0);
  const etag=response.headers.get('etag');
  const resumable=Boolean(directory&&length&&strongTag(etag)&&identityBody(response)&&
    (partial||response.headers.get('accept-ranges')?.toLowerCase()==='bytes'));
  const locationHint={};
  let size=partial?.size??0,lastUpdate=0,retained=false,saved=false,writable,reader;
  function count(chunk){
    const next=size+chunk.byteLength;
    if(length&&next>length)throw new Error('The server sent an invalid file length.');
    return next;
  }
  function report(){
    const now=Date.now();
    if(now-lastUpdate>=200){progress(size,length);lastUpdate=now;}
  }
  try{
    if(directory){
      locationHint.fileName=partial?.fileName??crypto.randomUUID();
      const handle=await directory.getFileHandle(locationHint.fileName,{create:true});
      writable=await handle.createWritable({keepExistingData:Boolean(partial)});
      if(partial)await writable.seek(size);
      reader=response.body.getReader();
      report();
      for(;;){
        signal.throwIfAborted();
        const {value,done}=await reader.read();
        if(done)break;
        const next=count(value);
        await writable.write(value);
        size=next;
        report();
      }
    }else{
      locationHint.cacheKey=new URL('/__offline-recording/'+crypto.randomUUID(),location.href).href;
      const body=response.body.pipeThrough(new TransformStream({
        transform(chunk,controller){size=count(chunk);report();controller.enqueue(chunk);}
      }),{signal});
      await (await caches.open(cacheName)).put(locationHint.cacheKey,new Response(body,{headers:{'Content-Type':type}}));
    }
    signal.throwIfAborted();
    if(!size||length&&length!==size)throw new Error('The download ended before the entire recording arrived.');
    if(writable){await writable.close();writable=null;}
    signal.throwIfAborted();
    await replaceRecording({key,id:item.id,title:item.title,collection:item.collection||'ACS Media',mode,type,source:source.href,...locationHint,size,saved:Date.now()});
    saved=true;
    recordDownload(item.id,mode);
    if(partial)await clearPartial().catch(()=>{});
    progress(size,size);
    return 'Saved';
  }catch(error){
    if(resumable&&writable&&size>0&&size<length&&error.name!=='QuotaExceededError'){
      try{
        await writable.close();
        writable=null;
        await operation('readwrite',store=>store.put({key,source:source.href,size,total:length,etag,title:item.title,...locationHint}),'partials');
        retained=true;
      }catch{}
    }
    if(signal.aborted)throw signal.reason;
    if(error.name==='QuotaExceededError')throw new Error('This browser ran out of space for offline downloads.');
    throw error;
  }finally{
    if(reader)await reader.cancel().catch(()=>{});
    else if(!response.body.locked)await response.body.cancel().catch(()=>{});
    if(writable)await writable.abort().catch(()=>{});
    if(!retained&&!saved){
      if(partial)await clearPartial().catch(()=>{});
      await deleteRecordingData(locationHint).catch(()=>{});
    }
  }
}

export async function downloadRecording(item,mode,progress=()=>{},signal=new AbortController().signal){
  const source=downloadSource(item,mode),key=item.id+':'+mode;
  const busy=()=>new Error('This recording is already downloading.');
  if(activeDownloads.has(key))throw busy();
  activeDownloads.add(key);
  const release=holdWork('Recording download');
  try{
    const run=()=>transfer(item,mode,source,progress,signal);
    if(!navigator.locks?.request)return await run();
    return await navigator.locks.request('acs-recording:'+key,{ifAvailable:true},lock=>{
      if(!lock)throw busy();
      return run();
    });
  }finally{activeDownloads.delete(key);release();}
}

export async function recordingBlob(record){
  let blob;
  if(record.blob)blob=record.blob;
  else if(record.fileName){
    try{
      const file=await storedFile(record);
      blob=file.slice(0,file.size,record.type);
    }catch(error){if(error.name!=='NotFoundError')throw error;}
  }else{
    const response=record.cacheKey&&await (await caches.open(cacheName)).match(record.cacheKey);
    if(response)blob=await response.blob();
  }
  if(!blob||!blob.size||record.size&&record.size!==blob.size)throw new Error('This download is no longer stored on this device.');
  return blob;
}
export async function localRecording(item,mode){
  if(!publicRecording(item))return null;
  if(item.localRecord)return recordingBlob(item.localRecord);
  try{
    const source=downloadSource(item,mode),record=await getRecording(item,mode,source.href);
    if(record)return await recordingBlob(record);
  }catch{}
  return null;
}

async function estimateRecording(item,mode,signal){
  const source=downloadSource(item,mode);
  const record=await getRecording(item,mode,source.href);
  if(record&&await exists(record))return {size:0,saved:true};
  try{
    const timeout=AbortSignal.timeout(7000);
    const response=await fetch(source,{method:'HEAD',credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([signal,timeout])});
    if(response.ok&&identityBody(response)){
      const size=sizeValue(response.headers.get('content-length'));
      if(size)return {size};
    }
  }catch{}
  const duration=sizeValue(item.duration);
  return {size:duration*(mode==='audio'?16000:375000),estimated:true};
}

function wireDownloads(host,items,{collection=false,panel=host}={}){
  const available=items.filter(publicRecording).map(item=>{
    const video=recordingSource(item,'video');
    return {...item,video:youtubeId(video)?'':video,audio:youtubeId(item.audio)?'':item.audio};
  }).filter(item=>item.audio||item.video);
  if(!available.length)return;
  const container=document.createElement('details');
  container.className='panel offline-download-options';
  container.innerHTML='<summary>'+(collection?'Download series':'Download recording')+'</summary>'+
    '<label class="field">Format<select data-download-format>'+
    (collection?'<option value="audio">Audio preferred</option><option value="video">Video preferred</option>':
      ['audio','video'].filter(mode=>available[0][mode]).map(mode=>'<option value="'+mode+'">'+mode+'</option>').join(''))+
    '</select></label><div class="form-actions"><button class="button outline" data-download-estimate>Check size</button>'+
    '<button class="button primary" data-download-start hidden>Start download</button>'+
    iconButton('x','Cancel',{attributes:'data-download-cancel hidden'})+linkButton('Downloads','#downloads','text-button')+
    '</div><progress class="offline-download-progress" max="1" hidden></progress><p role="status"></p><ul data-download-errors hidden></ul>';
  host.append(container);
  const status=container.querySelector('[role=status]'),meter=container.querySelector('progress'),errors=container.querySelector('[data-download-errors]');
  const format=container.querySelector('select'),estimate=container.querySelector('[data-download-estimate]');
  const start=container.querySelector('[data-download-start]'),cancel=container.querySelector('[data-download-cancel]');
  let controller,plan;
  panel.addEventListener('panelhide',()=>controller?.abort(),{once:true});
  const observer=new MutationObserver(()=>{
    if(!container.isConnected){controller?.abort();observer.disconnect();}
  });
  function busy(value){
    format.disabled=estimate.disabled=start.disabled=value;
    cancel.hidden=!value;
    if(value)observer.observe(collection?panel:host,{childList:true,subtree:collection});
    else observer.disconnect();
  }
  cancel.onclick=()=>controller?.abort();
  format.onchange=()=>{plan=null;start.hidden=true;status.textContent='';errors.hidden=true;};
  async function checkSize(){
    busy(true);start.hidden=true;meter.hidden=true;errors.hidden=true;
    controller=new AbortController();
    const {signal}=controller;
    const jobs=available.map(item=>({item,mode:item[format.value]?format.value:item.audio?'audio':'video'}));
    status.textContent='Checking download sizes…';
    try{
      for(let i=0;i<jobs.length;i+=3){
        signal.throwIfAborted();
        await Promise.all(jobs.slice(i,i+3).map(async job=>Object.assign(job,await estimateRecording(job.item,job.mode,signal))));
      }
      signal.throwIfAborted();
      plan=jobs.filter(job=>!job.saved);
      const size=plan.reduce((total,job)=>total+job.size,0),unknown=plan.some(job=>!job.size),rough=plan.some(job=>job.estimated);
      const storage=await navigator.storage?.estimate?.().catch(()=>null);
      const space=storage?.quota>=storage?.usage?storage.quota-storage.usage:null;
      status.textContent=plan.length?plan.length+(plan.length===1?' recording':' recordings')+(size?' · '+(rough?'about ':'')+megabytes(size):'')+
        (unknown?' · Some sizes unavailable':'')+(space!==null&&size>space?' · Estimated size is larger than the browser’s available space':''):
        'All selected recordings are already downloaded.';
      start.textContent='Start download';start.hidden=!plan.length;
    }catch(error){status.textContent=signal.aborted?'Size check canceled.':error.message;}
    finally{controller=null;busy(false);}
  }
  estimate.onclick=checkSize;
  start.onclick=async()=>{
    if(!plan?.length)return;
    busy(true);errors.hidden=true;errors.replaceChildren();meter.hidden=false;meter.value=0;
    controller=new AbortController();
    const {signal}=controller;
    const jobs=plan,failed=[];
    let completed=0,index=0,canceled=false;
    void navigator.storage?.persist?.().catch(()=>{});
    for(const job of jobs){
      if(signal.aborted){canceled=true;break;}
      try{
        status.textContent=(index+1)+' of '+jobs.length+' · '+job.item.title;
        await downloadRecording(job.item,job.mode,(size,total)=>{
          meter.value=(index+(total?Math.min(1,size/total):0))/jobs.length;
          status.textContent=(index+1)+' of '+jobs.length+' · '+job.item.title+' · '+megabytes(size)+(total?' of '+megabytes(total):'');
        },signal);
        completed++;
      }catch(error){
        if(signal.aborted){canceled=true;break;}
        failed.push(job);
        const detail=document.createElement('li');
        detail.textContent=job.item.title+' · '+error.message;
        errors.append(detail);
      }
      index++;
      meter.value=index/jobs.length;
    }
    plan=[...failed,...jobs.slice(index)];
    errors.hidden=!failed.length;
    status.textContent=(canceled?'Download canceled. ':failed.length?failed.length+' failed. ':'')+completed+' saved.';
    start.textContent='Retry downloads';start.hidden=!plan.length;
    controller=null;busy(false);
  };
}

export function wireDownload(area,item,panel){wireDownloads(area,[item],{panel});}
export function wireCollectionDownload(area,items,panel){wireDownloads(area,items,{collection:true,panel});}

export async function downloadsView(view,player){
  view.innerHTML=heading('Downloads','YouTube videos and Shorts are unavailable for download. If a recording includes a separate audio or video file, you can download that file.')+
    '<div data-downloads role="region" aria-label="Saved recordings">Loading…</div>';
  const area=view.querySelector('[data-downloads]');
  let active,stopped=false;
  const stop=()=>{if(active){player.stopDownload();active=null;}};
  view.addEventListener('panelhide',()=>{stopped=true;stop();},{once:true});
  async function render(){
    try{
      const [items,unfinished]=await Promise.all([operation('readonly',store=>store.getAll()),operation('readonly',store=>store.getAll(),'partials')]);
      const available=[];
      let missing=0;
      for(const item of items){
        if(await exists(item))available.push(item);
        else{missing++;await removeRecording(item);}
      }
      if(stopped||!area.isConnected)return;
      if(!available.length&&!unfinished.length){
        area.innerHTML=empty(missing?'The browser removed the stored media. Download a recording to save it again.':'No recordings downloaded yet.',linkButton('Browse media','#media'));
        return;
      }
      const grouped=new Map();
      available.forEach((item,index)=>{
        const collection=item.collection||'ACS Media';
        if(!grouped.has(collection))grouped.set(collection,[]);
        grouped.get(collection).push({item,index});
      });
      const localSize=available.reduce((total,item)=>total+(item.size??item.blob.size),0);
      const unfinishedSize=unfinished.reduce((total,item)=>total+item.size,0);
      area.innerHTML='<div class="form-actions"><span class="muted">'+megabytes(localSize+unfinishedSize)+' used'+
        (unfinished.length?' · '+megabytes(unfinishedSize)+' unfinished':'')+(missing?' · '+missing+' removed by browser':'')+'</span>'+
        iconButton('trash','Remove all',{danger:true,attributes:'data-remove-all'})+'</div>'+
        [...grouped].map(([collection,entries])=>'<section class="block offline-download-collection"><h2>'+esc(collection)+'</h2><div class="stack">'+entries.map(({item,index})=>
          '<article class="panel"><h3>'+esc(item.title)+'</h3><p class="muted">'+item.mode+' · '+megabytes(item.size??item.blob.size)+'</p>'+
          '<div class="form-actions">'+iconButton('play','Play '+item.title,{attributes:'data-listen="'+index+'"'})+
          iconButton('trash','Remove '+item.title,{danger:true,attributes:'data-remove="'+index+'"'})+'</div></article>').join('')+'</div></section>').join('');
      area.querySelectorAll('[data-listen]').forEach(button=>button.onclick=()=>{
        active=available[Number(button.dataset.listen)];
        player.openDownload(active);
        document.querySelector('#media-stage').scrollIntoView({block:'nearest'});
      });
      async function remove(items){
        try{
          if(items.some(item=>item.key===active?.key))stop();
          for(const item of items)await removeRecording(item);
          await render();
        }catch(error){notice(error.message);}
      }
      area.querySelectorAll('[data-remove]').forEach(button=>button.onclick=()=>remove([available[Number(button.dataset.remove)]]));
      async function removePartial(item){
        if(activeDownloads.has(item.key))return;
        const remove=async()=>{
          const record=await operation('readwrite',store=>{
            const read=store.get(item.key);
            read.onsuccess=()=>{if(read.result?.fileName===item.fileName)store.delete(item.key);};
            return read;
          },'partials');
          if(record?.fileName===item.fileName)await deleteRecordingData(record);
        };
        if(navigator.locks?.request)await navigator.locks.request('acs-recording:'+item.key,{ifAvailable:true},lock=>lock&&remove());
        else await remove();
      }
      area.querySelector('[data-remove-all]').onclick=async()=>{
        if(!await confirmAction('Remove all downloaded and unfinished recordings from this device?',{label:'Remove all',danger:true}))return;
        try{for(const partial of unfinished)await removePartial(partial);}
        catch(error){notice(error.message);}
        await remove(available);
      };
    }catch(error){area.textContent='Offline storage is unavailable. '+error.message;}
  }
  await render();
}
