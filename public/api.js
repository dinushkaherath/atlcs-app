// Bound requests through response parsing. Never automatically replay writes:
// a server may have committed a change before a timeout or connection loss.
export async function requestJSON(url,init={},timeoutMs=15000) {
  const controller=new AbortController();
  const parent=init.signal;
  const cancel=()=>controller.abort(parent.reason);
  if(parent?.aborted)cancel();
  else parent?.addEventListener('abort',cancel,{once:true});
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
  const write=!['GET','HEAD'].includes((init.method||'GET').toUpperCase());
  const uncertain=write?' Your change may have been saved; refresh before trying again.':'';
  try {
    const response=await fetch(url,{...init,signal:controller.signal}).catch(error=>{
      if(controller.signal.aborted)throw error;
      throw new Error('The app service could not be reached.'+uncertain);
    });
    let data;
    try {data=await response.json();}catch(error){
      if(controller.signal.aborted)throw error;
      throw new Error('The app service returned an unreadable response.'+uncertain);
    }
    if (!response.ok) {
      const error=new Error(data?.error||'That request could not be completed.');
      error.status=response.status;
      if(data?.code==='ACCOUNT_CHANGED')error.code=data.code;
      if(response.status===409&&data.current)error.current=data.current;
      throw error;
    }
    return data;
  }catch(error){
    if(timedOut)throw new Error('The request timed out.'+uncertain);
    if(parent?.aborted)throw new Error('The request was cancelled.'+uncertain);
    throw error;
  }finally{
    clearTimeout(timer);
    parent?.removeEventListener('abort',cancel);
  }
}
const privateDataPrefix='atlcs-account-data-v1-';
const attachmentsDatabase='atlcs-device-attachments';
let attachmentDatabase;
let deviceAccount;
let deviceReadUntil=0;
let profileNetworkUnavailable=false;
let attachmentPolicy='none';
const mib=1024*1024;
export const attachmentDefaults={item:10,total:240};
let attachmentLimits=attachmentDefaults;
export function normalizeAttachmentLimits(limits){
  return Object.fromEntries(Object.entries(attachmentDefaults).map(([key,value])=>[
    key,Number.isInteger(limits?.[key])&&limits[key]>=1&&limits[key]<=(key==='item'?100:1024)?limits[key]:value
  ]));
}
const storageModes=['none','photos','videos','photos-videos','all'];
const publicData=/^(?:media|home-photos|home-scripture|more-resources|reading-schedule|reading-plans|announcements(?:\/[a-f0-9-]+)?)(?:\?|$)/;
const accountData=/^(?:profile|inbox|quiet-hours|direct-message-email|push\/(?:preferences|delivery)|community-request|personal-preferences|groups(?:\/[a-f0-9-]+(?:\/messages|\/fellowship)?)?|direct-messages(?:\/[a-f0-9-]+)?)(?:\?|$)/;
const offlineAccount=account=>deviceAccount===account&&deviceReadUntil>Date.now()&&(navigator.onLine===false||profileNetworkUnavailable);

