import {confirmAction,deviceAccountId,get,initialProfile,localStorageEntries,notice,storagePrefix} from '../ui.js';
import {api} from '../api.js';
import {contentRows,contentValue,saveContent,seedContent,syncContent} from '../account-content.js';

const legacyPrefix='reading-plan-progress:';
const guestImportKey='atlcs:guest-reading-import';
let offeringGuestProgress=false;
export const readingPlans=()=>Object.values(contentRows('reading-plan')).map(row=>row.value).filter(Boolean);
export const selectedReadingPlan=()=>contentValue('reading-selection','active')??get('active-reading-plan',null);
export const selectReadingPlan=id=>saveContent('reading-selection','active',id);
export const readingProgressRevision=(plan,date)=>contentRows('reading-progress')[plan+'|'+date]?.mutation??null;

export function readingProgress(plan){
  const rows=contentRows('reading-progress');
  const progress=Object.fromEntries(Object.entries(get(legacyPrefix+plan,{})).filter(([mark])=>{
    const date=mark.startsWith('previous:')?mark.slice(9):mark.slice(0,10);
    return !Object.hasOwn(rows,plan+'|'+date);
  }));
  for(const [item,{value}] of Object.entries(rows)){
    if(!item.startsWith(plan+'|'))continue;
    const date=item.slice(plan.length+1);
    for(const [chapter,time] of Object.entries(value)){
      progress[chapter==='previous'?'previous:'+date:date+':'+chapter]=time;
    }
  }
  return progress;
}

function progressByDate(progress){
  const dates={};
  for(const [mark,time] of Object.entries(progress)){
    const match=/^(\d{4}-\d{2}-\d{2}):(\d{1,2}:\d{1,3})$/.exec(mark);
    const prior=/^previous:(\d{4}-\d{2}-\d{2})$/.exec(mark);
    if(!match&&!prior)continue;
    (dates[match?.[1]??prior[1]]??={})[match?.[2]??'previous']=time;
  }
  return dates;
}

export function saveReadingProgress(plan,date,progress,expected){
  return saveContent('reading-progress',plan+'|'+date,progressByDate(progress)[date]??{},{expected});
}

function legacyReadingEntries(scope){
  const plans=get('custom-reading-plans',[],scope);
  const selected=get('active-reading-plan',null,scope);
  return {
    'reading-plan':Array.isArray(plans)?plans.filter(plan=>typeof plan?.id==='string').map(plan=>[plan.id,plan]):[],
    'reading-selection':selected?[['active',selected]]:[],
    'reading-progress':localStorageEntries(legacyPrefix,scope).flatMap(([key,values])=>{
      const plan=key.slice(legacyPrefix.length);
      return Object.entries(progressByDate(values)).map(([date,marks])=>[plan+'|'+date,marks]);
    })
  };
}

export function migrateReadingStorage(){
  for(const [kind,entries] of Object.entries(legacyReadingEntries()))seedContent(kind,entries);
}

function guestReadingImport(){
  const scope=storagePrefix(null);
  const legacy=legacyReadingEntries(scope);
  const combined=kind=>new Map([...legacy[kind],...Object.entries(contentRows(kind,scope)).map(([item,row])=>[item,row.value])]);
  const progress=[...combined('reading-progress')].filter(([,marks])=>marks&&Object.keys(marks).length);
  if(!progress.length)return [];
  const planIds=new Set(progress.map(([item])=>item.slice(0,item.lastIndexOf('|'))));
  const plans=[...combined('reading-plan')].filter(([id,plan])=>plan&&planIds.has(id));
  const selected=combined('reading-selection').get('active');
  const selection=planIds.has(selected)?[['active',selected]]:[];
  return [['reading-progress',progress],['reading-plan',plans],['reading-selection',selection]]
    .flatMap(([kind,entries])=>entries.map(([item,value])=>({kind,item,value})));
}

export function requestGuestReadingImport(email){
  try{sessionStorage.setItem(guestImportKey,email.trim().toLowerCase());}catch{}
}

export async function offerGuestReadingImport(){
  if(!deviceAccountId||offeringGuestProgress||navigator.onLine===false)return;
  let email;
  try{email=sessionStorage.getItem(guestImportKey);}catch{return;}
  if(email!==initialProfile.email)return;
  offeringGuestProgress=true;
  const clear=()=>sessionStorage.removeItem(guestImportKey);
  const accountProgress=()=>Object.keys(contentRows('reading-progress')).length;
  const path='account-content/reading-progress';
  const headers={'X-ACS-Device-Account':deviceAccountId};
  let accepted=false;
  try{
    const entries=guestReadingImport();
    if(!entries.length||accountProgress()){clear();return;}
    const {items}=await api(path,{headers});
    if(items.length||accountProgress()){clear();return;}
    if(document.querySelector('dialog[data-action-dialog][open]'))return;
    accepted=await confirmAction('Copy the reading-plan progress saved while signed out on this device to your account?',{label:'Copy progress'});
    if(!accepted){clear();return;}
    if(accountProgress()){
      clear();
      notice('Your account already has reading progress.');
      return;
    }
    await api(path,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({entries})});
    clear();
    for(const kind of ['reading-plan','reading-selection','reading-progress']){
      void syncContent(kind).then(()=>syncContent(kind,{fresh:true}));
    }
    notice('Reading progress copied to your account.');
  }catch(error){
    if(error.status===409){clear();notice('Your account already has reading progress.');}
    else if(accepted)notice(error.message);
  }finally{offeringGuestProgress=false;}
}
