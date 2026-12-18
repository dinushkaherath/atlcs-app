import {get,put,preferenceKeys,deviceAccountId} from './ui.js';
import {requestJSON} from './api.js';
// Compare against the last mutually acknowledged copy, never blindly overwrite.
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const playbackSample=value=>value&&Object.fromEntries(Object.entries(value).filter(([,record])=>record?.public===true).sort(([,a],[,b])=>b.updated-a.updated).slice(0,35));
export function preferenceForSync(key){
  const value=get(key,null);
  return key==='playback'?playbackSample(value):value;
}
function mergePlayback(remote,replace){
  const local=get('playback',{});
  for(const [id,record] of Object.entries(remote)){
    if(replace||!Object.hasOwn(local,id)||record.updated>local[id].updated)local[id]=record;
  }
  return local;
}
export function applyAccountPreference(key,value,replace=false){
  return put(key,key==='playback'&&value?mergePlayback(value,replace):value);
}
export function syncDecision(local,remote,revision,base){
  if(equal(local,remote))return 'equal';
  if(!base){if(local===null)return 'pull';if(revision===0)return 'push';return 'conflict';}
  const localChanged=!equal(local,base.value), remoteChanged=revision!==base.revision;
  if(localChanged&&!remoteChanged)return 'push';
  if(!localChanged&&remoteChanged)return 'pull';
  return 'conflict';
}
let busy=false,timer,status='Not yet synchronized';
export const syncStatus=()=>status;
export const syncEnabled=()=>Boolean(deviceAccountId&&get('auto-sync-enabled',false));
export function setSyncEnabled(value){if(!deviceAccountId)return false;const ok=put('auto-sync-enabled',Boolean(value));if(ok&&value) scheduleSync();return ok;}
function report(message){status=message;window.dispatchEvent(new Event('acs-sync-status'));}
function request(path,body,timeout=6000){
  return requestJSON('/api/personal-preferences'+path,{
    cache:'no-store',headers:{'Content-Type':'application/json','X-ACS-Account':deviceAccountId},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})
  },timeout);
}
export async function syncPreferences({startup=false}={}){
 if(!syncEnabled()||busy||globalThis.navigator?.onLine===false)return;busy=true;
 try{
  // Cached settings are usable while the connection is too slow for a launch-time sync.
  const snapshot=await request('',undefined,startup?1000:6000);let conflicts=0,pending=0,oversize=0,queued=0;
  for(const key of preferenceKeys){
   if(!syncEnabled())break;
   const local=preferenceForSync(key), remote=snapshot.preferences[key]??null, revision=snapshot.revisions[key]??0;
   const base=get('sync-base:'+key,null), decision=syncDecision(local,remote,revision,base);
   if(decision==='equal'){put('sync-base:'+key,{value:local,revision});continue;}
   if(decision==='conflict'){conflicts++;continue;}
   if(decision==='pull'){
    // Only apply remote changes before feature views mount. Otherwise a stale form
    // could overwrite the downloaded value; offer a reload instead.
    if(!startup||!equal(preferenceForSync(key),local)){pending++;continue;}
    if(!applyAccountPreference(key,remote))throw new Error('Device storage is full.');
    put('sync-base:'+key,{value:remote,revision});continue;
   }
   // Startup may read one snapshot, but must not wait for multiple network writes.
   // A subsequent scheduled sync will re-read the remote revision before pushing.
   if(startup){queued++;continue;}
   const body={value:local,revision};
   if(new TextEncoder().encode(JSON.stringify(body)).length>7000){oversize++;continue;}
   const result=await request('/'+key,body);
   // A newer local edit during the request remains unsynced for the next pass.
   put('sync-base:'+key,{value:local,revision:result.revision});
  }
  report([conflicts?conflicts+' conflicting categories; compare in Profile.':'',pending?pending+' account updates; reload to apply.':'',queued?queued+' local categories queued for synchronization.':'',oversize?oversize+' categories exceed the sync limit.':''].filter(Boolean).join(' ')||'Personal settings synchronized.');
 }catch(e){report(e.message+' Local settings are retained; retrying when connected.');}finally{busy=false;}
}
export function scheduleSync(){if(!syncEnabled())return;clearTimeout(timer);timer=setTimeout(()=>syncPreferences(),1500);}
export function startSync(){scheduleSync();window.addEventListener('acs-preference-change',scheduleSync);window.addEventListener('online',scheduleSync);window.addEventListener('focus',scheduleSync);document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleSync();});setInterval(()=>{if(!document.hidden)scheduleSync();},60000);}