export function configureDeviceStorage(account,policy,availableUntil=Date.now()+86400000,limits,networkUnavailable=false){
  deviceAccount=typeof account==='string'&&/^[a-f0-9-]{36}$/.test(account)?account:null;
  deviceReadUntil=availableUntil;
  profileNetworkUnavailable=networkUnavailable;
  attachmentLimits=normalizeAttachmentLimits(limits);
  attachmentPolicy=storageModes.includes(policy)?policy:'none';
}
export function verifyDeviceStorageAccount(){
  profileNetworkUnavailable=false;
  deviceReadUntil=Date.now()+86400000;
}
// Each browser tab keeps its own editing sequence across routes and reloads.
const staffHistories=new Map();
const staffHistoryPrefix=user=>'acs:staff-history:'+user+'/';
export function staffEditHistory(user,term){
  const key=staffHistoryPrefix(user)+(term??'');
  if(staffHistories.has(key))return staffHistories.get(key);
  let undo=[],redo=[];
  try{
    const saved=JSON.parse(sessionStorage.getItem(key));
    if(Array.isArray(saved?.undo)&&Array.isArray(saved?.redo)){undo=saved.undo;redo=saved.redo;}
  }catch{}
  const history={undo,redo,record(change){
    undo.push(change);
    if(undo.length>80)undo.shift();
    redo.length=0;
    history.save();
  },save(){
    if(deviceAccount!==user||staffHistories.get(key)!==history)return;
    // Large weeks can exceed the session quota. Retain the newest steps that fit.
    for(let count=Math.max(undo.length,redo.length);count>=1;count=Math.floor(count/2)){
      try{sessionStorage.setItem(key,JSON.stringify({undo:undo.slice(-count),redo:redo.slice(-count)}));return;}
      catch{}
    }
    try{sessionStorage.removeItem(key);}catch{}
  }};
  staffHistories.set(key,history);
  return history;
}
export async function clearAccountCache(account=deviceAccount){
  for(const key of [...swrMemory.keys()])if(!account||key.startsWith(privateDataPrefix+account+' '))swrMemory.delete(key);
  if(!account)return;
  if(deviceAccount===account){
    deviceAccount=null;
    globalThis.window?.dispatchEvent?.(new Event('acs-clear-team-history'));
  }
  const prefix=staffHistoryPrefix(account);
  for(const key of staffHistories.keys())if(key.startsWith(prefix))staffHistories.delete(key);
  try{for(const key of Object.keys(sessionStorage))if(key.startsWith(prefix)||key.startsWith('acs:library-draft:'+account+'/'))sessionStorage.removeItem(key);}catch{}
  await Promise.allSettled([globalThis.caches?.delete(privateDataPrefix+account),globalThis.caches?.delete('atlcs-library-offline-v1-'+account),removeDeviceAttachments(account)]);
}
async function invalidateConfirmedAccount(account){
  if(!account||deviceAccount!==account)return;
  try{const saved=JSON.parse(localStorage.getItem('atlcs:offline-profile'));if(saved?.profile?.storageId===account)localStorage.removeItem('atlcs:offline-profile');}catch{}
  await clearAccountCache(account);
  // A positive server response invalidating the session is not a network
  // outage. Remove private cache access immediately, preserve user drafts.
  if(globalThis.window)window.dispatchEvent(new Event('acs-confirmed-account-revoked'));
}
export function setAttachmentStorage(policy,limits){
  attachmentPolicy=storageModes.includes(policy)?policy:'none';
  attachmentLimits=normalizeAttachmentLimits(limits);
  return deviceAccount?attachmentStore('readwrite',(store,done)=>enforceAttachmentLimits(store,deviceAccount,done)):Promise.resolve(0);
}
function enforceAttachmentLimits(store,account,done,evict=true){
  const range=IDBKeyRange.bound([account,0],[account,Number.MAX_SAFE_INTEGER]);
  const request=store.index('age').openCursor(range,'prev');
  let total=0;
  request.onsuccess=()=>{
    const cursor=request.result;
    if(!cursor){done(total);return;}
    const {bytes,mime}=cursor.value;
    const size=bytes.byteLength;
    if(evict&&(!canStoreChatAttachment(mime)||size>attachmentLimits.item*mib||total+size>attachmentLimits.total*mib))cursor.delete();
    else total+=size;
    cursor.continue();
  };
}
export function attachmentUsage(){
  return deviceAccount?attachmentStore('readonly',(store,done)=>enforceAttachmentLimits(store,deviceAccount,done,false)):Promise.resolve(0);
}
function attachmentStore(mode,action){
  if(!globalThis.indexedDB)return Promise.resolve(null);
  attachmentDatabase??=new Promise((resolve,reject)=>{
    const open=indexedDB.open(attachmentsDatabase,1);
    open.onupgradeneeded=()=>{
      const store=open.result.createObjectStore('files',{keyPath:['account','url']});
      store.createIndex('account','account');
      store.createIndex('age',['account','time']);
    };
    open.onsuccess=()=>resolve(open.result);
    open.onerror=()=>reject(open.error);
  }).catch(error=>{attachmentDatabase=null;throw error;});
  return attachmentDatabase.then(db=>new Promise((resolve,reject)=>{
    const transaction=db.transaction('files',mode);
    const store=transaction.objectStore('files');
    let value;
    transaction.oncomplete=()=>resolve(value);
    transaction.onabort=transaction.onerror=()=>reject(transaction.error);
    action(store,result=>{value=result;});
  }));
}
function removeDeviceAttachments(account){
  return attachmentStore('readwrite',store=>{
    const request=store.index('account').getAllKeys(account);
    request.onsuccess=()=>{for(const key of request.result)store.delete(key);};
  });
}
async function saveCacheResponse(cache,url,response,limit){
  await cache.put(url,response);
  const entries=await cache.keys();
  if(entries.length>limit)await Promise.all(entries.slice(0,entries.length-limit).map(entry=>cache.delete(entry)));
}
export async function saveOfflineProfile(profile){
  const account=deviceAccount;
  if(!account||profile?.storageId!==account||navigator.onLine===false||!globalThis.caches)return;
  try{
    const cache=await caches.open(privateDataPrefix+account);
    if(account===deviceAccount)await saveCacheResponse(cache,new URL('/api/profile',location.origin).href,Response.json(profile),240);
  }catch{}
}
export async function readOfflineProfile(){
  const account=deviceAccount;
  if(!account||!offlineAccount(account)||!globalThis.caches)return null;
  try{
    const cache=await caches.open(privateDataPrefix+account);
    const response=await cache.match(new URL('/api/profile',location.origin).href);
    const profile=response?await response.json():null;
    return offlineAccount(account)&&profile?.storageId===account?profile:null;
  }catch{return null;}
}
const accountHeaders=(headers,account)=>{
  const result=new Headers(headers??undefined);
  if(account)result.set('X-ACS-Device-Account',account);
  return result;
};
// Library files kept on this device. The service worker answers from this cache when the network fails.
export const libraryOfflinePrefix='atlcs-library-offline-v1-';
export async function libraryOffline(user,action,id){
  if(!user||!globalThis.caches)throw new Error('This browser cannot keep files offline.');
  const cache=await caches.open(libraryOfflinePrefix+user),index=new URL('/api/staff/library/offline-index',location.origin).href;
  const saved=new Set(await cache.match(index).then(response=>response?.json()??[]).catch(()=>[]));
  if(action==='list')return saved;
  const urls=item=>['/api/staff/library/'+item,'/api/staff/library/'+item+'?edit=1'].map(url=>new URL(url,location.origin).href);
  if(action==='remove'){
    saved.delete(id);
    await Promise.all(urls(id).map(url=>cache.delete(url)));
  }else{
    const get=url=>fetch(url,{cache:'no-store',headers:accountHeaders(undefined,user)}).then(response=>{if(!response.ok)throw new Error('Could not download this file.');return response;});
    const list=new URL('/api/staff/library?items=1',location.origin).href;
    const [file,edit,items]=await Promise.allSettled([get(urls(id)[0]),get(urls(id)[1]),get(list)]);
    if(file.status==='rejected'&&edit.status==='rejected')throw file.reason;
    if(deviceAccount!==user)throw new Error('The signed-in account changed.');
    for(const [url,result] of [[urls(id)[0],file],[urls(id)[1],edit],[list,items]])if(result.status==='fulfilled')await cache.put(url,result.value);
    saved.add(id);
  }
  await cache.put(index,Response.json([...saved]));
  return saved;
}
// One part of a large upload: raw bytes, with a longer wait than ordinary requests.
export const sendUploadPart=(path,body,signal,timeoutMs=180000)=>requestJSON('/api/'+path,{method:'PUT',body,signal,cache:'no-store',headers:accountHeaders(undefined,deviceAccount)},timeoutMs);
// Shared content (catalogs, Home, events) waits this long for the network before showing the copy saved last time;
// the live answer is still saved for the next visit.
const quickSaved=800;
// In-memory stale-while-revalidate on top of cachedDataInner: repeat
// navigations within the TTL render from memory with zero requests, and
// concurrent calls for the same path share one in-flight fetch. The
// quick-saved race and offline snapshot behavior below are unchanged.
const swrMemory=new Map();
const swrTtlMs=path=>publicData.test(path)||path.startsWith('events?')?60000:30000;
async function cachedData(path,init,cacheName,account,options={}){
  const memoryKey=cacheName+' '+path;
  const hit=swrMemory.get(memoryKey);
  if(hit&&!init.signal?.aborted){
    if(hit.promise)return hit.promise;
    if(Date.now()-hit.time<swrTtlMs(path))return hit.data;
  }
  const promise=cachedDataInner(path,init,cacheName,account,options);
  swrMemory.set(memoryKey,{promise,time:Date.now()});
  try{
    const data=await promise;
    if(swrMemory.get(memoryKey)?.promise===promise)swrMemory.set(memoryKey,{data,time:Date.now()});
    return data;
  }catch(error){
    if(swrMemory.get(memoryKey)?.promise===promise)swrMemory.delete(memoryKey);
    throw error;
  }
}
async function cachedDataInner(path,init,cacheName,account,{quick=false}={}){
  const url=new URL('/api/'+path,location.origin);
  const cache=await caches.open(cacheName).catch(()=>null);
  const cacheURL=new URL(url);
  if(cacheURL.pathname==='/api/events'&&cacheURL.searchParams.get('page')==='1')cacheURL.searchParams.delete('page');
  cacheURL.searchParams.sort();
  if(cache&&navigator.onLine===false&&(!account||offlineAccount(account))&&!init.signal?.aborted){
    const saved=await cache.match(cacheURL.href).catch(()=>null);
    if(saved)return saved.json();
  }
  // Only this account's own saved copy, while its device data may still be read.
  if(quick&&cache&&account&&deviceAccount===account&&deviceReadUntil>Date.now()){
    let timer;
    const live=liveData(url,init,cache,cacheURL,account).finally(()=>clearTimeout(timer));
    const saved=Promise.resolve().then(()=>cache.match(cacheURL.href)).then(response=>response?.json()).catch(()=>null);
    const early=new Promise(resolve=>{timer=setTimeout(async()=>resolve(await saved),quickSaved);});
    live.catch(()=>{});
    return Promise.race([live,early.then(data=>data??live)]);
  }
  return liveData(url,init,cache,cacheURL,account);
}
async function liveData(url,init,cache,cacheURL,account){
  try{
    const data=await requestJSON(url.href,{...init,headers:accountHeaders(init.headers,account),cache:'no-store'},15000);
    if(cache&&(!account||deviceAccount===account)){
      try{
        await saveCacheResponse(cache,cacheURL.href,Response.json(data),240);
      }catch{/* Storage failure must not prevent using live data. */}
    }
    return data;
  }catch(error){
    if(error.code==='ACCOUNT_CHANGED'&&account)await invalidateConfirmedAccount(account);
    if([401,403,404].includes(error.status)&&cache)await cache.delete(cacheURL.href).catch(()=>{});
    if(cache&&!init.signal?.aborted&&!error.status&&(!account||offlineAccount(account))){
      const result=await cache.match(cacheURL.href).catch(()=>null);
      if(result)return result.json();
    }
    throw error;
  }
}
// Read an account-scoped snapshot for display while a live request validates access.
export async function readCachedConversation(path){
  const account=deviceAccount;
  if(!account||deviceReadUntil<=Date.now()||!globalThis.caches||
    !/^(?:direct-messages(?:\/[a-f0-9-]+)?|groups(?:\/[a-f0-9-]+(?:\/messages)?)?)(?:\?chat=1)?$/.test(path))return null;
  try{
    const cache=await caches.open(privateDataPrefix+account);
    const saved=await cache.match(new URL('/api/'+path,location.origin).href);
    const data=saved?await saved.json():null;
    return deviceAccount===account&&deviceReadUntil>Date.now()?data:null;
  }catch{return null;}
}
export async function saveOfflineConversation(path,data){
  const account=deviceAccount;
  if(!account||navigator.onLine===false||!globalThis.caches)return;
  try{
    const cache=await caches.open(privateDataPrefix+account);
    if(account===deviceAccount)await saveCacheResponse(cache,new URL('/api/'+path,location.origin).href,Response.json(data),240);
  }catch{}
}
// The staff snapshot contains only the owner's two recent weeks. Pending
// activity batches use the same account cache and are purged at sign-out.
export async function staffDeviceData(user,kind,value){
  if(!['snapshot','queue'].includes(kind)||!user||deviceAccount!==user||deviceReadUntil<=Date.now()||!globalThis.caches)return null;
  const cache=await caches.open(privateDataPrefix+user);
  const url=new URL('/api/staff/device-'+kind,location.origin).href;
  if(deviceAccount!==user)return null;
  if(value!==undefined){
    if(value===null)await cache.delete(url);
    else await cache.put(url,Response.json(value));
    return true;
  }
  const saved=await cache.match(url);
  const data=saved?await saved.json():null;
  return deviceAccount===user&&deviceReadUntil>Date.now()?data:null;
}

