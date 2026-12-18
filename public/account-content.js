import {deviceAccountId,get,put,notice} from './ui.js';
import {api} from './api.js';
import {isGuidedRevivalCompletionId} from './quiet-hours.js';

const pending=new Map();
const active=new Map();
const synchronizedAt=new Map();
const cacheKey=kind=>'account-content:'+kind;
export const contentRows=(kind,scope)=>get(cacheKey(kind),{},scope);
export const contentValue=(kind,item)=>contentRows(kind)[item]?.value;
const changed=kind=>window.dispatchEvent(new CustomEvent('acs-account-content',{detail:kind}));
const headers=()=>({'X-ACS-Device-Account':deviceAccountId,'Content-Type':'application/json'});
function scheduleContentSync(kind,delay){
  clearTimeout(pending.get(kind));
  pending.set(kind,setTimeout(()=>{
    pending.delete(kind);
    void syncContent(kind);
  },delay));
}

export function seedContent(kind,entries){
  if(!entries.length)return;
  const rows=contentRows(kind);
  let changed=false;
  for(const [item,value] of entries){
    if(rows[item])continue;
    changed=true;
    rows[item]={item,value,revision:0,mutation:crypto.randomUUID(),pending:true,seed:true};
  }
  if(changed)put(cacheKey(kind),rows);
}

export function saveContent(kind,item,value,{expected}={}){
  return saveContentEntries(kind,[{item,value,expected}]);
}

export function saveContentEntries(kind,entries){
  const rows=contentRows(kind);
  for(const {item,value,expected} of entries){
    const row=rows[item];
    if(expected!==undefined&&expected!==(row?.mutation??null))return false;
    rows[item]={item,value,revision:row?.revision??0,mutation:crypto.randomUUID(),pending:true};
  }
  if(!put(cacheKey(kind),rows))return false;
  changed(kind);
  if(deviceAccountId&&navigator.onLine!==false)scheduleContentSync(kind,300);
  return true;
}

export function syncContent(kind,{fresh=false}={}){
  if(!deviceAccountId||navigator.onLine===false)return Promise.resolve();
  if(active.has(kind))return active.get(kind);
  if(!fresh&&Date.now()-(synchronizedAt.get(kind)??0)<15000&&
    !Object.values(contentRows(kind)).some(row=>row.pending&&!row.conflict&&!row.syncError))return Promise.resolve();
  const run=(async()=>{
    const {items}=await api('account-content/'+kind,{headers:headers()});
    synchronizedAt.set(kind,Date.now());
    const rows=contentRows(kind);
    for(const remote of items){
      const local=rows[remote.item];
      if(local?.revision>remote.revision)continue;
      if(!local||!local.pending||local.mutation===remote.mutation||
        kind==='seven-minutes'&&isGuidedRevivalCompletionId(remote.item)||
        local.seed&&JSON.stringify(local.value)===JSON.stringify(remote.value)){
        rows[remote.item]=remote;
      }else if(local.revision!==remote.revision){
        rows[remote.item]={...local,conflict:remote};
      }
    }
    if(JSON.stringify(rows)!==JSON.stringify(contentRows(kind))){
      if(!put(cacheKey(kind),rows))throw new Error('Device storage is full.');
      changed(kind);
    }
    let savedCount=0;
    for(const row of Object.values(contentRows(kind))){
      if(row.conflict||row.syncError)continue;
      if(!row.pending)continue;
      const {item,value,revision,mutation}=row;
      try{
        const saved=await api('account-content/'+kind,{method:'PUT',headers:headers(),body:JSON.stringify({item,value,revision,mutation})});
        const current=contentRows(kind);
        if(current[item]?.mutation===mutation)current[item]={item,value,revision:saved.revision,mutation,
          ...(saved.sharedId?{sharedId:saved.sharedId}:{})};
        else if(current[item]?.revision===revision)current[item]={...current[item],revision:saved.revision};
        if(!put(cacheKey(kind),current))throw new Error('Device storage is full.');
        savedCount++;
      }catch(error){
        if(error.status===409){scheduleContentSync(kind,600);continue;}
        if([400,403,413].includes(error.status)){
          const current=contentRows(kind);
          if(current[item]?.mutation===mutation){
            current[item]={...current[item],syncError:error.message};
            if(!put(cacheKey(kind),current))throw new Error('Device storage is full.');
            changed(kind);
            notice((value?.title??value?.name??item)+': '+error.message);
          }
          continue;
        }
        throw error;
      }
    }
    if(savedCount){
      changed(kind);
      if(Object.values(contentRows(kind)).some(row=>row.pending&&!row.conflict&&!row.syncError))scheduleContentSync(kind,300);
    }
  })().catch(()=>{}).finally(()=>active.delete(kind));
  active.set(kind,run);
  return run;
}

export function resolveContentConflict(kind,item,keepLocal,expected){
  const rows=contentRows(kind);
  const local=rows[item];
  if(!local?.conflict||local.mutation!==expected.mutation||local.conflict.revision!==expected.conflict.revision){
    notice('The item changed again. Review its latest copies.');
    return;
  }
  rows[item]=keepLocal?{item,value:local.value,revision:local.conflict.revision,mutation:crypto.randomUUID(),pending:true}:local.conflict;
  if(!put(cacheKey(kind),rows)){notice('Device storage could not save your choice.');return;}
  changed(kind);
  void syncContent(kind);
}
export const contentKinds=['scripture','song','reading-plan','reading-selection','reading-progress','seven-minutes'];
export function startContentSync(){
  if(!deviceAccountId)return;
  const refresh=()=>{if(!document.hidden)for(const kind of contentKinds)void syncContent(kind);};
  window.addEventListener('online',()=>{synchronizedAt.clear();refresh();});
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('storage',event=>{
    const kind=contentKinds.find(kind=>event.key?.endsWith(':'+cacheKey(kind)));
    if(kind){changed(kind);void syncContent(kind);}
  });
  setInterval(refresh,60000);
  refresh();
}