export const staffDeviceAccount=()=>deviceAccount;

export function canStoreChatAttachment(mime){
  return Boolean(deviceAccount&&(attachmentPolicy==='all'||
    (attachmentPolicy==='photos'||attachmentPolicy==='photos-videos')&&mime.startsWith('image/')||
    (attachmentPolicy==='videos'||attachmentPolicy==='photos-videos')&&mime.startsWith('video/')));
}
export async function storedChatAttachment(source,mime,created,{validated=false}={}){
  const account=deviceAccount,policy=attachmentPolicy;
  if(!globalThis.indexedDB||!canStoreChatAttachment(mime))return null;
  const url=new URL(source,location.origin);
  if(url.origin!==location.origin||!/^\/api\/(?:groups|direct-messages)\/[a-f0-9-]+\/attachment$/.test(url.pathname))return null;
  url.hash='';
  const key=[account,url.href];
  async function readStored(){
    const saved=await attachmentStore('readonly',(store,done)=>{
      const request=store.get(key);
      request.onsuccess=()=>done(request.result);
    });
    return (offlineAccount(account)||validated&&deviceAccount===account&&deviceReadUntil>Date.now())&&attachmentPolicy===policy&&saved?.mime===mime?new Blob([saved.bytes],{type:mime}):null;
  }
  try{
    if(navigator.onLine===false)return await readStored();
    if(validated){const cached=await readStored();if(cached)return cached;}
    const response=await fetch(url,{headers:accountHeaders(undefined,account),cache:'no-store',signal:AbortSignal.timeout(20000)});
    const type=response.headers.get('content-type')?.split(';')[0];
    if(response.status!==200||type!==mime){
      if([401,403,404].includes(response.status))await attachmentStore('readwrite',store=>store.delete(key));
      return null;
    }
    const max=Math.min(attachmentLimits.item,attachmentLimits.total)*mib;
    if(Number(response.headers.get('content-length'))>max){await response.body?.cancel();return null;}
    const reader=response.body.getReader();
    const chunks=[];
    let size=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>max){await reader.cancel();return null;}
      chunks.push(value);
    }
    const bytes=await new Blob(chunks).arrayBuffer();
    if(!bytes.byteLength||bytes.byteLength>attachmentLimits.item*mib||deviceAccount!==account||attachmentPolicy!==policy)return null;
    await attachmentStore('readwrite',(store,done)=>{
      if(deviceAccount!==account||attachmentPolicy!==policy)return;
      store.put({account,url:url.href,mime,bytes,time:Number(created)||Date.now()});
      enforceAttachmentLimits(store,account,done);
    });
    return validated&&deviceAccount===account&&attachmentPolicy===policy?new Blob([bytes],{type:mime}):null;
  }catch{return profileNetworkUnavailable?readStored().catch(()=>null):null;}
}
// The server returns 428 before performing protected payment actions.
// Only this explicit precondition can be retried; network/timeout failures
// remain uncertain and must never be automatically replayed.
let paymentUnlock;
async function unlockPayments(account){
  if(!account||deviceAccount!==account||!globalThis.document)throw new Error('Sign in again to confirm your identity.');
  if(paymentUnlock?.account===account)return paymentUnlock.promise;
  const promise=(async()=>{
    const {promptAction}=await import('./ui.js');
    let password=await promptAction('Confirm your ACS password to continue. This verification lasts 10 minutes.',{label:'Confirm password',inputLabel:'Password',inputType:'password',maxLength:128});
    if(password===null||deviceAccount!==account)throw new Error('Verification canceled.');
    const unlock=body=>requestJSON('/api/payment-security/unlock',{method:'POST',headers:accountHeaders({'Content-Type':'application/json'},account),body:JSON.stringify(body),cache:'no-store'},30000);
    try{
      try{await unlock({password});}catch(error){
        if(error.status!==428)throw error;
        let mfaCode=await promptAction('Enter your authenticator or recovery code to continue.',{label:'Verify code',inputLabel:'Authenticator or recovery code',maxLength:23});
        if(mfaCode===null||deviceAccount!==account)throw new Error('Verification canceled.');
        try{await unlock({password,mfaCode});}finally{mfaCode=null;}
      }
    }finally{password=null;}
  })();
  paymentUnlock={account,promise};
  try{await promise;}finally{if(paymentUnlock?.promise===promise)paymentUnlock=null;}
}
export function readNotificationsAt(path) {
  if(!deviceAccount||document.hidden||navigator.onLine===false)return;
  return api('inbox/opened',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path})})
    .then(({changed})=>{if(changed)window.dispatchEvent(new Event('acs-announcements-read'));})
    .catch(()=>{});
}

let staffWrites=0,staffWriteVersion=0;
export function staffRefreshVersion(){
  return staffWrites?null:staffWriteVersion;
}

export function api(path,init={}) {
  const method=(init.method||'GET').toUpperCase();
  const paymentProtected=/^(?:payment-security|giving|shop|finance|admin\/(?:roles|admins))(?:[/?]|$)/.test(path)||/^events\/[^/]+\/(?:payment-settings|payment-review|confirm-manual|decline-manual|issue-refund|review-external-refund)(?:[/?]|$)/.test(path);
  const account=deviceAccount;
  const ownEvents=method==='GET'&&path.startsWith('events?')&&new URLSearchParams(path.slice(7)).get('mine')==='1';
  // Filtering by Going is private account activity, not a public catalog.
  if(ownEvents){
    if(!account)return Promise.resolve({events:[],hasMore:false});
    init={...init,headers:accountHeaders(init.headers,account)};
  }
  const accountSensitive=/^auth\/(?:change-password|sign-out-all|export|delete-account|revoke-device)$/.test(path);
  if(deviceAccount&&(accountSensitive||path==='profile'||paymentProtected||/^account-mfa(?:[/?]|$)/.test(path)||/^auth\/(?:devices|revoke-device)(?:[/?]|$)/.test(path)||/^(?:admin-messages|admin\/messages)(?:[/?]|$)/.test(path)||path.startsWith('inbox/')||path==='push/delivery'||path==='push/reading-plans'||path==='notification-unread'||path==='admin/overview'||/^(?:staff|appointments)(?:[/?]|$)/.test(path))){
    init={...init,headers:accountHeaders(init.headers,deviceAccount)};
  }
  if(deviceAccount&&method==='GET'&&globalThis.location&&globalThis.caches){
    if(publicData.test(path)||path==='events?view=filters')return cachedData(path,init,privateDataPrefix+deviceAccount,deviceAccount,{quick:!init.signal});
    if(path.startsWith('events?')&&['published','upcoming','home'].includes(new URLSearchParams(path.slice(7)).get('view'))){
      return cachedData(path,init,privateDataPrefix+deviceAccount,deviceAccount,{quick:!init.signal});
    }
    if(deviceAccount&&accountData.test(path)){
      if(!/[?&](after|since|anchor)=/.test(path))return cachedData(path,init,privateDataPrefix+deviceAccount,deviceAccount);
      init={...init,headers:accountHeaders(init.headers,deviceAccount)};
    }
  }
  const readOnly=['GET','HEAD'].includes(method);
  // Document edits have their own synchronization, including cursor-only writes.
  const staffWrite=!readOnly&&!/^staff\/library\/[a-f0-9-]+\?presence=1$/.test(path)&&/^(staff|events)(?:[/?]|$)/.test(path)&&!/^staff\/coord\/projects\/[^/]+\/documents(?:\?|$)/.test(path);
  const send=()=>{
    const request=requestJSON('/api/'+path,{...init,cache:'no-store'},readOnly?15000:30000);
    if(!staffWrite)return request;
    staffWrites++;staffWriteVersion++;
    return request.finally(()=>{staffWrites--;});
  };
  return send().catch(async error=>{if(error.code==='ACCOUNT_CHANGED'&&account)await invalidateConfirmedAccount(account);
    if(path.startsWith('staff/')&&[401,403].includes(error.status)&&account===deviceAccount)
      window.dispatchEvent(new Event('acs-staff-denied'));
    // Delta reads bypass the snapshot cache. A denied thread must not be
    // previewed again from the earlier successful full response.
    if(method==='GET'&&account&&[401,403,404].includes(error.status)&&
      /^(?:direct-messages\/[a-f0-9-]+|groups\/[a-f0-9-]+\/messages)\?/.test(path)){
      try{const cache=await caches.open(privateDataPrefix+account);await cache.delete(new URL('/api/'+path.split('?')[0],location.origin).href);}catch{}
    }
    if(error.status===428&&accountSensitive&&account&&deviceAccount===account&&!init.signal?.aborted){
      const {promptAction}=await import('./ui.js');let mfaCode=await promptAction('Confirm your authenticator or recovery code to continue.',{label:'Verify and continue',inputLabel:'Authenticator or recovery code',maxLength:23});
      if(mfaCode===null||deviceAccount!==account)throw new Error('Action cancelled.');
      try{return await requestJSON('/api/'+path,{...init,body:JSON.stringify({...JSON.parse(init.body),mfaCode}),cache:'no-store'},30000);}finally{mfaCode=null;}
    }
    if(error.status!==428||!paymentProtected||path.startsWith('payment-security/unlock')||init.signal?.aborted)throw error;await unlockPayments(account);if(deviceAccount!==account||init.signal?.aborted)throw new Error('The account or request changed. Reopen the tool and try again.');return send();});
}

// Work that a reload or an app update would cut off: downloads, and uploads outside the upload tray
// (features/uploads.js has its own). Automatic updates wait while any is held. Closing or reloading the app warns
// first unless the work is `quiet` (background work the person did not start and that picks up where it left off).
const heldWork=new Set();
export function holdWork(label,{quiet=false}={}){
  const hold={label,quiet};
  heldWork.add(hold);
  let released=false;
  return ()=>{
    if(released)return;
    released=true;
    heldWork.delete(hold);
    if(!heldWork.size&&typeof window!=='undefined')window.dispatchEvent(new Event('acs-work-idle'));
  };
}
export async function whileHolding(label,work,options){
  const release=holdWork(label,options);
  try{return await work();}finally{release();}
}
export const workRunning=({leaving=false}={})=>[...heldWork].some(hold=>!leaving||!hold.quiet);
